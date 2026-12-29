import { parseEvmFeeSelection } from '@/core/chains/evm/fee-selection'
import { createEvmWalletRuntimeError } from '@/core/chains/evm/runtime-contract'
import {
  parseTransactionId,
  parseTransactionSegmentId,
  parseRheaSwapTransactionBinding
} from '@/core/transactions/domain'
import type {
  RheaSwapTransactionBinding,
  TransactionAccountScope,
  TransactionGraph
} from '@/core/transactions/domain'
import type { RheaSwapSessionCoordinator } from './rhea/rhea-swap-session-coordinator'
import type { SigningSummary } from '@/core/keyring/domain'
import { KeyringError } from '@/core/keyring/ports'
import {
  getCombinedApprovalReviewIssue,
  getCombinedSwapReviewIssue,
  getReviewedCombinedSwapFeeLimit
} from '@/services/swap/rhea/combined-swap-review'
import { EvmTransactionError } from '@/infrastructure/chains/evm'
import {
  requiredRheaEvmApproval,
  rheaAllowanceDeadline
} from '@/services/swap/rhea/rhea-evm-approval'
import type { EvmTransferApprovalResult } from '@/services/chains/evm/evm-transfer-orchestrator'
import type { BackgroundEvmTransferRouter } from '../chains/evm/evm-transfer-router'
import { getTrustedChainAdapter } from '../chains/index'
import type { EvmTransferExecutionMode } from '../chains/evm/evm-transfer-controller'
import { isGasStationFundingActivityGraph } from '@/infrastructure/persistence/repositories/transaction-repository-support'
import { DedupPromise, SerialTaskQueue } from '@/lib/async-utils'
import { getErrorCause } from '@/lib/errors'
import type {
  CombinedEvmSwapInput,
  CombinedEvmSwapProgress,
  CombinedReviewReason
} from '@/core/swap/swap-approval-types'

export const COMBINED_EVM_SWAP_ALARM = 'combined-evm-swap'
const PREFIX = 'combined_evm_swap:'
const RETAIN_MS = 24 * 60 * 60_000
class CombinedEvmSwapReviewError extends Error {
  constructor(
    readonly reason:
      | 'invalid-input'
      | 'account-changed'
      | 'no-active-session'
      | 'approval-unavailable'
      | 'approval-changed'
      | 'quote-expired-or-changed'
      | 'swap-plan-changed'
      | 'approval-plan-changed'
      | 'fee-budget-changed'
      | 'runtime-unavailable'
  ) {
    super('Swap review is unavailable. Review the Swap again.')
  }
}

interface AccountContext {
  readonly network: string
  readonly walletId: string | null
  readonly accountId: string | null
  readonly unlockEpoch: string | null
}

interface RecordEntry {
  readonly scope: TransactionAccountScope
  readonly network: string
  readonly unlockEpoch: string
  readonly input: CombinedEvmSwapInput
  readonly feeLimit: { readonly maxFeePerGasWei: string; readonly swapFeeWei: string }
  readonly createdAt: number
  readonly confirmedAt?: number
  readonly simulationRetryAfter?: number
  readonly approvalBroadcast?: true
  readonly swap?: { readonly id: string; readonly fingerprint: string }
  readonly progress: CombinedEvmSwapProgress
}

interface Options {
  readonly router: () => BackgroundEvmTransferRouter | null
  readonly quote: RheaSwapSessionCoordinator | null
  readonly readAccount: () => Promise<AccountContext>
  readonly readGraph: (
    scope: TransactionAccountScope,
    id: string
  ) => Promise<TransactionGraph | null>
  readonly validateQuote: (
    binding: RheaSwapTransactionBinding,
    executionMode: EvmTransferExecutionMode
  ) => Promise<void>
  readonly checkApproval: (scope: TransactionAccountScope, chainId: string) => Promise<void>
  readonly schedule: () => Promise<void>
}

function parseInput(value: unknown): CombinedEvmSwapInput {
  if (!value || typeof value !== 'object') throw new CombinedEvmSwapReviewError('invalid-input')
  const input = value as Partial<CombinedEvmSwapInput>
  if (
    typeof input.approvalFingerprint !== 'string' ||
    !/^[0-9a-f]{64}$/.test(input.approvalFingerprint) ||
    typeof input.feeBudgetWei !== 'string' ||
    !/^[1-9][0-9]{0,77}$/.test(input.feeBudgetWei) ||
    (input.executionMode !== undefined &&
      input.executionMode !== 'main' &&
      input.executionMode !== 'private') ||
    (input.existingTransactionId === undefined) !== (input.existingSegmentId === undefined) ||
    (input.gasStationBuffer !== undefined && typeof input.gasStationBuffer !== 'boolean')
  )
    throw new CombinedEvmSwapReviewError('invalid-input')
  return {
    approvalId: parseTransactionId(input.approvalId),
    approvalFingerprint: input.approvalFingerprint,
    binding: parseRheaSwapTransactionBinding(input.binding),
    executionMode: input.executionMode ?? 'main',
    feeBudgetWei: input.feeBudgetWei,
    feeSelection: parseEvmFeeSelection(input.feeSelection),
    ...(input.existingTransactionId === undefined
      ? {}
      : {
          existingTransactionId: parseTransactionId(input.existingTransactionId),
          existingSegmentId: parseTransactionSegmentId(input.existingSegmentId)
        }),
    ...(input.gasStationBuffer === true ? { gasStationBuffer: true } : {})
  }
}

function origin(graph: TransactionGraph | null) {
  return graph?.segments.find(segment => segment.role === 'origin')
}

function failed(graph: TransactionGraph | null): boolean {
  return graph?.root.status === 'failed' || origin(graph)?.status === 'failed'
}

function signingFailureMessage(
  error: unknown,
  step: 'Token approval' | 'Swap',
  preparedUntil?: number
): string | undefined {
  const retry = 'Review the Swap again.'
  if (error instanceof KeyringError) {
    if (error.code === 'SIGNING_COMMAND_EXPIRED') return `${step} signing expired. ${retry}`
    if (error.code === 'SIGNING_COMMAND_CANCELLED' || error.code === 'SIGNING_COMMAND_NOT_FOUND') {
      return `${step} signing is no longer available. ${retry}`
    }
  }
  if (error instanceof EvmTransactionError && error.code === 'stale-nonce') {
    return `Your recent transactions changed. ${retry}`
  }
  if (error instanceof CombinedEvmSwapReviewError) return error.message
  if (error instanceof Error) {
    if (
      error.message === 'EVM signing request expired' ||
      (error.message === 'Pending EVM transfer was not found' &&
        preparedUntil !== undefined &&
        preparedUntil <= Date.now())
    ) {
      return `${step} signing expired. ${retry}`
    }
    if (error.message === 'RHEA Swap quote expired') return `The Swap quote expired. ${retry}`
    if (
      [
        'Pending EVM transfer integrity check failed',
        'Approved EVM signing request could not be persisted',
        'Signed EVM transaction failed integrity validation',
        'Signed EVM transaction failed integrity validation (result-envelope)',
        'Signed EVM transaction could not be persisted'
      ].includes(error.message)
    ) {
      return `${step} could not be submitted. ${retry}`
    }
  }
}

function matchesAccount(
  record: Pick<RecordEntry, 'network' | 'scope'>,
  account: AccountContext
): boolean {
  return (
    record.network === account.network &&
    record.scope.keyDomainId === account.walletId &&
    record.scope.accountId === account.accountId
  )
}

function isPending(progress: CombinedEvmSwapProgress): boolean {
  return progress.status === 'approving' || progress.status === 'submitting'
}

export class CombinedEvmSwap {
  private readonly queue = new SerialTaskQueue()
  private readonly polling = new DedupPromise<void>()
  private retryTimer: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly options: Options) {}

  start(value: unknown): Promise<CombinedEvmSwapProgress> {
    return this.queue.run(async () => {
      const input = parseInput(value)
      const existing = await this.read(input.approvalId)
      if (existing) {
        if (!matchesAccount(existing, await this.options.readAccount()))
          throw new CombinedEvmSwapReviewError('account-changed')
        return existing.progress
      }
      const router = this.options.router()
      if (!router) throw new CombinedEvmSwapReviewError('runtime-unavailable')
      const account = await this.options.readAccount()
      if (!account.unlockEpoch) throw new CombinedEvmSwapReviewError('no-active-session')
      const pending = await router.getPendingApproval(input.approvalId)
      if (!pending) throw new CombinedEvmSwapReviewError('approval-unavailable')
      if (
        pending.graph.root.kind !== 'approve' ||
        pending.review.payloadFingerprint.digestHex !== input.approvalFingerprint
      ) {
        throw new CombinedEvmSwapReviewError('approval-changed')
      }
      const draft = {
        scope: pending.graph.root.scope,
        network: account.network,
        unlockEpoch: account.unlockEpoch,
        input,
        createdAt: Date.now(),
        progress: { status: 'approving' as const, approvalId: input.approvalId }
      }
      if (!matchesAccount(draft, account)) throw new CombinedEvmSwapReviewError('account-changed')
      if (input.existingTransactionId) {
        if (await this.findReservation(input.existingTransactionId, account))
          throw new CombinedEvmSwapReviewError('approval-changed')
        await this.assertReservationAvailable(draft.scope, input)
      }
      const feeLimit = await this.readReviewedPlan(input, pending.review.summary)
      const record = { ...draft, feeLimit }
      await this.options.schedule()
      await this.write(record)
      const next = await this.advance(record)
      if (isPending(next.progress)) this.pollSoon()
      return next.progress
    })
  }

  async get(id: string): Promise<CombinedEvmSwapProgress | null> {
    const entry = await this.read(parseTransactionId(id))
    return entry && matchesAccount(entry, await this.options.readAccount()) ? entry.progress : null
  }

  async getByReservedTransactionId(id: string): Promise<CombinedEvmSwapProgress | null> {
    return this.findReservation(parseTransactionId(id), await this.options.readAccount())
  }

  private async findReservation(transactionId: string, account: AccountContext) {
    const records = await chrome.storage.session.get(null)
    for (const [key, value] of Object.entries(records)) {
      if (!key.startsWith(PREFIX)) continue
      const record = value as RecordEntry
      if (record.input.existingTransactionId === transactionId && matchesAccount(record, account))
        return record.progress
    }
    return null
  }

  private async assertReservationAvailable(
    scope: TransactionAccountScope,
    input: CombinedEvmSwapInput
  ) {
    if (!input.existingTransactionId) return
    const graph = await this.options.readGraph(scope, input.existingTransactionId)
    if (
      !graph ||
      graph.root.status !== 'created' ||
      !isGasStationFundingActivityGraph(graph) ||
      origin(graph)?.id !== input.existingSegmentId
    )
      throw new CombinedEvmSwapReviewError('swap-plan-changed')
  }

  poll(): Promise<void> {
    return this.polling.run(() =>
      this.queue.run(async () => {
        const records = await chrome.storage.session.get(null)
        let pending = false
        let recent = false
        for (const [key, value] of Object.entries(records)) {
          if (!key.startsWith(PREFIX)) continue
          const record = value as RecordEntry
          if (Date.now() - record.createdAt > RETAIN_MS) {
            await chrome.storage.session.remove(key)
          } else if (isPending(record.progress)) {
            const next = await this.advance(record).catch(error => {
              console.error(error)
              return record
            })
            if (isPending(next.progress)) {
              pending = true
              recent ||= Date.now() - next.createdAt < 30_000
            }
          }
        }
        if (pending) await this.options.schedule()
        if (recent) this.pollSoon()
      })
    )
  }

  private pollSoon(): void {
    if (this.retryTimer !== undefined) return
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined
      void this.poll().catch(console.error)
    }, 3_000)
  }

  private async read(id: string): Promise<RecordEntry | undefined> {
    const key = PREFIX + id
    return (await chrome.storage.session.get(key))[key] as RecordEntry | undefined
  }

  private async write(record: RecordEntry): Promise<RecordEntry> {
    await chrome.storage.session.set({ [PREFIX + record.input.approvalId]: record })
    return record
  }

  private update(record: RecordEntry, progress: CombinedEvmSwapProgress): Promise<RecordEntry> {
    return this.write({ ...record, progress })
  }

  private async readReviewedPlan(input: CombinedEvmSwapInput, summary: SigningSummary) {
    const { quote } = this.options
    if (!quote) throw new CombinedEvmSwapReviewError('runtime-unavailable')
    if (summary.schema !== 'evm.transaction.v1') {
      throw new CombinedEvmSwapReviewError('approval-plan-changed')
    }
    const { binding } = input
    const view = await quote.readQuoteView(binding.quoteHandle)
    const build = await quote.readPreparedBuild(binding.quoteHandle)
    const plan = await quote.readEvmTransactionPlan(binding.quoteHandle)
    const issue = getCombinedApprovalReviewIssue({ binding, quote: view, build, plan, summary })
    if (issue) throw new CombinedEvmSwapReviewError(issue)
    await this.options.validateQuote(binding, input.executionMode ?? 'main')
    const limit = getReviewedCombinedSwapFeeLimit(
      plan,
      summary.fields,
      input.feeBudgetWei,
      input.gasStationBuffer === true
    )
    if (!limit) throw new CombinedEvmSwapReviewError('fee-budget-changed')
    return {
      maxFeePerGasWei: limit.maxFeePerGasWei.toString(),
      swapFeeWei: limit.swapFeeWei.toString()
    }
  }

  private async advance(record: RecordEntry): Promise<RecordEntry> {
    const router = this.options.router()
    const quote = this.options.quote
    if (!router || !quote) return record
    const { transaction } = getTrustedChainAdapter({
      family: 'evm',
      capability: 'transaction',
      scope: router
    })
    const { input, scope } = record
    const readReviewed = async (id: string, fingerprint: string) => {
      const persisted = await this.options.readGraph(scope, id)
      // Gas Station keeps a created placeholder under the reserved Swap ID until signing.
      const pending =
        !persisted ||
        persisted.root.status === 'created' ||
        persisted.root.status === 'prepared' ||
        persisted.root.status === 'approved' ||
        isGasStationFundingActivityGraph(persisted)
          ? await router.readPendingGraph(scope, id, fingerprint)
          : null
      const graph = pending?.graph ?? persisted
      return {
        graph,
        signingExpiresAt: pending?.expiresAt,
        preparedUntil:
          persisted?.root.status !== 'approved' &&
          graph?.root.status === 'prepared' &&
          origin(graph)?.status === 'prepared'
            ? pending?.expiresAt
            : undefined
      }
    }
    const approvalReview = await readReviewed(input.approvalId, input.approvalFingerprint)
    let approval = approvalReview.graph
    if (
      approval &&
      ['signed', 'broadcast', 'confirming'].includes(origin(approval)?.status ?? '')
    ) {
      await this.options.checkApproval(scope, input.binding.origin.chainId).catch(console.error)
      approval = (await this.options.readGraph(scope, input.approvalId)) ?? approval
    }
    const approvalHash = origin(approval)?.evidence?.transactionHash ?? record.progress.approvalHash
    const base = { approvalId: input.approvalId, ...(approvalHash ? { approvalHash } : {}) }
    const review = (message?: string, reason?: CombinedReviewReason) =>
      this.update(record, { ...base, status: 'review-required', message, reason })
    const reviewFee = () =>
      review('The network fee exceeds the limit you approved.', 'fee-cap-exceeded')
    const approvalFailed = (graph: TransactionGraph | null, message?: string) => {
      const hash = origin(graph)?.evidence?.transactionHash ?? approvalHash
      return this.update(record, {
        approvalId: input.approvalId,
        ...(hash ? { approvalHash: hash } : {}),
        status: 'approval-failed',
        message
      })
    }
    const swapReview = record.swap && (await readReviewed(record.swap.id, record.swap.fingerprint))
    const swap = swapReview?.graph ?? null
    const swapOrigin = origin(swap)
    const swapHash = swapOrigin?.evidence?.transactionHash
    if (record.swap && failed(swap)) {
      return review('Token approved, but the swap did not go through. Review a new quote.')
    }
    if (
      record.swap &&
      swapHash &&
      (swapOrigin.status === 'broadcast' ||
        swapOrigin.status === 'confirming' ||
        swapOrigin.status === 'final' ||
        swapOrigin.evidence?.blockHash)
    ) {
      return this.update(record, { ...base, status: 'broadcast', swapId: record.swap.id, swapHash })
    }
    if (failed(approval)) return approvalFailed(approval)
    const account = await this.options.readAccount()
    const canSign = matchesAccount(record, account) && record.unlockEpoch === account.unlockEpoch
    const authorize = async () => {
      const latest = await this.options.readAccount()
      if (!matchesAccount(record, latest) || record.unlockEpoch !== latest.unlockEpoch) {
        throw new CombinedEvmSwapReviewError('account-changed')
      }
      if (input.binding.expiresAt <= Date.now()) {
        throw new CombinedEvmSwapReviewError('quote-expired-or-changed')
      }
    }
    const expired = input.binding.expiresAt <= Date.now()
    if (approval?.root.status !== 'final') {
      const { preparedUntil, signingExpiresAt } = approvalReview
      if (!approvalHash && signingExpiresAt !== undefined && signingExpiresAt <= Date.now()) {
        return approvalFailed(null, 'Token approval signing expired. Review the Swap again.')
      }
      if (!approvalHash && preparedUntil !== undefined && (expired || !canSign)) {
        return review('Review the Swap again to continue.')
      }
      let submission: EvmTransferApprovalResult | undefined
      if (canSign) {
        try {
          if (origin(approval)?.status === 'signed' && !record.approvalBroadcast) {
            submission = await transaction.resume(input.approvalId)
          } else if (preparedUntil !== undefined && !approvalHash) {
            submission = await transaction.approve(
              input.approvalId,
              input.approvalFingerprint,
              authorize
            )
          }
        } catch (error) {
          console.error(getErrorCause(error))
          const message = !approvalHash
            ? signingFailureMessage(error, 'Token approval', preparedUntil)
            : undefined
          if (message) return approvalFailed(null, message)
        }
      }
      if (submission && 'cause' in submission) console.error(getErrorCause(submission.cause))
      const latest = submission?.graph ?? approval
      if (failed(latest)) return approvalFailed(latest)
      const hash = origin(latest)?.evidence?.transactionHash ?? approvalHash
      const broadcast =
        submission?.status === 'broadcast' ||
        ['broadcast', 'confirming'].includes(origin(latest)?.status ?? '') ||
        record.approvalBroadcast
      if (hash !== record.progress.approvalHash || broadcast !== record.approvalBroadcast) {
        return this.write({
          ...record,
          ...(broadcast ? { approvalBroadcast: true } : {}),
          progress: {
            approvalId: input.approvalId,
            status: 'approving',
            ...(hash ? { approvalHash: hash } : {})
          }
        })
      }
      return record
    }
    const swapPreparedUntil = swapReview?.preparedUntil
    const swapSigningExpiresAt = swapReview?.signingExpiresAt
    if (!swapHash && swapSigningExpiresAt !== undefined && swapSigningExpiresAt <= Date.now()) {
      return review('Token approved. Swap signing expired. Review the Swap again.')
    }
    if (record.swap && swapPreparedUntil === undefined) {
      const { id } = record.swap
      if (swapHash && swapOrigin?.status === 'signed' && canSign && !expired) {
        return this.submitSwap(record, base, id, () => transaction.resume(id))
      }
      if (expired && approvalHash !== record.progress.approvalHash) {
        return this.update(record, { ...base, status: 'submitting' })
      }
      return record
    }
    if (expired)
      return review(
        'Token approved. The quote expired. Review a new quote to continue.',
        canSign && !record.swap ? 'quote-expired' : undefined
      )
    if (!canSign) return review('Token approved. Review the Swap again to continue.')
    if (record.simulationRetryAfter && Date.now() < record.simulationRetryAfter) return record
    const confirmedAt = record.confirmedAt ?? Date.now()
    if (record.confirmedAt === undefined) {
      record = await this.write({
        ...record,
        confirmedAt,
        progress: { ...base, status: 'submitting' }
      })
    }
    const plan = await quote.readEvmTransactionPlan(input.binding.quoteHandle).catch(error => {
      console.error(error)
      return null
    })
    if (!plan?.approval || plan.executionId !== input.binding.executionId)
      return review('Token approved. Review the Swap again to continue.')
    const required = await requiredRheaEvmApproval({
      approval: plan.approval,
      chainId: input.binding.origin.chainId,
      owner: input.binding.sender,
      executionMode: input.executionMode ?? 'main',
      getTokenAllowance: router.getTokenAllowance.bind(router)
    })
    if (required) {
      return Date.now() >= rheaAllowanceDeadline(confirmedAt)
        ? review('The approved amount is too low. Review the swap again.')
        : record
    }
    await authorize()
    if (record.swap) {
      const { id, fingerprint } = record.swap
      return this.submitSwap(
        record,
        base,
        id,
        () => transaction.approve(id, fingerprint, authorize),
        swapPreparedUntil
      )
    }
    const { feeLimit } = record
    let prepared: Awaited<ReturnType<BackgroundEvmTransferRouter['prepareContractCall']>>
    try {
      await this.assertReservationAvailable(scope, input)
      prepared = await router.prepareContractCall(
        {
          chainId: input.binding.origin.chainId,
          contractAddress: plan.transaction.to,
          valueRaw: plan.transaction.value,
          calldata: plan.transaction.data
        },
        input.feeSelection,
        input.binding,
        input.executionMode ?? 'main',
        undefined,
        {
          maxFeePerGas: BigInt(feeLimit.maxFeePerGasWei),
          maximumFee: BigInt(feeLimit.swapFeeWei)
        },
        input.existingTransactionId,
        input.existingSegmentId,
        input.gasStationBuffer === true
      )
    } catch (error) {
      if (error instanceof CombinedEvmSwapReviewError) return review(error.message)
      if (error instanceof EvmTransactionError) {
        if (error.code === 'reviewed-fee-cap-too-low') {
          console.error(error.cause ?? error)
          return reviewFee()
        }
        if (error.code === 'insufficient-funds') {
          console.error(error.cause ?? error)
          return review('Token approved. Add funds for the network fee, then review again.')
        }
        if (error.code === 'minimum-return-not-met') {
          console.error(error.cause ?? error)
          const { message } = createEvmWalletRuntimeError(error.code)
          return review(`Token approved. ${message}`, error.code)
        }
        if (error.code === 'simulation-failed') {
          console.error(error.cause ?? error)
          if (!record.simulationRetryAfter) {
            return this.write({ ...record, simulationRetryAfter: Date.now() + 3_000 })
          }
          return review()
        }
      }
      throw error
    }
    const summary = prepared.review.summary
    const issue =
      summary.schema !== 'evm.transaction.v1' ||
      prepared.graph.root.scope.keyDomainId !== scope.keyDomainId ||
      prepared.graph.root.scope.accountId !== scope.accountId
        ? 'transaction-changed'
        : getCombinedSwapReviewIssue(
            summary,
            {
              swapFeeWei: BigInt(feeLimit.swapFeeWei),
              maxFeePerGasWei: BigInt(feeLimit.maxFeePerGasWei)
            },
            plan.transaction,
            input.binding.sender
          )
    if (issue) {
      await router.reject(prepared.graph.root.id).catch(console.error)
      return issue === 'fee-cap-exceeded'
        ? reviewFee()
        : review('The Swap transaction changed after token approval.')
    }
    const reserved = await this.write({
      ...record,
      swap: {
        id: prepared.graph.root.id,
        fingerprint: prepared.review.payloadFingerprint.digestHex
      }
    })
    return this.advance(reserved)
  }

  private async submitSwap(
    record: RecordEntry,
    base: Pick<CombinedEvmSwapProgress, 'approvalId' | 'approvalHash'>,
    swapId: string,
    submit: () => Promise<EvmTransferApprovalResult>,
    preparedUntil?: number
  ): Promise<RecordEntry> {
    const fail = (message: string) =>
      this.update(record, {
        ...base,
        status: 'review-required',
        message: `Token approved. ${message}`
      })
    try {
      const submitted = await submit()
      if ('cause' in submitted) console.error(getErrorCause(submitted.cause))
      if (failed(submitted.graph)) return fail('The Swap failed. Review the Swap again.')
      const swapHash = origin(submitted.graph)?.evidence?.transactionHash
      if (submitted.status === 'broadcast' && swapHash) {
        return this.update(record, { ...base, status: 'broadcast', swapId, swapHash })
      }
    } catch (error) {
      console.error(getErrorCause(error))
      const message =
        preparedUntil !== undefined
          ? signingFailureMessage(error, 'Swap', preparedUntil)
          : undefined
      if (message) return fail(message)
    }
    return record
  }
}

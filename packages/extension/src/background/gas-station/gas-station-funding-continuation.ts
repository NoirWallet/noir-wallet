import { inflateGasStationGas } from '@/core/chains/evm/fee-selection'
import { assessCombinedSwapFee } from '@/services/swap/rhea/combined-swap-review'
import {
  requiredRheaEvmApproval,
  waitForRheaEvmAllowance
} from '@/services/swap/rhea/rhea-evm-approval'
import { chainFamilyForId } from '@/core/chains/registry/chain-ids'
import type { BackgroundEvmTransferRouter } from '../chains/evm/evm-transfer-router'
import { getTrustedChainAdapter } from '../chains/index'
import type { CombinedEvmSwap } from '../swap/combined-evm-swap'
import type {
  ConfidentialFundingCoordinator,
  PrepareConfidentialFundingInput
} from '../confidential/confidential-funding-coordinator'
import type { RheaSwapSessionCoordinator } from '../swap/rhea/rhea-swap-session-coordinator'
import type { BackgroundNearTransferController } from '../chains/near/near-transfer-controller'
import type { createRheaSwapActions } from '../swap/rhea/rhea-swap-actions'
import { saveSwapApprovalContinuation } from '../swap/swap-approval-continuation'
import type {
  GasStationFundingResult,
  GasStationFundingTask
} from '@/core/gas-station/funding-task'
import { readNearBalanceShortage } from '@/core/chains/near/balance-shortage'

export class GasStationReviewExpiredError extends Error {}

export class GasStationFundingLockedError extends Error {
  constructor() {
    super('Wallet is locked')
    this.name = 'GasStationFundingLockedError'
  }
}

/** The gas payment settled but the funded balance is not visible on-chain yet. */
export class GasStationFundingPendingError extends Error {
  constructor() {
    super('Gas Station funding is waiting for the funded balance')
    this.name = 'GasStationFundingPendingError'
  }
}

export interface GasStationFundingContinuationDeps {
  readonly now: () => number
  readonly isUnlocked: () => Promise<boolean>
  readonly readActiveScope: () => Promise<{
    network: string
    keyDomainId: string
    accountId: string
  } | null>
  readonly router: () => BackgroundEvmTransferRouter | null
  readonly near: () => BackgroundNearTransferController | null
  readonly rhea: RheaSwapSessionCoordinator | null
  readonly rheaActions: () => ReturnType<typeof createRheaSwapActions> | null
  readonly combined: CombinedEvmSwap | null
  readonly confidential: () => ConfidentialFundingCoordinator | null
  readonly openHardwareSignTab: (transactionId: string) => Promise<void>
  /** Resolves once the funded account can sign, which takes a moment when funding created it. */
  readonly waitForNearAccount: (accountId: string) => Promise<void>
  /** Reads a native balance in base units for the task's chain family; null when the RPC cannot answer. */
  readonly readNativeBalance: (chainId: string, address: string) => Promise<string | null>
}

function originHash(graph: {
  segments: readonly { role: string; evidence?: { transactionHash?: string } }[]
}) {
  return graph.segments.find(segment => segment.role === 'origin')?.evidence?.transactionHash
}

async function assertContinuationScope(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps
): Promise<void> {
  await assertUnlockedContinuationScope(task, deps)
  const now = deps.now()
  if (!(task.expiresAt > now)) {
    throw new GasStationReviewExpiredError('The reviewed transaction expired. Review it again.')
  }
  if (task.continuation.kind === 'swap' && !(task.continuation.binding.expiresAt > now)) {
    throw new GasStationReviewExpiredError('The swap quote expired. Get a new quote.')
  }
}

async function assertUnlockedContinuationScope(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps
): Promise<void> {
  if (!(await deps.isUnlocked())) throw new GasStationFundingLockedError()
  const active = await deps.readActiveScope()
  if (
    !active ||
    active.network !== task.network ||
    active.keyDomainId !== task.keyDomainId ||
    active.accountId !== task.accountId
  ) {
    throw new GasStationFundingLockedError()
  }
}

async function approvePrepared(
  deps: GasStationFundingContinuationDeps,
  transactionId: string,
  fingerprint: string,
  authorize?: () => Promise<void>
) {
  const router = deps.router()
  if (!router) throw new Error('EVM transfers are unavailable')
  return getTrustedChainAdapter({
    family: 'evm',
    capability: 'transaction',
    scope: router
  }).transaction.approve(transactionId, fingerprint, authorize)
}

async function prepareFundedSend<Review>(prepare: () => Promise<Review>): Promise<Review> {
  try {
    return await prepare()
  } catch (cause) {
    if (!(cause instanceof Error) || !/insufficient/i.test(cause.message)) throw cause
    return prepare()
  }
}

async function continueNearPublicSend(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps
): Promise<GasStationFundingResult> {
  if (task.continuation.kind !== 'public-send') throw new Error('Invalid public send continuation')
  const near = deps.near()
  if (!near) throw new Error('NEAR transfers are unavailable')
  const recovered = await near.recoverPublicSend(task)
  if (recovered) return publicSendResult(recovered)
  const continuation = task.continuation
  const prepared = await prepareFundedSend(() =>
    near.prepare(
      {
        assetId: continuation.assetId,
        recipient: continuation.recipient,
        amountRaw: continuation.amountRaw
      },
      undefined,
      {
        stationPaysGas: true,
        existingTransactionId: task.transactionId,
        existingSegmentId: task.segmentId
      }
    )
  )
  const signerId =
    prepared.review.summary.schema === 'near.transaction.v1' &&
    'signerId' in prepared.review.summary.fields
      ? prepared.review.summary.fields.signerId
      : null
  if (signerId !== continuation.sourceAddress) {
    await near.reject(prepared.graph.root.id).catch(() => {})
    throw new Error('Check the sending account and review the transfer again.')
  }
  const approved = await getTrustedChainAdapter({
    family: 'near',
    capability: 'transaction',
    scope: near
  }).transaction.approve(prepared.graph.root.id, prepared.review.payloadFingerprint.digestHex)
  return publicSendResult(approved)
}

function publicSendResult(
  approved: Awaited<ReturnType<BackgroundNearTransferController['approve']>>
): GasStationFundingResult {
  return {
    kind: 'public-send',
    transactionId: approved.graph.root.id,
    transactionHash: originHash(approved.graph),
    status: approved.status,
    graph: approved.graph
  }
}

async function continueNearPrivateSend(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps
): Promise<GasStationFundingResult> {
  if (task.continuation.kind !== 'near-private-send') {
    throw new Error('Invalid private send continuation')
  }
  const near = deps.near()
  if (!near) throw new Error('NEAR transfers are unavailable')
  const continuation = task.continuation
  const prepare = () =>
    near.prepare(
      {
        kind: 'near-private-send',
        source: continuation.source,
        assetId: continuation.assetId,
        amountRaw: continuation.amountRaw,
        recipient: continuation.recipient,
        slippageTolerance: continuation.slippageTolerance,
        deadline: continuation.deadline,
        quote: continuation.quote
      },
      undefined,
      {
        stationPaysGas: true,
        existingTransactionId: task.transactionId,
        existingSegmentId: task.segmentId
      }
    )
  let prepared
  try {
    prepared = await prepare()
  } catch (cause) {
    if (!(cause instanceof Error) || !/insufficient/i.test(cause.message)) throw cause
    prepared = await prepare()
  }
  const signerId =
    prepared.review.summary.schema === 'near.transaction.v1' &&
    'signerId' in prepared.review.summary.fields
      ? prepared.review.summary.fields.signerId
      : null
  if (signerId !== continuation.sourceAddress) {
    await near.reject(prepared.graph.root.id).catch(() => {})
    throw new Error('Check the sending account and review the transfer again.')
  }
  const approved = await near.approve(
    prepared.graph.root.id,
    prepared.review.payloadFingerprint.digestHex
  )
  return {
    kind: 'near-private-send',
    transactionId: approved.graph.root.id,
    transactionHash: originHash(approved.graph),
    status: approved.status,
    graph: approved.graph
  }
}

async function continuePublicSend(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps
): Promise<GasStationFundingResult> {
  if (task.continuation.kind !== 'public-send') throw new Error('Invalid public send continuation')
  if (chainFamilyForId(task.chainId) === 'near') return continueNearPublicSend(task, deps)
  const router = deps.router()
  if (!router) throw new Error('EVM transfers are unavailable')
  const continuation = task.continuation
  if (!continuation.feeSelection) throw new Error('Invalid public send continuation')
  const prepared = await prepareFundedSend(() =>
    router.prepare(
      {
        assetId: continuation.assetId,
        recipient: continuation.recipient,
        amountRaw: continuation.amountRaw
      },
      undefined,
      continuation.feeSelection,
      'main',
      undefined,
      undefined,
      task.transactionId,
      task.segmentId,
      true
    )
  )
  const summary = prepared.review.summary
  if (
    summary.schema !== 'evm.transaction.v1' ||
    summary.fields.from.toLowerCase() !== continuation.sourceAddress.toLowerCase()
  ) {
    await router.reject(prepared.graph.root.id).catch(() => {})
    throw new Error('Check the sending account and review the transfer again.')
  }
  const approved = await approvePrepared(
    deps,
    prepared.graph.root.id,
    prepared.review.payloadFingerprint.digestHex
  )
  if (approved.status === 'external-signature-required') {
    await deps.openHardwareSignTab(approved.transactionId)
    return { kind: 'awaiting-signature', transactionId: approved.transactionId, family: 'evm' }
  }
  return publicSendResult(approved)
}

async function continueConfidential(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps
): Promise<GasStationFundingResult> {
  if (task.continuation.kind !== 'confidential')
    throw new Error('Invalid confidential continuation')
  const coordinator = deps.confidential()
  if (!coordinator) throw new Error('Shield funding is unavailable')
  const request = {
    ...task.continuation.request,
    reservedPlanId: task.continuation.planId,
    gasStationBuffer: true,
    ...(task.chainId.startsWith('near:') ? { stationPaysGas: true } : {})
  } as PrepareConfidentialFundingInput
  const review = await coordinator.prepare(request)
  if (review.planId !== task.continuation.planId || review.transactionId !== task.transactionId) {
    throw new Error('The funding plan does not match the reviewed transfer')
  }
  const plan =
    review.phase === 'prepared'
      ? await coordinator.confirm(review.planId, review.payloadFingerprint)
      : review
  return {
    kind: 'confidential',
    planId: plan.planId,
    transactionId: plan.transactionId,
    phase: plan.phase
  }
}

async function continueNearSwap(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps
): Promise<GasStationFundingResult> {
  if (task.continuation.kind !== 'swap') throw new Error('Invalid swap continuation')
  const actions = deps.rheaActions()
  const rhea = deps.rhea
  if (!actions || !rhea) throw new Error('Swap is unavailable')
  const continuation = task.continuation
  await rhea.readQuoteView(continuation.quoteHandle)
  if (await actions.hasSignedPending(continuation.quoteHandle)) {
    throw new Error('The swap already has a signed transaction. Check Activity before retrying.')
  }
  await actions.cancel(continuation.quoteHandle).catch(() => {})
  const authorize = () => assertContinuationScope(task, deps)
  await authorize()
  const prepare = () =>
    actions.prepare(continuation.quoteHandle, continuation.binding, continuation.executionMode, {
      stationPaysGas: true
    })
  let prepared
  try {
    prepared = await prepare()
  } catch (cause) {
    if (!(cause instanceof Error) || !readNearBalanceShortage(cause.message)) throw cause
    await authorize()
    prepared = await prepare()
  }
  const confirmed = await actions.confirm(
    continuation.quoteHandle,
    prepared.review.payloadFingerprint,
    authorize,
    { stationPaysGas: true }
  )
  const graph = 'graph' in confirmed ? confirmed.graph : undefined
  const transactionId =
    graph?.root.id ??
    ('transactionId' in confirmed ? confirmed.transactionId : continuation.quoteHandle)
  const transactionHash = graph
    ? originHash(graph)
    : 'sourceHash' in confirmed
      ? confirmed.sourceHash
      : 'submission' in confirmed
        ? confirmed.submission.sourceHash
        : undefined
  return {
    kind: 'swap',
    transactionId,
    transactionHash,
    status: 'broadcast'
  }
}

async function continueSwap(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps,
  checkpointApproval: (approvalId: string) => Promise<void>
): Promise<GasStationFundingResult> {
  if (task.continuation.kind !== 'swap') throw new Error('Invalid swap continuation')
  if (chainFamilyForId(task.continuation.sourceChainId) === 'near')
    return continueNearSwap(task, deps)
  const router = deps.router()
  const rhea = deps.rhea
  if (!router || !rhea) throw new Error('Swap is unavailable')
  const continuation = task.continuation
  if (!continuation.feeSelection) throw new Error('Invalid swap continuation')
  const authorize = () => assertContinuationScope(task, deps)
  await rhea.readQuoteView(continuation.quoteHandle)
  const plan = await rhea.readEvmTransactionPlan(continuation.quoteHandle)
  if (plan.executionId !== continuation.binding.executionId) {
    throw new Error('The swap quote changed. Get a new quote.')
  }
  const allowance = {
    approval: plan.approval,
    chainId: continuation.sourceChainId,
    owner: continuation.sourceAddress,
    executionMode: continuation.executionMode,
    getTokenAllowance: (...args: Parameters<BackgroundEvmTransferRouter['getTokenAllowance']>) =>
      router.getTokenAllowance(...args)
  }
  const requiredApproval = await requiredRheaEvmApproval(allowance)

  const prepareSwap = async () => {
    const { transaction } = plan
    if (continuation.sourceAssetKind === 'native' && transaction.data === '0x') {
      return router.prepare(
        {
          assetId: continuation.sourceAssetId,
          recipient: transaction.to,
          amountRaw: transaction.value
        },
        undefined,
        continuation.feeSelection,
        continuation.executionMode,
        continuation.binding,
        undefined,
        task.transactionId,
        task.segmentId,
        true
      )
    }
    return router.prepareContractCall(
      {
        chainId: continuation.sourceChainId,
        contractAddress: transaction.to,
        valueRaw: transaction.value,
        calldata: transaction.data
      },
      continuation.feeSelection,
      continuation.binding,
      continuation.executionMode,
      undefined,
      undefined,
      task.transactionId,
      task.segmentId,
      true
    )
  }

  const submitSwap = async (): Promise<GasStationFundingResult> => {
    await authorize()
    const prepared = await prepareSwap()
    try {
      if (await requiredRheaEvmApproval(allowance)) {
        throw new Error('The approved amount is too low. Review the swap again.')
      }
      await authorize()
    } catch (error) {
      await router.reject(prepared.graph.root.id).catch(() => {})
      throw error
    }
    const approved = await approvePrepared(
      deps,
      prepared.graph.root.id,
      prepared.review.payloadFingerprint.digestHex,
      authorize
    )
    if (approved.status === 'external-signature-required') {
      await deps.openHardwareSignTab(approved.transactionId)
      return { kind: 'awaiting-signature', transactionId: approved.transactionId, family: 'evm' }
    }
    return {
      kind: 'swap',
      transactionId: approved.graph.root.id,
      transactionHash: originHash(approved.graph),
      status: approved.status
    }
  }
  if (!requiredApproval) return submitSwap()
  if (task.result?.kind === 'swap' && task.result.approvalPending) {
    await waitForRheaEvmAllowance(
      allowance,
      deps.now,
      Math.min(task.expiresAt, continuation.binding.expiresAt)
    )
    return submitSwap()
  }

  if (continuation.approvalMode === 'unavailable') {
    throw new Error('This route requires a token approval that is unavailable.')
  }

  let swapPlan =
    continuation.allowCombinedApproval && continuation.approvalMode === 'combined' ? plan : null
  if (swapPlan?.transaction.value === '0') {
    swapPlan = await rhea.estimateEvmTransactionPlan(
      continuation.quoteHandle,
      plan.executionId,
      async () => undefined
    )
  }
  await authorize()
  const approvalReview = await router.prepareContractCall(
    {
      chainId: continuation.sourceChainId,
      contractAddress: requiredApproval.transaction.to,
      valueRaw: requiredApproval.transaction.value,
      calldata: requiredApproval.transaction.data
    },
    continuation.feeSelection,
    undefined,
    continuation.executionMode,
    undefined,
    undefined,
    undefined,
    undefined,
    true
  )
  try {
    await checkpointApproval(approvalReview.graph.root.id)
    await authorize()
  } catch (error) {
    await router.reject(approvalReview.graph.root.id).catch(() => {})
    throw error
  }
  const summary = approvalReview.review.summary
  const combinedFee =
    swapPlan && summary.schema === 'evm.transaction.v1'
      ? assessCombinedSwapFee(swapPlan, summary.fields, continuation.nativeBalanceRaw, true)
      : null
  const combined =
    combinedFee?.kind === 'combined' && deps.combined
      ? {
          limit: combinedFee.limit,
          binding: continuation.binding,
          feeSelection: continuation.feeSelection
        }
      : null

  // CombinedEvmSwap.start signs the still-pending approval. Broadcasting it first
  // makes getPendingApproval return null and surfaces "Swap review is unavailable".
  if (combined && deps.combined) {
    await deps.combined.start({
      approvalId: approvalReview.graph.root.id,
      approvalFingerprint: approvalReview.review.payloadFingerprint.digestHex,
      binding: combined.binding,
      executionMode: continuation.executionMode,
      feeBudgetWei: (
        combined.limit.approvalFeeWei + inflateGasStationGas(combined.limit.swapFeeWei)
      ).toString(),
      feeSelection: combined.feeSelection,
      existingTransactionId: task.transactionId,
      existingSegmentId: task.segmentId,
      gasStationBuffer: true
    })
    return {
      kind: 'swap',
      // Combined progress is keyed by the approval transaction, not the Gas Station funding leg.
      transactionId: approvalReview.graph.root.id,
      status: 'approving',
      combined: true
    }
  }

  const approved = await approvePrepared(
    deps,
    approvalReview.graph.root.id,
    approvalReview.review.payloadFingerprint.digestHex,
    authorize
  )
  if (approved.status === 'external-signature-required') {
    if (continuation.approvalMode === 'hosted') {
      await saveSwapApprovalContinuation(
        {
          transactionId: approved.transactionId,
          network: task.network,
          walletId: task.keyDomainId,
          accountId: task.accountId,
          chainId: continuation.sourceChainId,
          token: requiredApproval.transaction.to,
          spender: requiredApproval.spender,
          owner: continuation.sourceAddress,
          amountRaw: requiredApproval.amountRaw,
          sourceAssetId: continuation.sourceAssetId,
          destinationAssetId: continuation.destinationAssetId,
          amountIn: continuation.amountIn,
          recipientAddress: continuation.recipientAddress,
          sourceMode: continuation.executionMode,
          destinationMode: continuation.destinationMode,
          customRecipient: continuation.customRecipient,
          quoteHandle: continuation.quoteHandle,
          ...(continuation.quoteRequestKey
            ? { quoteRequestKey: continuation.quoteRequestKey }
            : {}),
          ...(continuation.purpose ? { purpose: continuation.purpose } : {})
        },
        router,
        async () => {
          const active = await deps.readActiveScope()
          return {
            network: active?.network ?? task.network,
            walletId: active?.keyDomainId ?? null,
            accountId: active?.accountId ?? null
          }
        }
      )
    }
    await deps.openHardwareSignTab(approved.transactionId)
    return { kind: 'awaiting-signature', transactionId: approved.transactionId, family: 'evm' }
  }

  await waitForRheaEvmAllowance(
    allowance,
    deps.now,
    Math.min(task.expiresAt, continuation.binding.expiresAt)
  )
  return submitSwap()
}

export class GasStationFundingExpiredError extends Error {
  constructor() {
    super('Gas was sent but has not arrived yet. The transaction was not signed.')
    this.name = 'GasStationFundingExpiredError'
  }
}

async function continueDappTransaction(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps
): Promise<GasStationFundingResult> {
  if (task.continuation.kind !== 'dapp-transaction') {
    throw new Error('Invalid dApp transaction continuation')
  }
  await assertUnlockedContinuationScope(task, deps)
  const balance = await deps.readNativeBalance(task.chainId, task.continuation.sourceAddress)
  // Completion wins over expiry: the approval page refreshes an expired review and reuses the task.
  if (balance !== null && BigInt(balance) >= BigInt(task.continuation.requiredNativeRaw)) {
    return { kind: 'dapp-transaction', status: 'funded' }
  }
  if (task.expiresAt > deps.now()) throw new GasStationFundingPendingError()
  throw new GasStationFundingExpiredError()
}

export async function continueGasStationFunding(
  task: GasStationFundingTask,
  deps: GasStationFundingContinuationDeps,
  checkpointApproval: (approvalId: string) => Promise<void>
): Promise<GasStationFundingResult> {
  // dApp transactions only wait for the funded balance; expiry is decided inside the branch.
  if (task.continuation.kind === 'dapp-transaction') return continueDappTransaction(task, deps)
  await assertContinuationScope(task, deps)
  const { continuation } = task
  if (continuation.kind === 'swap' && continuation.approvalMode === 'combined' && deps.combined) {
    const prior = await deps.combined.getByReservedTransactionId(task.transactionId)
    if (prior) {
      return { kind: 'swap', transactionId: prior.approvalId, status: prior.status, combined: true }
    }
  }
  if (continuation.kind !== 'confidential' && chainFamilyForId(task.chainId) === 'evm') {
    const recovered = await deps.router()?.recoverFundedTransfer(task)
    if (recovered?.status === 'external-signature-required') {
      await deps.openHardwareSignTab(recovered.transactionId)
      return { kind: 'awaiting-signature', transactionId: recovered.transactionId, family: 'evm' }
    }
    if (recovered) {
      if (continuation.kind === 'public-send') return publicSendResult(recovered)
      return {
        kind: 'swap',
        transactionId: recovered.graph.root.id,
        transactionHash: originHash(recovered.graph),
        status: recovered.status
      }
    }
  }
  if (chainFamilyForId(task.chainId) === 'near') {
    await deps.waitForNearAccount(task.recipient)
    // The wallet can lock or switch accounts during the wait.
    await assertContinuationScope(task, deps)
  }
  if (task.continuation.kind === 'public-send') return continuePublicSend(task, deps)
  if (task.continuation.kind === 'near-private-send') return continueNearPrivateSend(task, deps)
  if (task.continuation.kind === 'confidential') return continueConfidential(task, deps)
  return continueSwap(task, deps, checkpointApproval)
}

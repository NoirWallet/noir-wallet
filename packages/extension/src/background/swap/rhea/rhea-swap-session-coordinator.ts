import { assertBuildMatchesQuote, parseBoundedString } from '@/core/transactions/rhea-swap-binding'
import type { RheaSwapProtocolClient } from '@/services/swap/rhea/rhea-swap-catalog-client'
import { RheaSwapCatalog } from '@/services/swap/rhea/rhea-swap-catalog'
import {
  assertRheaSwapQuoteFresh,
  noSwapRoute,
  requestOmniTradeQuote,
  requestRheaSwapQuote,
  selectRheaSwapQuoteRoute,
  toRheaSwapQuoteView
} from '@/services/swap/rhea/rhea-swap-quote'
import {
  toRheaEvmSignaturePlan,
  toRheaEvmTransactionPlan,
  toRheaNearTransactionBatchPlan,
  toRheaSolanaTransactionPlan,
  toRheaSwapReviewView
} from '@/services/swap/rhea/rhea-swap-review'
import {
  estimateRheaEvmReviewGasLimit,
  type RheaEvmReviewSimulation
} from '@/services/swap/rhea/rhea-evm-review-estimate'
import {
  createRheaSwapReportRequest,
  readRheaSwapOrderStatus,
  reportRheaSwapOrder
} from '@/services/swap/rhea/rhea-swap-order-client'
import { bytesToHex } from '@noble/hashes/utils'
import { sha256 } from '@noble/hashes/sha256'
import {
  prepareOmniTradeExecution,
  validateOmniTradeSigning
} from '@/services/swap/omni-trade/execution'
import {
  resolveOmniAccount,
  type OmniWalletContext,
  type OmniReceiptStore
} from '@/services/swap/omni-trade/account'
import {
  resolveMcaSigner,
  resolveMcaWallet,
  isOmniTrade,
  requiresOmniAccount,
  normalizeBuild,
  normalizeQuote,
  type Quote,
  type QuoteRequest,
  type SwapBuild,
  type SwapBuildDataRaw,
  type SwapBuildRequestRaw,
  type SwapOrderSubmitDataRaw,
  type LoadConfidentialViewerChoice,
  type SwapReportRequestRaw,
  type SwapQuoteDataRaw
} from '@/services/clients/crosschain-dex/protocol'
import {
  type OmniAccountResult,
  resolveNewRheaQuoteFundingSource,
  type RheaSwapQuoteView,
  type RheaSwapReviewView,
  type RheaSwapEvmTransactionPlan,
  type RheaSwapEvmSignaturePlan,
  type RheaSwapSolanaTransactionPlan,
  type RheaSwapNearTransactionBatchPlan,
  type RheaSwapSubmissionView,
  type RheaSwapQuoteScope
} from '@/services/swap/rhea/rhea-swap-model'
import type { RheaOrderSettlement } from '@/services/swap/rhea/rhea-order-status'
import { getRheaSwapQuoteDeadline } from '@/core/transactions/rhea-swap-quote-validity'
import { DedupPromise, SerialTaskQueue } from '@/lib/async-utils'
import type { FundingSource } from '@/types/wallet'
import { assertZcashDepositSource } from '@/core/zcash/account-addresses'
import type { OmniAccountAction } from '@/core/swap/rhea-swap-request'

const MAXIMUM_SESSION_RECORDS = 16

export interface RheaSwapQuoteSessionRecord {
  readonly schemaVersion: 1
  readonly quoteHandle: string
  readonly request: QuoteRequest
  readonly privateSwapScope?: RheaSwapQuoteScope
  readonly quoteRaw: SwapQuoteDataRaw
  readonly receivedAt: number
  readonly expiresAt: number | null
  readonly build?: Readonly<{
    executionId: string
    request: SwapBuildRequestRaw
    raw: SwapBuildDataRaw
    walletGasLimit?: string
  }>
  readonly submission?: Readonly<{
    sourceHash: string
    zcashActivityKey?: string
    orderId: string | null
    router: string
    statusChainId: string | null
    reportRequest: SwapReportRequestRaw
    reportStatus: 'pending' | 'reported' | 'failed'
    recordId?: string
    disposeAfterReport?: boolean
  }>
}

interface ZcashActivity {
  walletId: string
  accountId: string
  transactionId: string
  executionId: string
}

function zcashActivityKey(activity: ZcashActivity): string {
  return JSON.stringify([
    activity.walletId,
    activity.accountId,
    activity.transactionId,
    activity.executionId
  ])
}

export interface RheaSwapQuoteSessionStore {
  readonly get: (quoteHandle: string) => Promise<RheaSwapQuoteSessionRecord | null>
  readonly put: (record: RheaSwapQuoteSessionRecord) => Promise<void>
  readonly delete: (quoteHandle: string) => Promise<void>
  readonly listUnreported: () => Promise<readonly string[]>
  readonly clear: () => Promise<void>
}

export class RheaSwapSessionCoordinator {
  private readonly omniReviews = new Map<
    string,
    { build: SwapBuild; fingerprint: string; owner: string; unlockEpoch: string }
  >()
  private readonly now: () => number
  readonly catalog: RheaSwapCatalog
  private readonly loadViewerChoice: LoadConfidentialViewerChoice | undefined
  private readonly createHandle: () => string
  private readonly enableOmniTrade: boolean
  private readonly reportDedup = new Map<string, DedupPromise<RheaSwapSubmissionView>>()
  private readonly sessionQueues = new Map<string, { queue: SerialTaskQueue; active: number }>()
  private clearingSessions = false
  private sessionEpoch = 0

  constructor(
    private readonly client: RheaSwapProtocolClient,
    private readonly sessions: RheaSwapQuoteSessionStore,
    options: {
      readonly now?: () => number
      readonly createHandle?: () => string
      readonly enableOmniTrade?: boolean
      readonly loadViewerChoice?: LoadConfidentialViewerChoice
    } = {}
  ) {
    this.catalog = new RheaSwapCatalog(client)
    this.loadViewerChoice = options.loadViewerChoice
    this.now = options.now ?? Date.now
    this.enableOmniTrade = options.enableOmniTrade ?? false
    this.createHandle = options.createHandle ?? (() => crypto.randomUUID())
  }

  async quote(
    value: unknown,
    signal?: AbortSignal,
    privateSwapScope?: RheaSwapQuoteSessionRecord['privateSwapScope'],
    canSignMca = true
  ): Promise<RheaSwapQuoteView> {
    if (this.clearingSessions) throw new Error('RHEA Swap sessions are being cleared')
    const epoch = this.sessionEpoch
    const { request, quote } = await requestRheaSwapQuote(
      this.client,
      value,
      signal,
      privateSwapScope,
      canSignMca,
      this.enableOmniTrade
    )
    const quoteHandle = `rhea-quote:${this.createHandle()}`
    const record: RheaSwapQuoteSessionRecord = Object.freeze({
      schemaVersion: 1,
      quoteHandle,
      request,
      ...(privateSwapScope ? { privateSwapScope: Object.freeze({ ...privateSwapScope }) } : {}),
      quoteRaw: quote.raw,
      receivedAt: quote.receivedAt,
      expiresAt: quote.expiresAt ?? null
    })
    return this.runSessionOperation(quoteHandle, async () => {
      if (epoch !== this.sessionEpoch) throw new Error('RHEA Swap session was cleared')
      await this.sessions.put(record)
      return toRheaSwapQuoteView(record, quote)
    })
  }

  async selectRoute(quoteHandle: string, routeIndex: number): Promise<RheaSwapQuoteView> {
    const handle = this.parseQuoteHandle(quoteHandle)
    if (!Number.isSafeInteger(routeIndex) || routeIndex < 1 || routeIndex > 12) {
      throw new Error('RHEA Swap route selection is invalid')
    }
    return this.runSessionOperation(handle, async () => {
      if (this.clearingSessions) throw new Error('RHEA Swap sessions are being cleared')
      const epoch = this.sessionEpoch
      const record = await this.requireSession(handle)
      const { quote, quoteRaw, expiresAt } = selectRheaSwapQuoteRoute(record, routeIndex, this.now)
      const selectedRecord: RheaSwapQuoteSessionRecord = Object.freeze({
        schemaVersion: 1,
        quoteHandle: `rhea-quote:${this.createHandle()}`,
        request: record.request,
        privateSwapScope: record.privateSwapScope,
        quoteRaw,
        receivedAt: record.receivedAt,
        expiresAt
      })
      assertRheaSwapQuoteFresh(selectedRecord, quote, this.now)
      if (epoch !== this.sessionEpoch) throw new Error('RHEA Swap session was cleared')
      await this.sessions.put(selectedRecord)
      return toRheaSwapQuoteView(selectedRecord, quote)
    })
  }

  async prepare(quoteHandle: string, signal?: AbortSignal): Promise<RheaSwapReviewView> {
    const handle = this.parseQuoteHandle(quoteHandle)
    return this.runSessionOperation(handle, () => this.prepareOnce(handle, signal))
  }

  private async omniSession(handle: string, wallet: OmniWalletContext) {
    const record = await this.requireSession(handle)
    const { request, privateSwapScope: scope } = record
    const signer = resolveMcaWallet(request)
    const quote = normalizeQuote(request, record.quoteRaw, record.receivedAt)
    if (
      wallet.quoteHandle !== handle ||
      !wallet.unlockEpoch ||
      scope?.purpose !== 'wallet-swap' ||
      !request.enableOmniTrade ||
      record.submission ||
      record.build ||
      !isOmniTrade(quote.route.router) ||
      scope.walletId !== wallet.walletId ||
      scope.accountId !== wallet.accountId ||
      signer?.fromChain !== wallet.fromChain ||
      signer.sender !== wallet.sender
    )
      throw new Error('Omni Trade account changed. Get a new quote.')
    return { record, quote, scope }
  }

  private invalidateOmniReviews(handle: string) {
    for (const [key, pending] of this.omniReviews) {
      if (key === handle || pending.owner === handle) this.omniReviews.delete(key)
    }
  }

  async resolveOmniTrade(
    handle: string,
    action: OmniAccountAction,
    wallet: OmniWalletContext,
    store: OmniReceiptStore
  ): Promise<OmniAccountResult> {
    return this.runSessionOperation(this.parseQuoteHandle(handle), async () => {
      const { record, scope } = await this.omniSession(handle, wallet)
      await wallet.assertActive()
      this.invalidateOmniReviews(handle)
      const state = await resolveOmniAccount(wallet, action, store)
      if (state.kind !== 'ready') return state
      await wallet.assertActive()
      const request: QuoteRequest = {
        ...record.request,
        mca: { mcaAccountId: state.mcaAccountId, signer: resolveMcaSigner(wallet) }
      }
      const quote = await requestOmniTradeQuote(this.client, request, scope)
      const quoteHandle = `rhea-quote:${this.createHandle()}`
      const updated: RheaSwapQuoteSessionRecord = {
        ...record,
        quoteHandle,
        request,
        quoteRaw: quote.raw,
        receivedAt: quote.receivedAt,
        expiresAt: quote.expiresAt ?? null
      }
      const build = await this.client.buildSwap({ quote, scope })
      assertBuildMatchesQuote(build, quote, scope.purpose, () => noSwapRoute('build'))
      if (build.execution.kind !== 'omni-trade-signature' || !build.request)
        throw noSwapRoute('build')
      validateOmniTradeSigning(build.raw, build.request)
      await wallet.assertActive()
      assertRheaSwapQuoteFresh(updated, quote, this.now)
      const fingerprint = bytesToHex(
        sha256(JSON.stringify([quoteHandle, scope, build.executionId, build.request, build.raw]))
      )
      await this.sessions.put(updated)
      if (this.omniReviews.size >= MAXIMUM_SESSION_RECORDS)
        this.omniReviews.delete(this.omniReviews.keys().next().value!)
      this.omniReviews.set(quoteHandle, {
        build,
        fingerprint,
        owner: handle,
        unlockEpoch: wallet.unlockEpoch
      })
      return {
        kind: 'ready',
        quote: toRheaSwapQuoteView(updated, quote),
        payloadFingerprint: fingerprint,
        mcaAccountId: state.mcaAccountId,
        sender: wallet.sender
      }
    })
  }

  async confirmOmniTrade(
    handle: string,
    fingerprint: string,
    wallet: OmniWalletContext
  ): Promise<RheaSwapReviewView> {
    return this.runSessionOperation(this.parseQuoteHandle(handle), async () => {
      const { record, quote, scope } = await this.omniSession(handle, wallet)
      const pending = this.omniReviews.get(handle)
      if (
        !pending ||
        pending.unlockEpoch !== wallet.unlockEpoch ||
        pending.fingerprint !== fingerprint ||
        !pending.build.request
      )
        throw new Error('Omni Trade review expired. Get a new quote.')
      this.omniReviews.delete(handle)
      assertBuildMatchesQuote(pending.build, quote, scope.purpose, () => noSwapRoute('build'))
      const assertActive = async () => {
        await wallet.assertActive()
        assertRheaSwapQuoteFresh(record, quote, this.now)
        if (this.clearingSessions) throw new Error('Omni Trade review cancelled')
      }
      const build = await prepareOmniTradeExecution({
        raw: pending.build.raw,
        request: pending.build.request,
        executionId: pending.build.executionId,
        signMessage: async message => {
          await assertActive()
          return wallet.signMessage(message)
        },
        finalize: async body => {
          await assertActive()
          return this.client.finalizeOmniTrade(body)
        }
      })
      await assertActive()
      assertBuildMatchesQuote(build, quote, scope.purpose, () => noSwapRoute('build'))
      return this.storePreparedReview(record, quote, build)
    })
  }

  async readPrivateSwapRequest(quoteHandle: string): Promise<Readonly<{
    request: QuoteRequest
    scope: NonNullable<RheaSwapQuoteSessionRecord['privateSwapScope']>
  }> | null> {
    const record = await this.requireSession(quoteHandle)
    return record.privateSwapScope
      ? Object.freeze({ request: record.request, scope: record.privateSwapScope })
      : null
  }

  async readQuoteSecurityContext(quoteHandle: string): Promise<
    Readonly<{
      request: QuoteRequest
      scope: RheaSwapQuoteSessionRecord['privateSwapScope'] | null
    }>
  > {
    const record = await this.requireSession(quoteHandle)
    return Object.freeze({ request: record.request, scope: record.privateSwapScope ?? null })
  }

  async readQuoteView(quoteHandle: string): Promise<RheaSwapQuoteView> {
    const record = await this.requireSession(quoteHandle)
    const quote = normalizeQuote(record.request, record.quoteRaw, record.receivedAt)
    assertRheaSwapQuoteFresh(record, quote, this.now)
    return toRheaSwapQuoteView(record, quote)
  }

  private async prepareOnce(
    quoteHandle: string,
    signal?: AbortSignal
  ): Promise<RheaSwapReviewView> {
    const record = await this.requireSession(quoteHandle)
    const quote = normalizeQuote(record.request, record.quoteRaw, record.receivedAt)
    assertRheaSwapQuoteFresh(record, quote, this.now)
    if (requiresOmniAccount(quote.route.router, record.request)) {
      if (!record.build || record.submission) throw new Error('Omni Trade requires account review')
      const build = this.readBuild(record)
      return toRheaSwapReviewView(
        toRheaSwapQuoteView(record, quote, build),
        record.request.confidentiality,
        build
      )
    }
    const build = await this.client.buildSwap({ quote, signal, scope: record.privateSwapScope })
    assertBuildMatchesQuote(build, quote, record.privateSwapScope?.purpose, () =>
      noSwapRoute('build')
    )
    return this.storePreparedReview(record, quote, build)
  }

  private async storePreparedReview(
    record: RheaSwapQuoteSessionRecord,
    quote: Quote,
    build: SwapBuild
  ) {
    if (build.execution.kind === 'omni-trade-signature')
      throw new Error('Omni Trade requires business approval')
    if (!build.request) throw new Error('RHEA Swap build is missing its normalized request')
    const updated = Object.freeze({
      ...record,
      build: Object.freeze({
        executionId: build.executionId,
        request: build.request,
        raw: build.raw
      })
    })
    await this.sessions.put(updated)
    return toRheaSwapReviewView(
      toRheaSwapQuoteView(updated, quote, build),
      updated.request.confidentiality,
      build
    )
  }

  async readPreparedBuild(quoteHandle: string, allowExpired = false): Promise<SwapBuild> {
    return this.readBuild(await this.requireSession(quoteHandle), allowExpired)
  }

  async readZcashTransferDeadline(
    quoteHandle: string,
    transfer: {
      readonly executionId: string
      readonly to: string
      readonly amountZats: string
      readonly fundingSource?: FundingSource
      readonly from?: string
      readonly hardwareAccount?: { walletId: string; accountId: string }
    }
  ): Promise<number> {
    const record = await this.requireSession(quoteHandle)
    const scope = record.privateSwapScope
    if (
      transfer.hardwareAccount &&
      (record.submission ||
        (scope &&
          (scope.walletId !== transfer.hardwareAccount.walletId ||
            scope.accountId !== transfer.hardwareAccount.accountId)))
    ) {
      throw new Error('RHEA Swap quote is already submitted or belongs to another account')
    }
    const purpose = scope?.purpose
    const scopedFundingSource = resolveNewRheaQuoteFundingSource(
      record.request.fromChain,
      purpose,
      scope?.zcashFundingSource
    )
    assertZcashDepositSource(transfer, scopedFundingSource, record.request.sender)
    const build = this.readBuild(record)
    if (
      build.execution.kind !== 'zcash-transfer' ||
      build.fromChain !== 'zcash' ||
      build.executionId !== transfer.executionId ||
      build.execution.depositAddress !== transfer.to ||
      build.execution.amount !== transfer.amountZats
    ) {
      throw new Error('RHEA Swap transfer does not match its prepared quote')
    }
    return getRheaSwapQuoteDeadline(record)
  }

  async readEvmTransactionPlan(quoteHandle: string): Promise<RheaSwapEvmTransactionPlan> {
    const record = await this.requireSession(quoteHandle)
    return toRheaEvmTransactionPlan(
      record.quoteHandle,
      this.readBuild(record),
      record.build?.walletGasLimit
    )
  }

  async estimateEvmTransactionPlan(
    quoteHandle: string,
    executionId: string,
    simulate: RheaEvmReviewSimulation
  ): Promise<RheaSwapEvmTransactionPlan> {
    const handle = this.parseQuoteHandle(quoteHandle)
    return this.runSessionOperation(handle, async () => {
      const record = await this.requireSession(handle)
      const plan = toRheaEvmTransactionPlan(
        record.quoteHandle,
        this.readBuild(record),
        record.build?.walletGasLimit
      )
      if (!record.build || plan.executionId !== executionId) {
        throw new Error('RHEA Swap transaction changed. Get a new quote.')
      }
      const gasLimit = await estimateRheaEvmReviewGasLimit(
        plan,
        record.build.request.sender,
        simulate
      )
      if (gasLimit === undefined) return plan
      const updated = { ...record, build: { ...record.build, walletGasLimit: gasLimit } }
      const updatedPlan = toRheaEvmTransactionPlan(
        updated.quoteHandle,
        this.readBuild(updated),
        updated.build.walletGasLimit
      )
      await this.sessions.put(updated)
      return updatedPlan
    })
  }

  async readEvmSignaturePlan(
    quoteHandle: string,
    allowExpired = false
  ): Promise<RheaSwapEvmSignaturePlan> {
    const record = await this.requireSession(quoteHandle)
    const build = this.readBuild(record, allowExpired)
    return toRheaEvmSignaturePlan(record.quoteHandle, build, record.request, () =>
      normalizeQuote(record.request, record.quoteRaw, record.receivedAt)
    )
  }

  async readSolanaTransactionPlan(quoteHandle: string): Promise<RheaSwapSolanaTransactionPlan> {
    const record = await this.requireSession(quoteHandle)
    return toRheaSolanaTransactionPlan(record.quoteHandle, this.readBuild(record))
  }

  async readNearTransactionBatchPlan(
    quoteHandle: string
  ): Promise<RheaSwapNearTransactionBatchPlan> {
    const record = await this.requireSession(quoteHandle)
    return toRheaNearTransactionBatchPlan(record.quoteHandle, this.readBuild(record))
  }

  async recordTransactionSubmission(
    quoteHandle: string,
    sourceHashValue: string,
    activity?: ZcashActivity
  ): Promise<RheaSwapSubmissionView> {
    const sourceHash = this.parseSourceHash(sourceHashValue)
    const handle = this.parseQuoteHandle(quoteHandle)
    return this.runSessionOperation(handle, () =>
      this.recordTransactionSubmissionOnce(handle, sourceHash, activity)
    )
  }

  private async recordTransactionSubmissionOnce(
    quoteHandle: string,
    sourceHash: string,
    activity?: ZcashActivity
  ): Promise<RheaSwapSubmissionView> {
    const record = await this.requireSession(quoteHandle)
    const build = this.readBuild(record, true)
    if (build.execution.kind === 'evm-signature') {
      throw new Error('RHEA Swap signature execution requires order submission')
    }
    if (
      activity &&
      (build.execution.kind !== 'zcash-transfer' || build.executionId !== activity.executionId)
    ) {
      throw new Error('RHEA Swap submission does not match its Zcash execution')
    }
    return this.saveSubmission(record, build, {
      sourceHash,
      ...(activity ? { zcashActivityKey: zcashActivityKey(activity) } : {}),
      orderId:
        build.order?.orderId ?? build.deposit?.orderId ?? build.deposit?.depositAddress ?? null,
      router: build.order?.router ?? build.router,
      statusChainId: build.order?.chainId ?? null
    })
  }

  async submitSignedOrder(
    quoteHandle: string,
    signatureValue: string,
    signingSchemeValue?: string,
    signal?: AbortSignal
  ): Promise<RheaSwapSubmissionView> {
    const signature = this.parseSignature(signatureValue)
    const signingScheme =
      signingSchemeValue === undefined
        ? undefined
        : parseBoundedString(signingSchemeValue, 'RHEA Swap signing scheme', 64)
    const handle = this.parseQuoteHandle(quoteHandle)
    return this.runSessionOperation(handle, () =>
      this.submitSignedOrderOnce(handle, signature, signingScheme, signal)
    )
  }

  private async submitSignedOrderOnce(
    quoteHandle: string,
    signature: string,
    signingScheme: string | undefined,
    signal: AbortSignal | undefined
  ): Promise<RheaSwapSubmissionView> {
    const record = await this.requireSession(quoteHandle)
    if (record.submission) return this.toSubmissionView(record)
    const build = this.readBuild(record, true)
    if (build.execution.kind !== 'evm-signature' || !build.quoteId) {
      throw new Error('RHEA Swap build does not accept a signature order')
    }
    const plan = await this.readEvmSignaturePlan(quoteHandle, true)
    if (signingScheme !== undefined && signingScheme !== 'eip712') {
      throw new Error('RHEA Swap CoW order signing scheme is invalid')
    }
    const submitted: SwapOrderSubmitDataRaw = await this.client.submitOrderRaw(
      {
        router: 'cow',
        quoteId: build.execution.request.quoteId,
        signature,
        signingScheme: 'eip712'
      },
      { signal, scope: record.privateSwapScope }
    )
    const orderId = this.parseOrderId(submitted.orderId)
    const statusChainId = String(plan.chainId)
    if (
      submitted.router !== 'cow' ||
      (submitted.chainId !== undefined && String(submitted.chainId) !== statusChainId)
    ) {
      throw new Error('RHEA Swap submitted order does not match its quote')
    }
    return this.saveSubmission(record, build, {
      sourceHash: orderId,
      orderId,
      router: 'cow',
      statusChainId
    })
  }

  async reportSubmission(
    quoteHandle: string,
    signal?: AbortSignal
  ): Promise<RheaSwapSubmissionView> {
    const handle = this.parseQuoteHandle(quoteHandle)
    let dedup = this.reportDedup.get(handle)
    if (!dedup) {
      dedup = new DedupPromise<RheaSwapSubmissionView>()
      this.reportDedup.set(handle, dedup)
    }
    try {
      return await dedup.run(() =>
        this.runSessionOperation(handle, () => this.reportSubmissionOnce(handle, signal))
      )
    } finally {
      if (!dedup.isPending) this.reportDedup.delete(handle)
    }
  }

  async readZcashSubmissionHash(
    quoteHandle: string,
    activity: ZcashActivity
  ): Promise<string | undefined> {
    const record = await this.sessions.get(this.parseQuoteHandle(quoteHandle))
    if (
      record?.quoteHandle !== quoteHandle ||
      record.build?.executionId !== activity.executionId ||
      record.submission?.zcashActivityKey !== zcashActivityKey(activity) ||
      !/^[a-f0-9]{64}$/i.test(record.submission.sourceHash)
    )
      return undefined
    if (this.readBuild(record, true).execution.kind !== 'zcash-transfer') return undefined
    return record.submission.sourceHash
  }

  async canRecoverTransactionSubmission(
    quoteHandle: string,
    activity?: ZcashActivity,
    txHash?: string
  ): Promise<boolean> {
    const record = await this.sessions.get(this.parseQuoteHandle(quoteHandle))
    if (!record?.build || record.quoteHandle !== quoteHandle) return false
    if (
      record.submission?.zcashActivityKey &&
      (!activity ||
        record.build.executionId !== activity.executionId ||
        record.submission.sourceHash !== txHash ||
        record.submission.zcashActivityKey !== zcashActivityKey(activity))
    )
      return false
    try {
      this.readBuild(record, true)
      return true
    } catch (error) {
      console.error(error)
      return false
    }
  }

  async retryPendingReports(): Promise<boolean> {
    const handles = await this.sessions.listUnreported()
    const outcomes = await Promise.allSettled(handles.map(handle => this.reportSubmission(handle)))
    for (const outcome of outcomes) {
      if (outcome.status === 'rejected') console.error(outcome.reason)
    }
    return outcomes.some(outcome => outcome.status === 'rejected')
  }

  async retireReportedSubmission(quoteHandle: string): Promise<void> {
    const handle = this.parseQuoteHandle(quoteHandle)
    await this.runSessionOperation(handle, async () => {
      const record = await this.requireSession(handle)
      if (!record.submission) return
      if (record.submission.reportStatus === 'reported') {
        await this.sessions.delete(handle)
        return
      }
      await this.sessions.put(
        Object.freeze({
          ...record,
          submission: Object.freeze({ ...record.submission, disposeAfterReport: true })
        })
      )
    })
  }

  private async reportSubmissionOnce(
    quoteHandle: string,
    signal?: AbortSignal
  ): Promise<RheaSwapSubmissionView> {
    const record = await this.requireSession(quoteHandle)
    if (!record.submission) throw new Error('RHEA Swap has not been submitted')
    if (record.submission.reportStatus === 'reported') return this.toSubmissionView(record)
    try {
      const recordId = await reportRheaSwapOrder(
        this.client,
        record.request.confidentiality,
        record.submission.reportRequest,
        record.privateSwapScope,
        signal
      )
      const updated = Object.freeze({
        ...record,
        submission: Object.freeze({
          ...record.submission,
          reportStatus: 'reported' as const,
          ...(recordId === undefined ? {} : { recordId })
        })
      })
      if (updated.submission.disposeAfterReport) await this.sessions.delete(quoteHandle)
      else await this.sessions.put(updated)
      return this.toSubmissionView(updated)
    } catch (error) {
      await this.sessions
        .put(
          Object.freeze({
            ...record,
            submission: Object.freeze({ ...record.submission, reportStatus: 'failed' as const })
          })
        )
        .catch(console.error)
      throw error
    }
  }

  async getOrderStatus(quoteHandle: string, signal?: AbortSignal): Promise<RheaOrderSettlement> {
    const record = await this.requireSession(quoteHandle)
    const submission = record.submission
    if (!submission) throw new Error('RHEA Swap has not been submitted')
    return readRheaSwapOrderStatus(
      this.client,
      { ...record, readBuild: record.build ? () => this.readBuild(record, true) : undefined },
      submission,
      this.loadViewerChoice,
      signal
    )
  }

  async hasRecordedOrder(quoteHandle: string): Promise<boolean> {
    const record = await this.sessions.get(this.parseQuoteHandle(quoteHandle))
    return Boolean(record?.submission?.orderId)
  }

  discard(quoteHandle: string): Promise<void> {
    const handle = this.parseQuoteHandle(quoteHandle)
    return this.runSessionOperation(handle, () => {
      this.invalidateOmniReviews(handle)
      return this.sessions.delete(handle)
    })
  }

  async clearSessions(): Promise<void> {
    this.clearingSessions = true
    this.sessionEpoch += 1
    try {
      await Promise.all(
        [...this.sessionQueues.values()].map(state => state.queue.run(async () => {}))
      )
      await this.sessions.clear()
      this.omniReviews.clear()
    } finally {
      this.clearingSessions = false
    }
  }

  private async runSessionOperation<T>(handle: string, operation: () => Promise<T>): Promise<T> {
    if (this.clearingSessions) throw new Error('RHEA Swap sessions are being cleared')
    let state = this.sessionQueues.get(handle)
    if (!state) {
      state = { queue: new SerialTaskQueue(), active: 0 }
      this.sessionQueues.set(handle, state)
    }
    state.active += 1
    try {
      return await state.queue.run(operation)
    } finally {
      state.active -= 1
      if (state.active === 0) this.sessionQueues.delete(handle)
    }
  }

  private async requireSession(quoteHandle: string): Promise<RheaSwapQuoteSessionRecord> {
    const parsed = this.parseQuoteHandle(quoteHandle)
    const record = await this.sessions.get(parsed)
    if (!record || record.quoteHandle !== parsed || record.schemaVersion !== 1) {
      throw new Error('RHEA Swap quote session was not found')
    }
    return record
  }

  private readBuild(record: RheaSwapQuoteSessionRecord, allowExpired = false): SwapBuild {
    if (!record.build) throw new Error('RHEA Swap has not been prepared')
    const quote = normalizeQuote(record.request, record.quoteRaw, record.receivedAt)
    if (!allowExpired) assertRheaSwapQuoteFresh(record, quote, this.now)
    const build = normalizeBuild(record.build.raw, record.build.executionId, record.build.request)
    if (build.execution.kind === 'omni-trade-signature')
      throw new Error('Omni Trade requires business approval')
    assertBuildMatchesQuote(build, quote, record.privateSwapScope?.purpose, () =>
      noSwapRoute('build')
    )
    return build
  }

  private async saveSubmission(
    record: RheaSwapQuoteSessionRecord,
    build: SwapBuild,
    reference: {
      readonly sourceHash: string
      readonly zcashActivityKey?: string
      readonly orderId: string | null
      readonly router: string
      readonly statusChainId: string | null
    }
  ): Promise<RheaSwapSubmissionView> {
    if (record.submission) {
      const canRestoreMissingOrderId =
        record.submission.orderId === null && reference.orderId !== null
      if (
        record.submission.sourceHash !== reference.sourceHash ||
        (reference.zcashActivityKey &&
          reference.zcashActivityKey !== record.submission.zcashActivityKey) ||
        (!canRestoreMissingOrderId && record.submission.orderId !== reference.orderId) ||
        record.submission.router !== reference.router ||
        record.submission.statusChainId !== reference.statusChainId
      ) {
        throw new Error('RHEA Swap submission is already bound to different evidence')
      }
      if (canRestoreMissingOrderId) {
        const updated: RheaSwapQuoteSessionRecord = Object.freeze({
          ...record,
          submission: Object.freeze({
            ...record.submission,
            orderId: reference.orderId,
            reportRequest: createRheaSwapReportRequest(build, reference)
          })
        })
        await this.sessions.put(updated)
        return this.toSubmissionView(updated)
      }
      return this.toSubmissionView(record)
    }
    const reportRequest = createRheaSwapReportRequest(build, reference)
    const updated: RheaSwapQuoteSessionRecord = Object.freeze({
      ...record,
      submission: Object.freeze({
        ...reference,
        reportRequest,
        reportStatus: 'pending' as const
      })
    })
    await this.sessions.put(updated)
    return this.toSubmissionView(updated)
  }

  private toSubmissionView(record: RheaSwapQuoteSessionRecord): RheaSwapSubmissionView {
    if (!record.build || !record.submission) throw new Error('RHEA Swap has not been submitted')
    return Object.freeze({
      quoteHandle: record.quoteHandle,
      executionId: record.build.executionId,
      router: record.submission.router,
      sourceHash: record.submission.sourceHash,
      orderId: record.submission.orderId,
      statusChainId: record.submission.statusChainId,
      reportStatus: record.submission.reportStatus
    })
  }

  private parseSourceHash(value: string): string {
    return parseBoundedString(value, 'RHEA Swap source hash', 256)
  }

  private parseOrderId(value: unknown): string {
    return parseBoundedString(value, 'RHEA Swap order ID', 256)
  }

  private parseSignature(value: string): string {
    const signature = parseBoundedString(value, 'RHEA Swap signature', 1_024)
    if (!/^0x[0-9a-fA-F]+$/.test(signature) || signature.length % 2 !== 0) {
      throw new Error('RHEA Swap signature is invalid')
    }
    return signature
  }

  private parseQuoteHandle(value: string): string {
    if (!/^rhea-quote:[0-9A-Za-z:_-]{1,128}$/.test(value)) {
      throw new Error('Invalid RHEA Swap quote handle')
    }
    return value
  }
}

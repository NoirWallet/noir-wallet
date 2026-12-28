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
  isOneClickConfidentialRoute,
  chooseConfidentialOneClickViewer,
  normalizeBuild,
  normalizeQuote,
  readRheaSwapReportRecordId,
  type Quote,
  type QuoteRequest,
  type SwapBuild,
  type EvmApproval,
  type EvmTx,
  type SwapBuildDataRaw,
  type SwapBuildRequestRaw,
  type SwapOrderStatusDataRaw,
  type SwapOrderSubmitDataRaw,
  type SwapReportRequestRaw,
  type SwapQuoteDataRaw
} from '@/core/services/rhea-swap/rhea-swap-protocol'
import {
  RHEA_SWAP_CHAIN_CATALOG,
  type OmniAccountAction,
  type OmniAccountResult,
  isEvmNativeQuoteAddress,
  isRheaQuoteFundingScopeValid,
  parseRheaSwapQuoteRequest,
  publicConfidentialRefundViewer,
  readRheaSwapRouterName,
  rheaSwapCatalogTokenKey,
  resolveNewRheaQuoteFundingSource,
  toRheaSwapExecutionView,
  toRheaSwapToken,
  toRheaSwapProtocolRequest,
  type RheaSwapQuoteView,
  type RheaSwapReviewView,
  type RheaSwapEvmTransactionPlan,
  type RheaSwapEvmSignaturePlan,
  type RheaSwapSolanaTransactionPlan,
  type RheaSwapNearTransactionBatchPlan,
  type RheaSwapSubmissionView,
  type RheaSwapToken,
  type RheaSwapCatalogResult,
  type RheaSwapQuoteScope,
  type PrivateQuotePurpose
} from '@/core/services/rhea-swap/rhea-swap-model'
import { loadConfidentialViewerChoice } from './confidential-viewer-choice'
import { isDeprecatedIntentsToken } from '@/core/services/intents-evm-assets'
import { RheaSwapHttpError } from '@/core/services/rhea-swap/rhea-swap-error'
import { isRheaIntentsRoute } from '@/core/transactions/domain/protocol'
import {
  readReportedRheaOrderSettlement,
  readRheaOrderSettlement,
  type RheaOrderSettlement
} from '@/core/services/rhea-swap/rhea-order-status'
import {
  getRheaSwapQuoteDeadline,
  isRheaSwapQuoteFresh
} from '@/core/services/rhea-swap/rhea-swap-quote-validity'
import { DedupPromise, SerialTaskQueue } from '@/lib/async-utils'
import { EvmRpcError } from '@/infrastructure/chains/evm/evm-rpc-client'
import type { FundingSource } from '@/types/wallet'
import { isZcashPaymentAddress } from '@/core/zcash/address'
import { assertZcashDepositSource } from '@/core/zcash/account-addresses'

const MAXIMUM_SESSION_RECORDS = 16
const BNB_SWAP_REVIEW_GAS_LIMIT = '1000000'
const RECOVERABLE_SWAP_GAS_ERRORS = new Set([
  'unauthorized',
  'network-unavailable',
  'rate-limited',
  'timeout',
  'cancelled',
  'invalid-response'
])

function isWalletSwap(purpose?: PrivateQuotePurpose): boolean {
  return purpose === 'wallet-swap' || purpose === 'private-swap'
}

function noSwapRoute(stage: 'quote' | 'build'): RheaSwapHttpError {
  return new RheaSwapHttpError('ROUTE_NOT_FOUND', stage, 'No route found')
}

function mergeCatalogTokens(tokens: readonly RheaSwapToken[]): readonly RheaSwapToken[] {
  const unique = new Map<string, RheaSwapToken>()
  for (const token of tokens) {
    if (isDeprecatedIntentsToken(token)) continue
    const key = rheaSwapCatalogTokenKey(token)
    const previous = unique.get(key)
    unique.set(
      key,
      previous
        ? Object.freeze({
            ...previous,
            sources: Object.freeze([...new Set([...previous.sources, ...token.sources])])
          })
        : token
    )
  }
  return Object.freeze([...unique.values()])
}

function sameQuoteAssetAddress(
  left: string,
  right: string,
  chain: string,
  isNative: boolean
): boolean {
  if (left === right) return true
  if (!/^[1-9]\d*$/.test(chain)) return false
  const evmAddress = /^0x[0-9a-fA-F]{40}$/
  if (
    evmAddress.test(left) &&
    evmAddress.test(right) &&
    left.toLowerCase() === right.toLowerCase()
  ) {
    return true
  }
  if (!isNative) return false
  return isEvmNativeQuoteAddress(chain, left) && isEvmNativeQuoteAddress(chain, right)
}

function toEvmCallView(tx: EvmTx): RheaSwapEvmTransactionPlan['transaction'] {
  return Object.freeze({
    chainId: tx.chainId,
    to: tx.to,
    data: tx.data,
    value: tx.value,
    from: tx.from ?? null
  })
}

function readExactEvmApproval(input: {
  readonly approval?: EvmApproval
  readonly chainId: number
  readonly sender: string
  readonly tokenIn: string
  readonly amountIn: string
}): RheaSwapEvmTransactionPlan['approval'] {
  if (!input.approval) return null
  const data = input.approval.tx.data.toLowerCase()
  const tokenContract = input.tokenIn.toLowerCase()
  if (
    !/^0x[0-9a-fA-F]{40}$/.test(input.sender) ||
    !/^0x[0-9a-f]{40}$/.test(tokenContract) ||
    !/^0x095ea7b3[0-9a-f]{128}$/.test(data) ||
    input.approval.tx.value !== '0'
  ) {
    throw new Error('RHEA Swap EVM approval is invalid')
  }
  const spender = `0x${data.slice(34, 74)}`
  const amountRaw = BigInt(`0x${data.slice(74, 138)}`).toString()
  if (
    input.approval.tx.to.toLowerCase() !== tokenContract ||
    spender !== input.approval.spender.toLowerCase() ||
    amountRaw !== input.amountIn ||
    input.approval.tx.chainId !== input.chainId ||
    (input.approval.tx.from && input.approval.tx.from.toLowerCase() !== input.sender.toLowerCase())
  ) {
    throw new Error('RHEA Swap EVM approval does not match the quoted source asset')
  }
  return Object.freeze({
    transaction: toEvmCallView(input.approval.tx),
    spender,
    amountRaw
  })
}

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
    orderId: string | null
    router: string
    statusChainId: string | null
    reportRequest: SwapReportRequestRaw
    reportStatus: 'pending' | 'reported' | 'failed'
    recordId?: string
    disposeAfterReport?: boolean
  }>
}

export interface RheaSwapQuoteSessionStore {
  readonly get: (quoteHandle: string) => Promise<RheaSwapQuoteSessionRecord | null>
  readonly put: (record: RheaSwapQuoteSessionRecord) => Promise<void>
  readonly delete: (quoteHandle: string) => Promise<void>
  readonly listUnreported: () => Promise<readonly string[]>
  readonly clear: () => Promise<void>
}

export type RheaSwapProtocolClient = Pick<
  import('./rhea-swap-catalog-client').RheaSwapCatalogClient,
  | 'getFromTokens'
  | 'getCrossChainToTokens'
  | 'quote'
  | 'buildSwap'
  | 'finalizeOmniTrade'
  | 'submitOrderRaw'
  | 'reportRaw'
  | 'getOrderStatusRaw'
> &
  Partial<
    Pick<
      import('./rhea-swap-catalog-client').RheaSwapCatalogClient,
      'getPublicConfidentialTransferStatus'
    >
  >

export class RheaSwapService {
  private readonly omniReviews = new Map<
    string,
    { build: SwapBuild; fingerprint: string; owner: string; unlockEpoch: string }
  >()
  private readonly now: () => number
  private readonly createHandle: () => string
  private readonly enableOmniTrade: boolean
  private readonly catalogs = new Map<string, RheaSwapCatalogResult>()
  private readonly catalogRequests = new Map<string, Promise<RheaSwapCatalogResult>>()
  private portfolioTokens: readonly RheaSwapToken[] = Object.freeze([])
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
    } = {}
  ) {
    this.now = options.now ?? Date.now
    this.createHandle = options.createHandle ?? (() => crypto.randomUUID())
    this.enableOmniTrade = options.enableOmniTrade ?? false
  }

  async listTokens(input: {
    readonly direction: 'from' | 'cross-chain-to'
    readonly tokenListChainIds: readonly number[]
    readonly signal?: AbortSignal
    readonly refresh?: boolean
  }): Promise<RheaSwapCatalogResult> {
    const chainIds = this.parseTokenListChainIds(input.tokenListChainIds)
    const tokens: RheaSwapToken[] = []
    const failedChainIds: number[] = []
    let cursor = 0
    const worker = async () => {
      while (cursor < chainIds.length) {
        const chainId = chainIds[cursor++]
        try {
          const result = await this.readChainCatalog(input.direction, chainId, input)
          for (const token of result.tokens) tokens.push(token)
          if (result.failedChainIds.length > 0) failedChainIds.push(chainId)
        } catch (error) {
          console.error(error)
          failedChainIds.push(chainId)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(4, chainIds.length) }, worker))
    return Object.freeze({
      tokens: mergeCatalogTokens(tokens),
      failedChainIds: Object.freeze(failedChainIds.sort((left, right) => left - right))
    })
  }

  async quote(
    value: unknown,
    signal?: AbortSignal,
    privateSwapScope?: RheaSwapQuoteSessionRecord['privateSwapScope'],
    canSignMca = true
  ): Promise<RheaSwapQuoteView> {
    if (this.clearingSessions) throw new Error('RHEA Swap sessions are being cleared')
    const epoch = this.sessionEpoch
    const parsed = parseRheaSwapQuoteRequest(value)
    const purpose = privateSwapScope?.purpose
    if (
      parsed.swapType !== undefined &&
      purpose !== 'public-private-send' &&
      !(purpose === 'public-cross-chain-send' && parsed.swapType === 'EXACT_OUTPUT')
    ) {
      throw new Error('Swap type is unavailable for this route.')
    }
    const base = toRheaSwapProtocolRequest(parsed, purpose)
    const request: QuoteRequest =
      purpose === 'wallet-swap' && !base.confidentiality
        ? {
            ...base,
            enableOmniTrade:
              this.enableOmniTrade &&
              (base.fromChain === 'near' || (canSignMca && Boolean(resolveMcaWallet(base))))
          }
        : base
    if (
      !isRheaQuoteFundingScopeValid(
        request.fromChain,
        privateSwapScope?.purpose,
        privateSwapScope?.zcashFundingSource
      )
    ) {
      throw new Error('Swap funding source does not match the quoted Zcash account.')
    }
    if (
      isWalletSwap(privateSwapScope?.purpose) &&
      request.toChain === 'zcash' &&
      !isZcashPaymentAddress(request.recipient, 'mainnet')
    ) {
      throw noSwapRoute('quote')
    }
    const quote = await this.client.quote(request, { signal, scope: privateSwapScope })
    this.assertQuoteMatchesRequest(quote, request)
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
      return this.toQuoteView(record, quote)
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
      if (
        record.privateSwapScope?.purpose !== 'wallet-swap' &&
        record.privateSwapScope?.purpose !== 'private-swap'
      ) {
        throw new Error('RHEA Swap route selection is unavailable')
      }
      const original = normalizeQuote(record.request, record.quoteRaw, record.receivedAt)
      this.assertQuoteFresh(record, original)
      const alternatives = this.selectableAlternatives(original)
      const selected = alternatives[routeIndex - 1]
      if (!selected) throw new Error('RHEA Swap route is unavailable')
      const quoteRaw: SwapQuoteDataRaw = {
        ...record.quoteRaw,
        bestQuote: selected.raw,
        allQuotes: [
          record.quoteRaw.bestQuote,
          ...alternatives.filter(route => route !== selected).map(route => route.raw)
        ]
      }
      const quote = normalizeQuote(record.request, quoteRaw, record.receivedAt)
      this.assertQuoteMatchesRequest(quote, record.request)
      const expiresAt = Math.min(
        record.expiresAt ?? Number.MAX_SAFE_INTEGER,
        quote.expiresAt ?? Number.MAX_SAFE_INTEGER
      )
      const selectedRecord: RheaSwapQuoteSessionRecord = Object.freeze({
        schemaVersion: 1,
        quoteHandle: `rhea-quote:${this.createHandle()}`,
        request: record.request,
        privateSwapScope: record.privateSwapScope,
        quoteRaw,
        receivedAt: record.receivedAt,
        expiresAt: expiresAt === Number.MAX_SAFE_INTEGER ? null : expiresAt
      })
      this.assertQuoteFresh(selectedRecord, quote)
      if (epoch !== this.sessionEpoch) throw new Error('RHEA Swap session was cleared')
      await this.sessions.put(selectedRecord)
      return this.toQuoteView(selectedRecord, quote)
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
      const refreshed = await this.client.quote(request, { scope })
      this.assertQuoteMatchesRequest(refreshed, request)
      const selected = [refreshed.route, ...refreshed.alternatives].find(route =>
        isOmniTrade(route.router)
      )
      if (!selected) throw noSwapRoute('quote')
      const quote = normalizeQuote(
        request,
        { ...refreshed.raw, bestQuote: selected.raw, allQuotes: [] },
        refreshed.receivedAt
      )
      this.assertQuoteMatchesRequest(quote, request)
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
      this.assertBuildMatchesQuote(build, quote, scope.purpose)
      if (build.execution.kind !== 'omni-trade-signature' || !build.request)
        throw noSwapRoute('build')
      validateOmniTradeSigning(build.raw, build.request)
      await wallet.assertActive()
      this.assertQuoteFresh(updated, quote)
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
        quote: this.toQuoteView(updated, quote),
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
      this.assertBuildMatchesQuote(pending.build, quote, scope.purpose)
      const assertActive = async () => {
        await wallet.assertActive()
        this.assertQuoteFresh(record, quote)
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
      this.assertBuildMatchesQuote(build, quote, scope.purpose)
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
    this.assertQuoteFresh(record, quote)
    return this.toQuoteView(record, quote)
  }

  private async prepareOnce(
    quoteHandle: string,
    signal?: AbortSignal
  ): Promise<RheaSwapReviewView> {
    const record = await this.requireSession(quoteHandle)
    const quote = normalizeQuote(record.request, record.quoteRaw, record.receivedAt)
    this.assertQuoteFresh(record, quote)
    if (requiresOmniAccount(quote.route.router, record.request)) {
      if (!record.build || record.submission) throw new Error('Omni Trade requires account review')
      return this.reviewView(record, quote, this.readBuild(record))
    }
    const build = await this.client.buildSwap({ quote, signal, scope: record.privateSwapScope })
    this.assertBuildMatchesQuote(build, quote, record.privateSwapScope?.purpose)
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
    return this.reviewView(updated, quote, build)
  }

  private reviewView(
    updated: RheaSwapQuoteSessionRecord,
    quote: Quote,
    build: SwapBuild
  ): RheaSwapReviewView {
    const rawTimeEstimate = build.deposit?.timeEstimate
    const timeEstimateSeconds =
      typeof rawTimeEstimate === 'string' ? Number(rawTimeEstimate) : rawTimeEstimate
    return Object.freeze({
      ...this.toQuoteView(updated, quote),
      estimatedOut: build.estimatedOut,
      minAmountOut: build.minAmountOut,
      router: build.router,
      executionId: build.executionId,
      ...(updated.request.confidentiality === 'basic' &&
      typeof timeEstimateSeconds === 'number' &&
      Number.isFinite(timeEstimateSeconds) &&
      timeEstimateSeconds > 0
        ? { timeEstimateSeconds }
        : {}),
      isCrossChain: build.isCrossChain,
      fromChain: build.fromChain,
      toChain: build.toChain,
      tokenIn: build.tokenIn,
      tokenOut: build.tokenOut,
      amountIn: build.amountIn,
      execution: toRheaSwapExecutionView(build)
    })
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
    }
  ): Promise<number> {
    const record = await this.requireSession(quoteHandle)
    const scope = record.privateSwapScope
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
    return this.toEvmTransactionPlan(await this.requireSession(quoteHandle))
  }

  async estimateEvmTransactionPlan(
    quoteHandle: string,
    executionId: string,
    estimate: (
      plan: RheaSwapEvmTransactionPlan,
      sender: string
    ) => Promise<string | null | undefined>
  ): Promise<RheaSwapEvmTransactionPlan> {
    const handle = this.parseQuoteHandle(quoteHandle)
    return this.runSessionOperation(handle, async () => {
      const record = await this.requireSession(handle)
      const plan = this.toEvmTransactionPlan(record)
      if (!record.build || plan.executionId !== executionId) {
        throw new Error('RHEA Swap transaction changed. Get a new quote.')
      }
      if (!plan.approval || plan.transaction.value !== '0' || plan.walletGasLimit !== undefined) {
        return plan
      }
      let estimateResult: Awaited<ReturnType<typeof estimate>>
      try {
        estimateResult = await estimate(plan, record.build.request.sender)
      } catch (error) {
        if (
          !(error instanceof EvmRpcError) ||
          (!RECOVERABLE_SWAP_GAS_ERRORS.has(error.code) &&
            !(error.rpcMethod === 'eth_simulateV1' && error.rpcCode === -32601))
        ) {
          throw error
        }
        console.error(error)
        estimateResult = null
      }
      if (estimateResult === undefined) return plan
      const fallback = plan.transaction.chainId === 56 ? BNB_SWAP_REVIEW_GAS_LIMIT : null
      const gasLimit = estimateResult ?? fallback
      if (gasLimit === null) return plan
      const updated = { ...record, build: { ...record.build, walletGasLimit: gasLimit } }
      const updatedPlan = this.toEvmTransactionPlan(updated)
      await this.sessions.put(updated)
      return updatedPlan
    })
  }

  private toEvmTransactionPlan(record: RheaSwapQuoteSessionRecord): RheaSwapEvmTransactionPlan {
    const build = this.readBuild(record)
    if (build.execution.kind !== 'evm-transaction') {
      throw new Error('RHEA Swap build is not an EVM transaction')
    }
    if (!build.request) throw new Error('RHEA Swap build is missing its normalized request')
    const expectedSender = build.request.sender.toLowerCase()
    if (
      (build.execution.tx.from && build.execution.tx.from.toLowerCase() !== expectedSender) ||
      String(build.execution.tx.chainId) !== String(build.fromChain)
    ) {
      throw new Error('RHEA Swap EVM transaction does not match its source account')
    }
    const approvalView = readExactEvmApproval({
      approval: build.execution.approval,
      chainId: build.execution.tx.chainId,
      sender: build.request.sender,
      tokenIn: build.request.tokenIn,
      amountIn: build.amountIn
    })
    return Object.freeze({
      quoteHandle: record.quoteHandle,
      executionId: build.executionId,
      transaction: toEvmCallView(build.execution.tx),
      approval: approvalView,
      ...(record.build?.walletGasLimit === undefined
        ? {}
        : { walletGasLimit: record.build.walletGasLimit })
    })
  }

  async readEvmSignaturePlan(
    quoteHandle: string,
    allowExpired = false
  ): Promise<RheaSwapEvmSignaturePlan> {
    const record = await this.requireSession(quoteHandle)
    const build = this.readBuild(record, allowExpired)
    if (build.execution.kind !== 'evm-signature') {
      throw new Error('RHEA Swap build is not an EVM signature order')
    }
    if (!build.request) throw new Error('RHEA Swap build is missing its normalized request')
    const request = build.execution.request
    const sender = record.request.sender
    const domainChainId = request.typedData.domain.chainId
    const { receiver } = request.typedData.message
    const recipient = record.request.recipient ?? sender
    const orderReceiver =
      receiver === '0x0000000000000000000000000000000000000000' ? sender : receiver
    const quote = normalizeQuote(record.request, record.quoteRaw, record.receivedAt)
    if (
      !/^0x[0-9a-fA-F]{40}$/.test(sender) ||
      request.chainId !== Number(build.fromChain) ||
      request.router !== 'cow' ||
      build.router !== 'cow' ||
      quote.route.router !== 'cow' ||
      (request.signingScheme !== undefined && request.signingScheme !== 'eip712') ||
      (receiver !== undefined &&
        (typeof orderReceiver !== 'string' ||
          orderReceiver.toLowerCase() !== recipient.toLowerCase())) ||
      ((domainChainId !== undefined || build.request.enableDestinationSwap === false) &&
        String(domainChainId) !== String(request.chainId)) ||
      ((quote.id !== undefined || build.request.enableDestinationSwap === false) &&
        request.quoteId !== quote.id) ||
      (build.request.quoteId !== undefined && request.quoteId !== build.request.quoteId)
    ) {
      throw new Error('RHEA Swap signature order does not match its quote')
    }
    const typedDataJson = JSON.stringify(request.typedData)
    if (typedDataJson.length === 0 || typedDataJson.length > 256 * 1024) {
      throw new Error('RHEA Swap typed data is invalid')
    }
    return Object.freeze({
      quoteHandle: record.quoteHandle,
      executionId: build.executionId,
      chainId: request.chainId,
      sender,
      signingScheme: request.signingScheme ?? null,
      typedDataJson,
      approval: readExactEvmApproval({
        approval: build.execution.approval,
        chainId: request.chainId,
        sender,
        tokenIn: build.request.tokenIn,
        amountIn: build.amountIn
      })
    })
  }

  async readSolanaTransactionPlan(quoteHandle: string): Promise<RheaSwapSolanaTransactionPlan> {
    const record = await this.requireSession(quoteHandle)
    const build = this.readBuild(record)
    if (build.execution.kind !== 'solana-transaction') {
      throw new Error('RHEA Swap build is not a Solana transaction')
    }
    if (
      build.execution.metadata?.version?.toLowerCase() === 'v1' ||
      (build.execution.format.toLowerCase() === 'base64' &&
        /^g[QRST]/.test(build.execution.transaction))
    ) {
      throw new Error('RHEA Swap Solana v1 transactions are not supported')
    }
    const metadata = build.execution.metadata
    const lookupTables = metadata?.addressLookupTableAddresses ?? []
    if (
      lookupTables.length > 32 ||
      (metadata?.txValidUntil !== undefined &&
        (!Number.isSafeInteger(metadata.txValidUntil) || metadata.txValidUntil < 0)) ||
      (metadata?.transactionSize !== undefined &&
        (!Number.isSafeInteger(metadata.transactionSize) ||
          metadata.transactionSize <= 0 ||
          metadata.transactionSize > 1_232))
    ) {
      throw new Error('RHEA Swap Solana metadata is invalid')
    }
    return Object.freeze({
      quoteHandle: record.quoteHandle,
      executionId: build.executionId,
      chain: build.execution.chain,
      transaction: this.parseBoundedString(
        build.execution.transaction,
        'RHEA Swap Solana transaction',
        2_464
      ),
      format: this.parseBoundedString(build.execution.format, 'RHEA Swap Solana format', 32),
      metadata: Object.freeze({
        addressLookupTableAddresses: Object.freeze(
          lookupTables.map((address, index) =>
            this.parseBoundedString(address, `RHEA Swap Solana lookup table ${index}`, 64)
          )
        ),
        recentBlockhash:
          metadata?.recentBlockhash === undefined
            ? null
            : this.parseBoundedString(
                metadata.recentBlockhash,
                'RHEA Swap Solana recent blockhash',
                64
              ),
        txValidUntil: metadata?.txValidUntil ?? null,
        transactionSize: metadata?.transactionSize ?? null
      })
    })
  }

  async readNearTransactionBatchPlan(
    quoteHandle: string
  ): Promise<RheaSwapNearTransactionBatchPlan> {
    const record = await this.requireSession(quoteHandle)
    const build = this.readBuild(record)
    if (build.execution.kind !== 'near-transaction-batch') {
      throw new Error('RHEA Swap build is not a NEAR transaction batch')
    }
    if (!build.request) throw new Error('RHEA Swap build is missing its normalized request')
    if (build.execution.transactions.length === 0 || build.execution.transactions.length > 16) {
      throw new Error('RHEA Swap NEAR transaction batch size is invalid')
    }
    const transactions = build.execution.transactions.map((transaction, index) => {
      if (transaction.actions.length === 0 || transaction.actions.length > 100) {
        throw new Error(`RHEA Swap NEAR transaction ${index} actions are invalid`)
      }
      const actionsJson = JSON.stringify(transaction.actions)
      if (actionsJson.length === 0 || actionsJson.length > 256 * 1024) {
        throw new Error(`RHEA Swap NEAR transaction ${index} is too large`)
      }
      const actions: unknown = JSON.parse(actionsJson)
      if (!Array.isArray(actions)) {
        throw new Error(`RHEA Swap NEAR transaction ${index} actions are invalid`)
      }
      return Object.freeze({
        signerId:
          transaction.signerId === undefined
            ? null
            : this.parseBoundedString(transaction.signerId, `RHEA Swap NEAR signer ${index}`, 64),
        receiverId: this.parseBoundedString(
          transaction.receiverId,
          `RHEA Swap NEAR receiver ${index}`,
          64
        ),
        actions: Object.freeze(actions)
      })
    })
    return Object.freeze({
      quoteHandle: record.quoteHandle,
      executionId: build.executionId,
      chain: build.execution.chain,
      tokenIn: build.request.tokenIn,
      amountIn: build.amountIn,
      transactions: Object.freeze(transactions)
    })
  }

  async recordTransactionSubmission(
    quoteHandle: string,
    sourceHashValue: string
  ): Promise<RheaSwapSubmissionView> {
    const sourceHash = this.parseSourceHash(sourceHashValue)
    const handle = this.parseQuoteHandle(quoteHandle)
    return this.runSessionOperation(handle, () =>
      this.recordTransactionSubmissionOnce(handle, sourceHash)
    )
  }

  private async recordTransactionSubmissionOnce(
    quoteHandle: string,
    sourceHash: string
  ): Promise<RheaSwapSubmissionView> {
    const record = await this.requireSession(quoteHandle)
    const build = this.readBuild(record, true)
    if (build.execution.kind === 'evm-signature') {
      throw new Error('RHEA Swap signature execution requires order submission')
    }
    return this.saveSubmission(record, build, {
      sourceHash,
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
        : this.parseBoundedString(signingSchemeValue, 'RHEA Swap signing scheme', 64)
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

  async canRecoverTransactionSubmission(quoteHandle: string): Promise<boolean> {
    const record = await this.sessions.get(this.parseQuoteHandle(quoteHandle))
    if (!record?.build) return false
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
      const result =
        record.request.confidentiality === 'basic'
          ? undefined
          : await this.client.reportRaw(record.submission.reportRequest, {
              signal,
              scope: record.privateSwapScope
            })
      const recordId = readRheaSwapReportRecordId(result?.id)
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
    return this.isOneClickOrder(record)
      ? readRheaOrderSettlement(
          (await this.readPublicConfidentialObservation(record, submission.orderId, signal)) ?? {},
          { ...submission, originChain: record.request.fromChain }
        )
      : this.readOrderObservation({ ...submission, originChain: record.request.fromChain }, signal)
  }

  private isOneClickOrder(record: RheaSwapQuoteSessionRecord): boolean {
    return isOneClickConfidentialRoute(
      record.request.confidentiality,
      record.request.extensions?.referral,
      record.quoteRaw?.bestQuote.bridge
    )
  }

  private async readPublicConfidentialObservation(
    record: RheaSwapQuoteSessionRecord,
    orderId: string | null,
    signal?: AbortSignal
  ): Promise<SwapOrderStatusDataRaw | null> {
    const scope = record.privateSwapScope
    if (!scope || !record.build || !this.client.getPublicConfidentialTransferStatus) return null
    const order = this.readBuild(record, true).deposit
    if (!order || order.depositAddress !== orderId) return null
    const fallback =
      order.viewer ??
      publicConfidentialRefundViewer(
        record.request.fromChain,
        record.request.sender,
        record.privateSwapScope?.purpose
      )
    if (!fallback) return null
    const choice = await loadConfidentialViewerChoice({
      walletId: scope.walletId,
      accountId: scope.accountId,
      nearAccountId: fallback.chainFamily === 'near' ? fallback.walletAddress : null
    }).catch(() => null)
    const viewer = chooseConfidentialOneClickViewer(fallback, choice)
    if (!viewer) return { status: 'FAILED', code: 'unsupported_wallet_type' }
    const { depositAddress, depositMemo } = order
    return this.client.getPublicConfidentialTransferStatus(
      { depositAddress, ...(depositMemo === undefined ? {} : { depositMemo }), viewer },
      { walletId: scope.walletId, accountId: scope.accountId },
      signal
    )
  }

  private async readOrderObservation(
    submission: NonNullable<RheaSwapQuoteSessionRecord['submission']> & {
      originChain: RheaSwapQuoteSessionRecord['request']['fromChain']
    },
    signal?: AbortSignal
  ): Promise<RheaOrderSettlement> {
    const { orderId, recordId, router, statusChainId } = submission
    const intents = isRheaIntentsRoute(router)
    const orderQuery =
      orderId === null
        ? undefined
        : { orderId, router, ...(statusChainId === null ? {} : { chainId: statusChainId }) }
    let incompleteOrder: RheaOrderSettlement | undefined
    if (orderQuery && (intents || recordId === undefined)) {
      try {
        const observation = readReportedRheaOrderSettlement(
          await this.client.getOrderStatusRaw(orderQuery, { signal }),
          submission
        )
        if (observation) {
          const { status, destinationHash } = observation
          if (
            !intents ||
            recordId === undefined ||
            status === 'failed' ||
            status === 'refunded' ||
            status === 'expired' ||
            (status === 'completed' && destinationHash)
          ) {
            return observation
          }
          incompleteOrder = observation
        }
      } catch (error) {
        if (signal?.aborted || recordId === undefined) throw error
        console.error(error)
      }
    }
    if (recordId !== undefined) {
      try {
        const observation = readReportedRheaOrderSettlement(
          await this.client.getOrderStatusRaw({ recordId }, { signal }),
          submission
        )
        if (
          observation &&
          (!incompleteOrder ||
            observation.status === 'refunded' ||
            (observation.status === 'completed' && observation.destinationHash))
        ) {
          return observation
        }
      } catch (error) {
        if (signal?.aborted || !incompleteOrder) throw error
        console.error(error)
      }
    }
    if (incompleteOrder) return incompleteOrder
    if (orderQuery === undefined && recordId === undefined) {
      throw new Error('RHEA Swap has no order status key')
    }
    return { status: 'pending', destinationHash: null }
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

  getCachedSourceTokens(): readonly RheaSwapToken[] {
    return this.portfolioTokens
  }

  private readChainCatalog(
    direction: 'from' | 'cross-chain-to',
    chainId: number,
    options: { readonly signal?: AbortSignal; readonly refresh?: boolean }
  ): Promise<RheaSwapCatalogResult> {
    const { signal, refresh } = options
    signal?.throwIfAborted()
    const key = `${direction}:${chainId}`
    const cached = this.catalogs.get(key)
    if (!refresh && cached) return Promise.resolve(cached)

    const load = async () => {
      const rows = await (direction === 'from'
        ? this.client.getFromTokens({ chainId }, { signal })
        : this.client.getCrossChainToTokens({ chainId }, { signal }))
      const tokens: RheaSwapToken[] = []
      let malformed = false
      for (const item of rows) {
        try {
          tokens.push(toRheaSwapToken(item))
        } catch {
          malformed = true
        }
      }
      return Object.freeze({
        tokens: Object.freeze(tokens),
        failedChainIds: Object.freeze(malformed ? [chainId] : [])
      })
    }

    if (signal) return load()
    const pending = this.catalogRequests.get(key)
    if (pending) return pending
    const request = load()
      .then(result => {
        if (
          result.failedChainIds.length === 0 &&
          result.tokens.length > 0 &&
          result.tokens.every(token => token.sources.length > 0 && !token.isDisplaySeed)
        ) {
          this.catalogs.set(key, result)
          if (direction === 'from') {
            this.portfolioTokens = Object.freeze([
              ...this.portfolioTokens.filter(token => token.tokenListChainId !== chainId),
              ...mergeCatalogTokens(result.tokens).map(token =>
                token.isNative
                  ? token
                  : Object.freeze({
                      ...token,
                      contractAddress: token.contractAddress ?? token.rheaAddress
                    })
              )
            ])
          }
        }
        return result
      })
      .finally(() => this.catalogRequests.delete(key))
    this.catalogRequests.set(key, request)
    return request
  }

  private parseTokenListChainIds(value: readonly number[]): readonly number[] {
    if (
      !Array.isArray(value) ||
      value.length === 0 ||
      value.length > RHEA_SWAP_CHAIN_CATALOG.length
    ) {
      throw new Error('Invalid RHEA Swap chain list')
    }
    const supported = new Set(RHEA_SWAP_CHAIN_CATALOG.map(chain => chain.tokenListChainId))
    if (
      value.some(chainId => !Number.isSafeInteger(chainId) || !supported.has(chainId)) ||
      new Set(value).size !== value.length
    ) {
      throw new Error('Invalid RHEA Swap chain list')
    }
    return Object.freeze([...value])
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
    if (!allowExpired) this.assertQuoteFresh(record, quote)
    const build = normalizeBuild(record.build.raw, record.build.executionId, record.build.request)
    if (build.execution.kind === 'omni-trade-signature')
      throw new Error('Omni Trade requires business approval')
    this.assertBuildMatchesQuote(build, quote, record.privateSwapScope?.purpose)
    return build
  }

  private async saveSubmission(
    record: RheaSwapQuoteSessionRecord,
    build: SwapBuild,
    reference: {
      readonly sourceHash: string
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
            reportRequest: this.createReportRequest(build, reference)
          })
        })
        await this.sessions.put(updated)
        return this.toSubmissionView(updated)
      }
      return this.toSubmissionView(record)
    }
    const reportRequest = this.createReportRequest(build, reference)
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

  private createReportRequest(
    build: SwapBuild,
    reference: { readonly sourceHash: string; readonly orderId: string | null }
  ): SwapReportRequestRaw {
    if (!build.request) throw new Error('RHEA Swap build is missing its normalized request')
    const executionDepositAddress =
      'depositAddress' in build.execution ? build.execution.depositAddress : undefined
    const depositAddress = build.deposit?.depositAddress ?? executionDepositAddress ?? ''
    if ('depositAddress' in build.execution && !depositAddress.trim()) {
      throw new Error('RHEA Swap deposit execution is missing its deposit address')
    }
    return Object.freeze({
      sender: build.request.sender,
      recipient: build.request.recipient ?? build.request.sender,
      from_hash: reference.sourceHash,
      from_token: build.request.tokenIn,
      to_token: build.request.tokenOut,
      deposit_address: depositAddress,
      from_chain: build.request.fromChain,
      to_chain: build.request.toChain,
      is_cross_chain: build.isCrossChain,
      amount_in: build.request.amountIn,
      estimated_out: build.estimatedOut,
      router: build.router,
      tx_type: build.isCrossChain ? 'cross-chain' : 'same-chain',
      ...(reference.orderId ? { swapId: reference.orderId } : {})
    })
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
    return this.parseBoundedString(value, 'RHEA Swap source hash', 256)
  }

  private parseOrderId(value: unknown): string {
    return this.parseBoundedString(value, 'RHEA Swap order ID', 256)
  }

  private parseSignature(value: string): string {
    const signature = this.parseBoundedString(value, 'RHEA Swap signature', 1_024)
    if (!/^0x[0-9a-fA-F]+$/.test(signature) || signature.length % 2 !== 0) {
      throw new Error('RHEA Swap signature is invalid')
    }
    return signature
  }

  private parseBoundedString(value: unknown, label: string, maximum: number): string {
    if (
      typeof value !== 'string' ||
      value.length === 0 ||
      value.length > maximum ||
      value.trim() !== value ||
      /[\u0000-\u001f\u007f-\u009f]/.test(value)
    ) {
      throw new Error(`${label} is invalid`)
    }
    return value
  }

  private parseQuoteHandle(value: string): string {
    if (!/^rhea-quote:[0-9A-Za-z:_-]{1,128}$/.test(value)) {
      throw new Error('Invalid RHEA Swap quote handle')
    }
    return value
  }

  private assertQuoteFresh(record: RheaSwapQuoteSessionRecord, quote: Quote): void {
    if (
      !isRheaSwapQuoteFresh(
        { receivedAt: record.receivedAt, expiresAt: record.expiresAt ?? quote.expiresAt ?? null },
        this.now()
      )
    ) {
      throw new Error('RHEA Swap quote expired')
    }
  }

  private assertQuoteMatchesRequest(quote: Quote, request: QuoteRequest): void {
    if (BigInt(quote.estimatedOut) <= 0n || BigInt(quote.minAmountOut) <= 0n) {
      throw new Error('Amount is below the minimum for this Swap route')
    }
    if (
      quote.fromChain !== request.fromChain ||
      quote.toChain !== request.toChain ||
      quote.tokenIn.address !== request.tokenIn.address ||
      quote.tokenOut.address !== request.tokenOut.address ||
      (request.swapType === 'EXACT_OUTPUT'
        ? quote.estimatedOut !== request.amountIn || BigInt(quote.amountIn) <= 0n
        : quote.amountIn !== request.amountIn) ||
      quote.buildContext.request.sender !== request.sender ||
      quote.buildContext.request.recipient !== request.recipient ||
      quote.buildContext.request.confidentiality !== request.confidentiality ||
      quote.buildContext.request.swapType !== request.swapType
    ) {
      throw new Error('RHEA Swap quote does not match its request')
    }
    if (
      request.confidentiality === 'basic' &&
      !quote.route.router.toLowerCase().includes('nearintents')
    ) {
      throw new Error('RHEA Swap confidential quote did not use the Near Intents route')
    }
  }

  private assertBuildMatchesQuote(
    build: SwapBuild,
    quote: Quote,
    purpose?: PrivateQuotePurpose
  ): void {
    if (isOmniTrade(quote.route.router) || isOmniTrade(build.router)) {
      const expected = quote.buildContext.request.mca
      const actual = build.request?.mca
      if (
        purpose !== 'wallet-swap' ||
        !quote.buildContext.request.enableOmniTrade ||
        !isOmniTrade(build.router) ||
        !isOmniTrade(quote.route.router) ||
        build.minAmountOut !== quote.minAmountOut ||
        build.estimatedOut !== quote.estimatedOut ||
        build.request?.quoteMinAmountOut !== quote.minAmountOut ||
        build.request?.quoteId !== quote.id ||
        (quote.fromChain === 'near'
          ? build.execution.kind !== 'near-transaction-batch'
          : !expected ||
            actual?.mcaAccountId !== expected.mcaAccountId ||
            actual.signer.chain !== expected.signer.chain ||
            actual.signer.identityKey !== expected.signer.identityKey ||
            (build.execution.kind !== 'omni-trade-signature' &&
              build.execution.kind !==
                (quote.fromChain === 'zcash'
                  ? 'zcash-transfer'
                  : quote.fromChain === 'solana'
                    ? 'solana-transaction'
                    : 'evm-transaction')))
      ) {
        throw new Error('Omni Trade build does not match the reviewed quote')
      }
    }
    if (
      isWalletSwap(purpose) &&
      build.fromChain === 'zcash' &&
      build.execution.kind !== 'omni-trade-signature' &&
      (build.execution.kind !== 'zcash-transfer' ||
        (isOmniTrade(build.router) &&
          (build.execution.amount !== build.amountIn ||
            build.tokenIn.decimals !== 8 ||
            (build.deposit && build.deposit.depositAddress !== build.execution.depositAddress))) ||
        !isZcashPaymentAddress(build.execution.depositAddress, 'mainnet'))
    ) {
      throw noSwapRoute('build')
    }
    const mismatches = [
      ['isCrossChain', purpose === 'private-cross-chain-withdraw' && !build.isCrossChain],
      [
        'execution kind',
        purpose === 'private-cross-chain-withdraw' &&
          build.execution.kind !==
            (quote.fromChain === 'near' ? 'near-transaction-batch' : 'evm-transaction')
      ],
      ['fromChain', build.fromChain !== quote.fromChain],
      ['toChain', build.toChain !== quote.toChain],
      [
        'tokenIn.address',
        !sameQuoteAssetAddress(
          build.tokenIn.address,
          quote.tokenIn.address,
          quote.fromChain,
          quote.tokenIn.isNative === true
        )
      ],
      [
        'tokenOut.address',
        !sameQuoteAssetAddress(
          build.tokenOut.address,
          quote.tokenOut.address,
          quote.toChain,
          quote.tokenOut.isNative === true
        )
      ],
      [
        'tokenIn.decimals',
        quote.tokenIn.decimals !== undefined && build.tokenIn.decimals !== quote.tokenIn.decimals
      ],
      [
        'tokenOut.decimals',
        quote.tokenOut.decimals !== undefined && build.tokenOut.decimals !== quote.tokenOut.decimals
      ],
      [
        'amountIn',
        quote.buildContext.request.swapType === 'EXACT_OUTPUT'
          ? build.estimatedOut !== quote.buildContext.request.amountIn ||
            !/^[1-9]\d*$/.test(build.amountIn)
          : build.amountIn !== quote.amountIn
      ],
      ['requested fromChain', build.request?.fromChain !== quote.buildContext.request.fromChain],
      ['requested toChain', build.request?.toChain !== quote.buildContext.request.toChain],
      ['requested tokenIn', build.request?.tokenIn !== quote.buildContext.request.tokenIn],
      ['requested tokenOut', build.request?.tokenOut !== quote.buildContext.request.tokenOut],
      ['requested amountIn', build.request?.amountIn !== quote.buildContext.request.amountIn],
      ['requested router', build.request?.router !== quote.route.router],
      [
        'requested bridge provider',
        build.request?.enableDestinationSwap === false &&
          build.request.bridgeProvider !== quote.buildContext.bridgeProvider
      ],
      ['requested expectedOut', build.request?.expectedOut !== quote.estimatedOut],
      ['requested minAmountOut', build.request?.minAmountOut !== quote.minAmountOut],
      ['sender', build.request?.sender !== quote.buildContext.request.sender],
      ['recipient', build.request?.recipient !== quote.buildContext.request.recipient],
      [
        'confidentiality',
        build.request?.confidentiality !== quote.buildContext.request.confidentiality
      ],
      [
        'confidentiality route',
        quote.buildContext.request.confidentiality === 'basic' &&
          !build.router.toLowerCase().includes('nearintents')
      ],
      [
        'output',
        BigInt(build.estimatedOut) <= 0n ||
          BigInt(build.minAmountOut) <= 0n ||
          BigInt(build.minAmountOut) > BigInt(build.estimatedOut)
      ]
    ] as const
    for (const [field, mismatch] of mismatches) {
      if (mismatch) throw new Error(`RHEA Swap build does not match its quote (${field})`)
    }
  }

  private toQuoteView(record: RheaSwapQuoteSessionRecord, quote: Quote): RheaSwapQuoteView {
    if (!record.request.recipient) throw new Error('RHEA Swap quote is missing its recipient')
    const bps = quote.route.raw?.appFeeBps
    return Object.freeze({
      quoteHandle: record.quoteHandle,
      recipient: record.request.recipient,
      estimatedOut: quote.estimatedOut,
      minAmountOut: quote.minAmountOut,
      amountIn: quote.amountIn,
      ...(typeof bps === 'number' && Number.isSafeInteger(bps) && bps >= 0 && bps <= 10_000
        ? { appFeeBps: bps }
        : {}),
      router: quote.route.router,
      routerName: readRheaSwapRouterName(quote.route.raw?.routerName),
      alternatives: Object.freeze(
        this.selectableAlternatives(quote).map((route, index) =>
          Object.freeze({
            index: index + 1,
            router: route.router,
            routerName: readRheaSwapRouterName(route.raw?.routerName),
            estimatedOut: route.amountOut,
            minAmountOut: route.minAmountOut
          })
        )
      ),
      receivedAt: quote.receivedAt,
      expiresAt: record.expiresAt
    })
  }

  private selectableAlternatives(quote: Quote): Quote['alternatives'] {
    return quote.alternatives
      .filter(
        route =>
          route.router.length <= 128 &&
          /^(0|[1-9]\d{0,77})$/.test(route.amountOut) &&
          /^(0|[1-9]\d{0,77})$/.test(route.minAmountOut) &&
          BigInt(route.amountOut) > 0n &&
          BigInt(route.minAmountOut) > 0n &&
          (route.router !== quote.route.router ||
            route.amountOut !== quote.route.amountOut ||
            route.minAmountOut !== quote.route.minAmountOut ||
            route.bridgeProvider !== quote.route.bridgeProvider)
      )
      .slice(0, 12)
  }
}

export class MemoryRheaSwapQuoteSessionStore implements RheaSwapQuoteSessionStore {
  private readonly records = new Map<string, RheaSwapQuoteSessionRecord>()

  async get(quoteHandle: string): Promise<RheaSwapQuoteSessionRecord | null> {
    return this.records.get(quoteHandle) ?? null
  }

  async listUnreported(): Promise<readonly string[]> {
    return [...this.records.values()]
      .filter(record => record.submission && record.submission.reportStatus !== 'reported')
      .map(record => record.quoteHandle)
  }

  async clear(): Promise<void> {
    this.records.clear()
  }

  async put(record: RheaSwapQuoteSessionRecord): Promise<void> {
    this.records.delete(record.quoteHandle)
    this.records.set(record.quoteHandle, record)
    while (this.records.size > MAXIMUM_SESSION_RECORDS) {
      const oldest = this.records.keys().next().value
      if (oldest === undefined) break
      this.records.delete(oldest)
    }
  }

  async delete(quoteHandle: string): Promise<void> {
    this.records.delete(quoteHandle)
  }
}

import type { ConfidentialFundingPlan, ConfidentialQuote } from './model'
import { isPositiveRaw, isRawAmount } from '@/core/transactions/confidential-funding-binding'
import { isConfidentialEvmSigner, normalizeStatus } from '@/core/transactions/confidential-balance'
import { logger } from '@/lib/logger'
import {
  getZcashChainId,
  parseAssetId,
  parseChainId,
  type AssetRegistry
} from '@/core/chains/registry'
import { resolveIntentsEvmChainId } from '@/core/chains/intents-assets'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { EvmNetworkConfig } from '@/config/networks'
import type { ConfidentialPortfolioAssetMapping } from '@/core/portfolio/confidential-balances'
import { isBoundedLabel } from './route'
import type { Network } from '@/types'
import { NOIR_RECEIVE_REFERRAL } from '@/config/intents'
import {
  assertExternalShieldDepositQuoteFresh,
  matchesExternalShieldDepositRequest,
  bindExternalShieldDepositQuote,
  externalShieldDepositQuoteRoute,
  type CreateExternalShieldDepositInput,
  type ExternalShieldDeposit,
  type ExternalShieldDepositScope
} from './external-deposit'
import { isAddress } from 'viem'
import { parseZcashAddress } from '@/core/address-book/address-book'
import type { OneClickOrder, OneClickViewer } from '@/core/transactions/one-click-order'
import {
  type ConfidentialFundingApi,
  ConfidentialFundingApiError,
  parseConfidentialOneClickStatus,
  type ConfidentialPrivateOrder,
  type ConfidentialStatus
} from '@/services/clients/near-intents/confidential/funding-api'
import {
  assertNearConfidentialDepositAddress,
  isNearChainConfidentialProtocolAsset,
  normalizeNearConfidentialQuote
} from '@/services/clients/near-intents/confidential/near-quote'
import type { ConfidentialFundingQuotes } from './quotes'
import { isValidExternalRecipient } from './recipient'

const EXTERNAL_DEPOSIT_STATUS_BACKOFF_INITIAL_MS = 10_000

const EXTERNAL_DEPOSIT_STATUS_BACKOFF_MAX_MS = 120_000

const EXTERNAL_DEPOSIT_STATUS_FRESH_MS = 20_000

export function retryableFundingError(error: unknown): boolean {
  return (
    error instanceof ConfidentialFundingApiError &&
    (error.ambiguous ||
      error.status === null ||
      error.status >= 500 ||
      [408, 409, 425, 429].includes(error.status))
  )
}

export function isExplicitAppFeeRejection(error: unknown): boolean {
  return (
    error instanceof ConfidentialFundingApiError &&
    !error.ambiguous &&
    error.status === 200 &&
    error.businessCode === 2002
  )
}

export function definitiveHistoryAuthRejection(error: unknown): boolean {
  return (
    error instanceof ConfidentialFundingApiError &&
    !error.ambiguous &&
    error.status !== null &&
    error.status >= 400 &&
    error.status < 500 &&
    ![401, 403, 408, 409, 425, 429].includes(error.status)
  )
}

export function isIntentQuoteExpiry(error: unknown): boolean {
  return (
    error instanceof ConfidentialFundingApiError &&
    !retryableFundingError(error) &&
    /^quote has expired\.?$/i.test(error.message.trim())
  )
}

const REFUND_STATUS_CHECK_INTERVAL_MS = 60_000

export function refundStatusCheckInterval(createdAt: number, now: number, refresh = false): number {
  if (refresh) return REFUND_STATUS_CHECK_INTERVAL_MS
  const days = Math.max(0, Math.floor((now - createdAt) / 86_400_000))
  return Math.min(3_600_000, REFUND_STATUS_CHECK_INTERVAL_MS * 2 ** Math.min(days, 6))
}

export async function resolveExternalShieldOrderViewer({
  isZcash,
  isSolana,
  manualOriginRefund,
  refundAddress,
  resolveShieldViewer
}: {
  isZcash: boolean
  isSolana: boolean
  manualOriginRefund: boolean
  refundAddress: string
  resolveShieldViewer: () => Promise<OneClickViewer>
}): Promise<OneClickViewer> {
  if (!manualOriginRefund && isZcash) {
    return { chainFamily: 'zcash', walletAddress: refundAddress, signingMode: 'transparent' }
  }
  if (!manualOriginRefund && isSolana)
    return { chainFamily: 'solana', walletAddress: refundAddress }
  return resolveShieldViewer()
}

export function buildExternalShieldDeposit(details: {
  input: CreateExternalShieldDepositInput
  depositId: string
  createdAt: number
  amountRaw: string
  expiresAt: number
  quote: ConfidentialQuote
  isNear: boolean
  minimumMode: boolean
  refundAddress: string
  sourceSymbol: string
  sourceDecimals: number
  signerId: string
  slippageBps: number
  dappSiteFingerprint?: string
}): ExternalShieldDeposit {
  const {
    input,
    depositId,
    createdAt,
    amountRaw,
    expiresAt,
    quote,
    isNear,
    minimumMode,
    refundAddress,
    sourceSymbol,
    sourceDecimals,
    signerId,
    slippageBps,
    dappSiteFingerprint
  } = details
  const destination = input.destination
  if (expiresAt <= createdAt) throw new Error('External Shield quote expired')
  return Object.freeze({
    schemaVersion: 1,
    depositId,
    transactionId: `tx:confidential-external:${depositId}`,
    network: input.network,
    keyDomainId: input.keyDomainId,
    accountId: input.accountId,
    source: Object.freeze({ ...input.source, amountRaw }),
    destinationAssetId: destination?.assetId ?? input.source.assetId,
    ...(destination ? { destinationProtocolAssetId: destination.protocolAssetId } : {}),
    sourceSymbol,
    sourceDecimals,
    signerId,
    depositAddress: quote.quote.depositAddress,
    ...(!isNear && quote.quote.depositMemo ? { depositMemo: quote.quote.depositMemo } : {}),
    refundAddress,
    amountRaw,
    ...(minimumMode ? { amountMode: 'minimum' as const } : {}),
    expectedOutputRaw: quote.quote.amountOut,
    minimumOutputRaw: quote.quote.minAmountOut,
    slippageBps,
    expiresAt,
    phase: 'awaiting-payment',
    ...(input.requestId ? { requestId: input.requestId } : {}),
    ...(dappSiteFingerprint ? { dappSiteFingerprint } : {}),
    quote,
    createdAt,
    updatedAt: createdAt
  })
}

function logShieldDepositStatusCategory(
  plan: Pick<ConfidentialFundingPlan, 'planId' | 'phase'>,
  category: string
): void {
  logger.info(
    `Shield deposit status planId=${plan.planId} phase=${plan.phase} category=${category}`
  )
}

export class ConfidentialExternalOrders {
  private readonly oneClickStatusQueries = new Map<string, Promise<ConfidentialStatus | null>>()

  private readonly oneClickStatusState = new Map<
    string,
    | { kind: 'fresh'; until: number; status: ConfidentialStatus }
    | { kind: 'backoff'; until: number; backoffMs: number }
  >()

  constructor(
    private readonly api: Pick<ConfidentialFundingApi, 'quoteFlexibleDeposit' | 'getStatus'>,
    private readonly quotes: ConfidentialFundingQuotes,
    private readonly queryStatus: (input: {
      network: Network
      walletId: string
      accountId: string
      requireAuthorization: boolean
      order: OneClickOrder
    }) => Promise<unknown | null>,
    private readonly now: () => number
  ) {}

  async quote(details: {
    input: CreateExternalShieldDepositInput
    chain: ReturnType<typeof parseChainId>
    isZcash: boolean
    isNear: boolean
    isSolana: boolean
    requestedAmountRaw?: string
    refundAddress: string
    slippageBps: number
    sourceDecimals: number
    signerId: string
    viewer: OneClickViewer
  }) {
    const {
      input,
      chain,
      isZcash,
      isNear,
      isSolana,
      requestedAmountRaw,
      refundAddress,
      slippageBps,
      sourceDecimals,
      signerId,
      viewer
    } = details
    const destination = input.destination
    const route = normalizeNearConfidentialQuote(
      externalShieldDepositQuoteRoute({
        protocolAssetId: input.source.protocolAssetId,
        ...(destination ? { destinationProtocolAssetId: destination.protocolAssetId } : {}),
        signerId,
        refundAddress,
        slippageBps
      })
    )
    const quote =
      requestedAmountRaw === undefined
        ? await this.api.quoteFlexibleDeposit({
            originAsset: route.originAsset,
            signerId: route.signerId,
            refundTo: route.refundTo,
            viewer,
            slippageBps: route.slippageBps,
            decimals: sourceDecimals
          })
        : await this.quotes.quoteBound({
            ...route,
            referral: NOIR_RECEIVE_REFERRAL,
            amountRaw: requestedAmountRaw,
            viewer,
            dry: false
          })
    const { amountRaw, expiresAt } = bindExternalShieldDepositQuote({
      quote,
      route,
      requestedAmountRaw,
      isZcash,
      now: this.now()
    })
    if (isSolana && quote.quoteRequest.refundTo !== refundAddress) {
      throw new Error('External Shield quote changed its refund address')
    }
    if (isNear) {
      if (quote.quote.depositMemo) throw new Error('NEAR Shield quote must not include a memo')
      assertNearConfidentialDepositAddress(quote.quote.depositAddress)
    } else if (isZcash) {
      parseZcashAddress(quote.quote.depositAddress, input.network)
    } else if (isSolana) {
      if (!isValidExternalRecipient(quote.quote.depositAddress, chain.id, input.network)) {
        throw new Error('External Shield quote has an invalid deposit address')
      }
    } else if (
      !isAddress(quote.quote.depositAddress) ||
      /^0x0{40}$/i.test(quote.quote.depositAddress)
    ) {
      throw new Error('External Shield quote has an invalid deposit address')
    }
    return { quote, amountRaw, expiresAt }
  }

  async readPlanStatus(
    plan: ConfidentialFundingPlan,
    order: OneClickOrder,
    stage: 'deposit' | 'before-submit' | 'submit-recovery' | 'settlement',
    requireAuthorization: boolean
  ): Promise<ConfidentialStatus | null> {
    const status = await this.readOwnerStatus(plan, order, requireAuthorization)
    if (
      stage !== 'deposit' ||
      plan.operation !== 'deposit' ||
      order.viewer?.chainFamily !== 'near' ||
      status?.code !== 'unsupported_wallet_type' ||
      !isConfidentialEvmSigner(plan.signerId)
    ) {
      return status
    }
    logShieldDepositStatusCategory(plan, 'evm-principal')
    const evmStatus = await this.readOwnerStatus(plan, {
      depositAddress: order.depositAddress,
      ...(order.depositMemo === undefined ? {} : { depositMemo: order.depositMemo }),
      viewer: {
        chainFamily: 'evm',
        walletAddress: plan.signerId.toLowerCase(),
        signingMode: 'public'
      }
    }).catch(() => {
      logShieldDepositStatusCategory(plan, 'evm-principal-unavailable')
      return null
    })
    if (evmStatus && evmStatus.code !== 'unsupported_wallet_type') return evmStatus
    return this.readArrivedShieldOrderStatus(plan, order.depositAddress, status)
  }

  private async readArrivedShieldOrderStatus(
    plan: ConfidentialFundingPlan,
    depositAddress: string,
    fallback: ConfidentialStatus
  ): Promise<ConfidentialStatus> {
    logShieldDepositStatusCategory(plan, 'order-status')
    try {
      const status = await this.api.getStatus(depositAddress, plan.source.chainId)
      if (
        shieldDepositHasArrived({
          protocolStatus: status.status,
          settledAmountOutRaw: status.settledAmountOutRaw,
          minimumOutputRaw: plan.minimumOutputRaw
        })
      ) {
        return status
      }
      logShieldDepositStatusCategory(plan, 'order-status-pending')
    } catch {
      logShieldDepositStatusCategory(plan, 'order-status-unavailable')
    }
    return fallback
  }

  private async readOwnerStatus(
    scope: ExternalShieldDepositScope,
    order?: OneClickOrder,
    requireAuthorization = false
  ): Promise<ConfidentialStatus | null> {
    if (!order?.viewer) return null
    const value = await this.queryStatus({
      network: scope.network,
      walletId: scope.keyDomainId,
      accountId: scope.accountId,
      requireAuthorization,
      order
    })
    return value === null
      ? null
      : parseConfidentialOneClickStatus(value, order.depositAddress, order.depositMemo)
  }

  private async fetchOneClickDepositStatus(
    record: ExternalShieldDeposit,
    force = false
  ): Promise<ConfidentialStatus | null> {
    const order = record.quote.oneClickOrder
    if (
      !order?.viewer ||
      order.depositAddress !== record.depositAddress ||
      order.depositMemo !== record.depositMemo
    )
      return null
    const key = record.depositId
    const pending = this.oneClickStatusQueries.get(key)
    if (pending) return pending
    const state = this.oneClickStatusState.get(key)
    if (state && this.now() < state.until) {
      if (state.kind === 'backoff')
        throw new ConfidentialFundingApiError('Deposit status polling is in backoff', 429, true)
      if (!force) return state.status
    }

    const operation = this.readOwnerStatus(record, order)
      .then(status => {
        if (status) {
          this.oneClickStatusState.set(key, {
            kind: 'fresh',
            until: this.now() + EXTERNAL_DEPOSIT_STATUS_FRESH_MS,
            status
          })
        }
        return status
      })
      .catch(error => {
        if (retryableFundingError(error)) {
          const previous = this.oneClickStatusState.get(key)
          const backoffMs = Math.min(
            Math.max(
              (previous?.kind === 'backoff'
                ? previous.backoffMs
                : EXTERNAL_DEPOSIT_STATUS_BACKOFF_INITIAL_MS / 2) * 2,
              EXTERNAL_DEPOSIT_STATUS_BACKOFF_INITIAL_MS
            ),
            EXTERNAL_DEPOSIT_STATUS_BACKOFF_MAX_MS
          )
          this.oneClickStatusState.set(key, {
            kind: 'backoff',
            until: this.now() + backoffMs,
            backoffMs
          })
        }
        throw error
      })
      .finally(() => {
        if (this.oneClickStatusQueries.get(key) === operation) {
          this.oneClickStatusQueries.delete(key)
        }
      })
    this.oneClickStatusQueries.set(key, operation)
    return operation
  }

  async readExternalDepositProviderStatus(
    record: ExternalShieldDeposit,
    force = false
  ): Promise<ConfidentialStatus | null> {
    try {
      return await this.fetchOneClickDepositStatus(record, force)
    } catch (error) {
      if (
        error instanceof ConfidentialFundingApiError &&
        (error.ambiguous || error.status === 429)
      ) {
        return null
      }
      if (retryableFundingError(error)) return null
      throw error
    }
  }
}

export function findReusableExternalShieldDeposit(
  records: readonly ExternalShieldDeposit[],
  input: CreateExternalShieldDepositInput,
  {
    refundAddress,
    slippageBps,
    signerId,
    dappSiteFingerprint,
    now
  }: {
    refundAddress: string
    slippageBps: number
    signerId: string
    dappSiteFingerprint?: string
    now: () => number
  }
): ExternalShieldDeposit | undefined {
  const requestedAmountRaw = input.source.amountRaw
  const minimumMode = requestedAmountRaw === undefined
  const destination = input.destination
  const requestId = input.requestId
  const existing = requestId
    ? records.find(
        record =>
          matchesExternalShieldDepositRequest(record, input, requestId, dappSiteFingerprint) &&
          (record.phase === 'awaiting-payment' || record.phase === 'processing')
      )
    : undefined
  if (existing) {
    if (existing.phase === 'awaiting-payment') {
      assertExternalShieldDepositQuoteFresh(existing, now())
    }
    if (
      existing.source.chainId !== input.source.chainId ||
      existing.source.chainName !== input.source.chainName ||
      existing.source.assetId !== input.source.assetId ||
      existing.source.protocolAssetId !== input.source.protocolAssetId ||
      (minimumMode
        ? existing.amountMode !== 'minimum'
        : existing.amountMode === 'minimum' || existing.source.amountRaw !== requestedAmountRaw) ||
      existing.refundAddress !== refundAddress ||
      existing.destinationProtocolAssetId !== destination?.protocolAssetId ||
      existing.slippageBps !== slippageBps ||
      existing.signerId !== signerId
    ) {
      throw new Error('External Shield deposit request ID was reused with different details')
    }
    return existing
  }
}

export function validateExternalShieldDepositRequest(
  input: CreateExternalShieldDepositInput,
  {
    network,
    assets,
    assetMappings,
    protocolTokens,
    getProtocolTokens,
    evmNetworks,
    hasExternalDepositAsset
  }: {
    network: Network
    assets: AssetRegistry
    assetMappings: readonly ConfidentialPortfolioAssetMapping[]
    protocolTokens?: readonly SwapToken[]
    getProtocolTokens?: () => readonly SwapToken[]
    evmNetworks: readonly EvmNetworkConfig[]
    hasExternalDepositAsset: (source: CreateExternalShieldDepositInput['source']) => boolean
  }
) {
  const chain = parseChainId(input.source.chainId)
  const isZcash = chain.id === getZcashChainId(network)
  const isNear = chain.id === 'near:mainnet'
  // Solana sources are the account's own deposits and task-leg sweeps; refunds return to them.
  const isSolana = chain.namespace === 'solana'
  const asset = assets.get(input.source.assetId)
  const requestedAmountRaw = input.source.amountRaw
  const minimumMode = requestedAmountRaw === undefined
  const slippageBps = input.slippageBps === undefined ? (minimumMode ? 0 : 50) : input.slippageBps
  if (
    input.network !== network ||
    (!isZcash && !isNear && !isSolana && chain.namespace !== 'eip155') ||
    (isNear && !isNearChainConfidentialProtocolAsset(input.source.protocolAssetId)) ||
    parseAssetId(input.source.assetId).chainId !== chain.id ||
    !asset ||
    !hasExternalDepositAsset(input.source) ||
    (requestedAmountRaw !== undefined && !isPositiveRaw(requestedAmountRaw)) ||
    !Number.isSafeInteger(slippageBps) ||
    slippageBps < 0 ||
    slippageBps > 10_000 ||
    !isBoundedLabel(input.source.chainName) ||
    !isBoundedLabel(input.keyDomainId, 512) ||
    !isBoundedLabel(input.accountId, 512) ||
    (input.requestId !== undefined && !isBoundedLabel(input.requestId, 160))
  )
    throw new Error('External Shield deposit request is invalid')
  const destination = input.destination
  if (
    destination &&
    (minimumMode ||
      destination.protocolAssetId === input.source.protocolAssetId ||
      !assets.get(destination.assetId) ||
      !assetMappings.some(
        mapping =>
          mapping.assetId === destination.assetId &&
          mapping.protocolAssetId === destination.protocolAssetId
      ))
  )
    throw new Error('External Shield deposit destination is invalid')
  const catalog = getProtocolTokens?.() ?? protocolTokens
  const token = catalog?.find(item => item.assetId === input.source.protocolAssetId)
  if (catalog) {
    if (!token) throw new Error('External Shield deposit asset catalog changed')
    const blockchain = token.blockchain.trim().toLowerCase()
    const tokenChainId =
      blockchain === 'zec' || blockchain === 'zcash'
        ? getZcashChainId(network)
        : blockchain === 'near' && network === 'mainnet'
          ? 'near:mainnet'
          : isSolana && (blockchain === 'sol' || blockchain === 'solana')
            ? chain.id
            : resolveIntentsEvmChainId(token.blockchain, evmNetworks)
    if (tokenChainId !== chain.id || token.decimals !== asset.metadata.decimals) {
      throw new Error('External Shield deposit asset catalog changed')
    }
  }
  return {
    chain,
    isZcash,
    isNear,
    isSolana,
    asset,
    requestedAmountRaw,
    minimumMode,
    slippageBps,
    token
  }
}

export function assertExternalShieldAddressUnused(
  records: readonly ExternalShieldDeposit[],
  input: CreateExternalShieldDepositInput,
  quote: ConfidentialQuote,
  caseSensitive: boolean
): void {
  if (
    records.some(
      record =>
        record.network === input.network &&
        record.source.chainId === input.source.chainId &&
        (caseSensitive
          ? record.depositAddress === quote.quote.depositAddress
          : record.depositAddress.toLowerCase() === quote.quote.depositAddress.toLowerCase()) &&
        record.depositMemo === quote.quote.depositMemo
    )
  )
    throw new Error('External Shield service reused a deposit address')
}

/**
 * A Shield receive is settled only by this deposit address's provider amount.
 * An account-wide balance change can belong to another transfer of the same asset.
 */
export function shieldDepositHasArrived(input: {
  readonly protocolStatus: string
  readonly settledAmountOutRaw: string | undefined
  readonly minimumOutputRaw: string
}): boolean {
  const normalized = normalizeStatus(input.protocolStatus)
  return (
    (normalized === 'SUCCESS' || normalized === 'COMPLETED') &&
    input.settledAmountOutRaw !== undefined &&
    isPositiveRaw(input.settledAmountOutRaw) &&
    isRawAmount(input.minimumOutputRaw) &&
    BigInt(input.settledAmountOutRaw) >= BigInt(input.minimumOutputRaw)
  )
}

type ShieldDepositDisposition = 'ready' | 'refund' | 'wait' | 'fail'

export function shieldDepositDisposition(input: {
  readonly status: ConfidentialStatus
  readonly originFinal: boolean
  readonly balancesReady: boolean
  readonly broadcast: boolean
  readonly minimumOutputRaw: string
}): ShieldDepositDisposition {
  // An owner-query rejection is not a protocol settlement.
  if (input.status.code === 'unsupported_wallet_type') return 'wait'
  const normalizedStatus = normalizeStatus(input.status.status)
  const arrived = shieldDepositHasArrived({
    protocolStatus: input.status.status,
    settledAmountOutRaw: input.status.settledAmountOutRaw,
    minimumOutputRaw: input.minimumOutputRaw
  })
  if (arrived) return input.originFinal && input.balancesReady ? 'ready' : 'wait'
  if (normalizedStatus === 'REFUNDED') return 'refund'
  if (
    normalizedStatus === 'FAILED' ||
    normalizedStatus === 'EXPIRED' ||
    normalizedStatus === 'CANCELLED'
  ) {
    if (!input.broadcast) return 'fail'
    if (!input.originFinal || normalizedStatus === 'EXPIRED') return 'wait'
    if (
      isPositiveRaw(input.status.depositedAmountRaw ?? '') ||
      isPositiveRaw(input.status.settledAmountOutRaw ?? '')
    ) {
      return 'wait'
    }
    return 'fail'
  }
  return 'wait'
}

export function shieldDepositWaitNeedsHold(status: ConfidentialStatus): boolean {
  if (status.code === 'unsupported_wallet_type') return true
  const normalizedStatus = normalizeStatus(status.status)
  return (
    normalizedStatus === 'FAILED' ||
    normalizedStatus === 'EXPIRED' ||
    normalizedStatus === 'CANCELLED'
  )
}

export function externalDepositSettlementError(
  settledAmountRaw: string | undefined,
  minimumOutputRaw: string
): string | undefined {
  return settledAmountRaw !== undefined &&
    isPositiveRaw(settledAmountRaw) &&
    BigInt(settledAmountRaw) < BigInt(minimumOutputRaw)
    ? 'DEPOSIT_AMOUNT_TOO_LOW'
    : undefined
}

export function isUnfundedIntentStatus(status: ConfidentialStatus): boolean {
  return (
    ['PENDING_DEPOSIT', 'EXPIRED', 'CANCELLED'].includes(normalizeStatus(status.status)) &&
    !status.transactionHash &&
    !/[1-9]/.test(status.depositedAmountRaw ?? '') &&
    !/[1-9]/.test(status.settledAmountOutRaw ?? '')
  )
}

export function matchesClusterOrder(
  plan: ConfidentialFundingPlan,
  order: ConfidentialPrivateOrder
): boolean {
  const frozen = plan.frozenRequest
  if (
    !frozen ||
    order.signerId.toLowerCase() !== frozen.signer_id.toLowerCase() ||
    order.mode !== frozen.mode ||
    order.fromAmount !== frozen.from_amount ||
    order.fromChain !== frozen.from_chain ||
    order.fromToken !== frozen.from_token
  )
    return false
  const rows = order.transactions.filter(row => row.transactionType.toUpperCase() === 'WITHDRAW')
  const deposits = order.transactions.filter(row => row.transactionType.toUpperCase() === 'DEPOSIT')
  if (
    rows.length !== frozen.withdraws.length ||
    rows.length + deposits.length !== order.transactions.length ||
    deposits.length > (plan.requiresDeposit ? 1 : 0) ||
    (deposits.length === 1 &&
      (deposits[0].amount !== plan.source.amountRaw ||
        deposits[0].depositAddress.toLowerCase() !==
          plan.depositQuote?.quote.depositAddress.toLowerCase()))
  )
    return false
  return frozen.withdraws.every((expected, sequence) => {
    const actual = rows.find(row => row.sequence === sequence)
    return (
      actual?.amount === expected.amount &&
      actual.depositAddress.toLowerCase() === expected.deposit_address.toLowerCase() &&
      actual.destinationAddress.toLowerCase() === expected.destination_address.toLowerCase() &&
      actual.destinationChain === expected.destination_chain &&
      actual.token === expected.token &&
      (actual.executionType === undefined || actual.executionType === expected.execution_type)
    )
  })
}

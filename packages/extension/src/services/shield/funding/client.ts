import {
  CONFIDENTIAL_FUNDING_PURPOSES,
  confidentialQuoteAppFeeBps,
  type ConfidentialFundingPlan,
  type ConfidentialFundingPreview,
  type ConfidentialFundingReview
} from '@/services/shield'
import type { ConfidentialFundingPhase } from '@/core/transactions/confidential-funding-progress'
import type {
  CreateExternalShieldDepositInput,
  ExternalShieldDeposit as StoredExternalShieldDeposit,
  ExternalShieldDepositScope
} from '@/services/shield'
import type { SwapStatus } from '@/core/swap/swap-progress'
import { NETWORK_FEE_TIERS, type NetworkFeeTier } from '@/core/transactions/domain'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import type { PrepareConfidentialFundingInput } from './route'
import { parseZcashAddress } from '@/core/address-book/address-book'
import { parseNearAccountId } from '@/core/chains/near/identifiers'
import { parseSolanaPublicKey } from '@/core/chains/solana'
import { hasTransparentIncludingUnifiedEncoding } from '@/core/zcash/address'
import { formatBaseUnitAmount } from '@/lib/number-format'
import { formatShieldSymbol } from '@/lib/format'
import { getChainAdapter } from '@/services/chains'
import {
  getEvmFeeTierPreviews,
  type NetworkFeePreviews
} from '@/services/send/network-fee-presentation'

type RuntimeMessenger = (message: Readonly<Record<string, unknown>>) => Promise<unknown>
export type ExternalShieldDeposit = Omit<StoredExternalShieldDeposit, 'quote'> &
  Readonly<{ minimumInputRaw?: string; quoteAppFeeBps?: number }>
export type { CreateExternalShieldDepositInput, ExternalShieldDepositScope }

type FundingRequestScope =
  | 'network'
  | 'keyDomainId'
  | 'accountId'
  | 'operation'
  | 'sourceDomain'
  | 'destinationDomain'

export type PrepareConfidentialFundingRequest = Required<
  Pick<PrepareConfidentialFundingInput, FundingRequestScope>
> &
  Omit<
    PrepareConfidentialFundingInput,
    FundingRequestScope | 'gasStationBuffer' | 'confidentialRecipient' | 'reservedPlanId'
  >

export function getConfidentialFundingResult(plan: ConfidentialFundingPlan): Readonly<{
  completed: number
  total: number
  status: SwapStatus
}> {
  const total = plan.withdraws.length
  const completed = plan.withdraws.filter(row =>
    ['SUCCESS', 'COMPLETED', 'REFUNDED', 'FAILED', 'EXPIRED', 'CANCELLED'].includes(
      row.status.trim().toUpperCase()
    )
  ).length
  const status =
    plan.phase === 'ready'
      ? 'SUCCESS'
      : plan.phase === 'refunded'
        ? 'REFUNDED'
        : ['partial', 'failed', 'expired', 'cancelled'].includes(plan.phase)
          ? 'FAILED'
          : 'PROCESSING'
  return Object.freeze({
    completed,
    total,
    status: Object.freeze({
      status,
      originAsset: plan.source.protocolAssetId,
      destinationAsset: plan.destination.protocolAssetId,
      swapDetails: {
        destinationChainTxHashes: plan.withdraws.flatMap(row =>
          row.transactionHash ? [{ hash: row.transactionHash }] : []
        )
      }
    })
  })
}

export { getConfidentialFundingPlanId } from '@/services/shield/funding/graph'

const PHASES = new Set<ConfidentialFundingPhase>([
  'prepared',
  'authorized',
  'deposit-signed',
  'deposit-confirming',
  'signing-withdraws',
  'submitting',
  'processing',
  'partial',
  'ready',
  'refunded',
  'failed',
  'expired',
  'cancelled',
  'needs-auth'
])

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function unwrap(value: unknown): unknown {
  if (!isRecord(value)) throw new Error('Confidential funding returned an invalid response')
  if (typeof value.error === 'string') {
    const error = new Error(value.error)
    if (
      ['request', 'account', 'quote', 'authorization', 'storage'].includes(
        String(value.depositStage)
      )
    )
      Object.assign(error, { depositStage: value.depositStage })
    throw error
  }
  if (!Object.prototype.hasOwnProperty.call(value, 'result')) {
    throw new Error('Confidential funding returned an invalid response')
  }
  return value.result
}

function parsePreview(value: unknown): ConfidentialFundingPreview {
  if (
    !isRecord(value) ||
    typeof value.amountOutRaw !== 'string' ||
    !/^\d+$/.test(value.amountOutRaw) ||
    typeof value.minimumOutputRaw !== 'string' ||
    !/^\d+$/.test(value.minimumOutputRaw) ||
    typeof value.expiresAt !== 'number' ||
    !Number.isSafeInteger(value.expiresAt) ||
    value.expiresAt <= Date.now() ||
    (value.appFeeBps !== undefined &&
      (typeof value.appFeeBps !== 'number' ||
        !Number.isInteger(value.appFeeBps) ||
        value.appFeeBps < 0 ||
        value.appFeeBps > 10_000)) ||
    (value.timeEstimateSeconds !== undefined &&
      (typeof value.timeEstimateSeconds !== 'number' ||
        !Number.isSafeInteger(value.timeEstimateSeconds) ||
        value.timeEstimateSeconds <= 0)) ||
    (value.amountInRaw !== undefined &&
      (typeof value.amountInRaw !== 'string' || !/^[1-9]\d*$/.test(value.amountInRaw))) ||
    (value.depositAddress !== undefined &&
      (typeof value.depositAddress !== 'string' ||
        !isConfidentialRouteAddress(value.depositAddress)))
  ) {
    throw new Error('Confidential funding preview is invalid')
  }
  return Object.freeze({
    amountOutRaw: value.amountOutRaw,
    minimumOutputRaw: value.minimumOutputRaw,
    expiresAt: value.expiresAt,
    ...(value.amountInRaw === undefined ? {} : { amountInRaw: value.amountInRaw }),
    ...(value.appFeeBps === undefined ? {} : { appFeeBps: value.appFeeBps }),
    ...(value.timeEstimateSeconds === undefined
      ? {}
      : { timeEstimateSeconds: value.timeEstimateSeconds }),
    ...(value.depositAddress === undefined ? {} : { depositAddress: value.depositAddress })
  })
}

export type ClusterNetworkFee = Readonly<{
  raw: string
  symbol: string
  decimals: number
  gasLimit?: string
  maxFeePerGasWei?: string | null
  maxPriorityFeePerGasWei?: string | null
  gasPriceWei?: string | null
  transactionType?: 'legacy' | 'eip1559'
  tierMaximumFeeWei?: Partial<Record<NetworkFeeTier, string>>
  l1FeeWei?: string
  storageReserveRaw?: string
  attachedDepositsRaw?: string
  storageFeeRaw?: string
}>

export function previewClusterFeeTier(
  fee: ClusterNetworkFee | null,
  selection: EvmFeeSelection
): ClusterNetworkFee | null {
  if (!fee || selection.kind !== 'tier') return fee
  const raw = fee.tierMaximumFeeWei?.[selection.tier]
  return raw ? { ...fee, raw } : selection.tier === 'standard' ? fee : null
}

function parseOptionalFeeWei(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null) return null
  if (typeof value === 'string' && /^\d+$/.test(value)) return value
  throw new Error('Cluster network fee is invalid')
}

function parseClusterNetworkFee(value: unknown): ClusterNetworkFee | null {
  if (value === null) return null
  if (
    !isRecord(value) ||
    typeof value.raw !== 'string' ||
    !/^\d+$/.test(value.raw) ||
    typeof value.symbol !== 'string' ||
    typeof value.decimals !== 'number' ||
    !Number.isSafeInteger(value.decimals) ||
    value.decimals < 0
  ) {
    throw new Error('Cluster network fee is invalid')
  }
  const gasLimit =
    value.gasLimit === undefined
      ? undefined
      : typeof value.gasLimit === 'string' && /^\d+$/.test(value.gasLimit)
        ? value.gasLimit
        : null
  if (gasLimit === null) throw new Error('Cluster network fee is invalid')
  const transactionType =
    value.transactionType === undefined
      ? undefined
      : value.transactionType === 'legacy' || value.transactionType === 'eip1559'
        ? value.transactionType
        : null
  if (transactionType === null) throw new Error('Cluster network fee is invalid')
  const tierFeeRecord = isRecord(value.tierMaximumFeeWei) ? value.tierMaximumFeeWei : null
  const tierMaximumFeeWei = tierFeeRecord
    ? Object.freeze(
        Object.fromEntries(
          NETWORK_FEE_TIERS.flatMap(tier => {
            const amount = tierFeeRecord[tier]
            return typeof amount === 'string' && /^\d+$/.test(amount) ? [[tier, amount]] : []
          })
        )
      )
    : undefined
  return Object.freeze({
    raw: value.raw,
    symbol: value.symbol,
    decimals: value.decimals,
    ...(gasLimit === undefined ? {} : { gasLimit }),
    ...(value.maxFeePerGasWei === undefined
      ? {}
      : { maxFeePerGasWei: parseOptionalFeeWei(value.maxFeePerGasWei) }),
    ...(value.maxPriorityFeePerGasWei === undefined
      ? {}
      : { maxPriorityFeePerGasWei: parseOptionalFeeWei(value.maxPriorityFeePerGasWei) }),
    ...(value.gasPriceWei === undefined
      ? {}
      : { gasPriceWei: parseOptionalFeeWei(value.gasPriceWei) }),
    ...(transactionType === undefined ? {} : { transactionType }),
    ...(tierMaximumFeeWei && Object.keys(tierMaximumFeeWei).length > 0
      ? { tierMaximumFeeWei }
      : {}),
    ...(typeof value.l1FeeWei === 'string' && /^(0|[1-9][0-9]{0,77})$/.test(value.l1FeeWei)
      ? { l1FeeWei: value.l1FeeWei }
      : {}),
    ...(typeof value.storageReserveRaw === 'string' && /^\d+$/.test(value.storageReserveRaw)
      ? { storageReserveRaw: value.storageReserveRaw }
      : {}),
    ...(typeof value.attachedDepositsRaw === 'string' && /^\d+$/.test(value.attachedDepositsRaw)
      ? { attachedDepositsRaw: value.attachedDepositsRaw }
      : {}),
    ...(typeof value.storageFeeRaw === 'string' && /^(0|[1-9]\d*)$/.test(value.storageFeeRaw)
      ? { storageFeeRaw: value.storageFeeRaw }
      : {})
  })
}

export function clusterNetworkFeeDetails(fee: ClusterNetworkFee | null | undefined) {
  if (!fee?.gasLimit) return null
  return {
    gasLimit: fee.gasLimit,
    maxFeePerGasWei: fee.maxFeePerGasWei ?? null,
    maxPriorityFeePerGasWei: fee.maxPriorityFeePerGasWei ?? null,
    gasPriceWei: fee.gasPriceWei ?? null,
    transactionType: fee.transactionType,
    ...(fee.tierMaximumFeeWei ? { tierMaximumFeeWei: fee.tierMaximumFeeWei } : {}),
    ...(fee.l1FeeWei ? { l1FeeWei: fee.l1FeeWei } : {})
  }
}

function isSameNearAccount(recipient: string, destination: string): boolean {
  try {
    return (
      parseNearAccountId(recipient) === recipient &&
      parseNearAccountId(destination) === destination &&
      recipient === destination
    )
  } catch {
    return false
  }
}

function matchesExternalRecipient(
  recipient: unknown,
  destination: unknown,
  network: unknown,
  purpose: unknown
): boolean {
  if (typeof recipient !== 'string' || typeof destination !== 'string') return false
  if (/^0x[0-9a-fA-F]{40}$/.test(recipient)) {
    return !/^0x0{40}$/i.test(recipient) && recipient.toLowerCase() === destination.toLowerCase()
  }
  // A NEAR account id is not a Zcash address. Check it before the Zcash parser.
  if (isSameNearAccount(recipient, destination)) return true
  if (network !== 'mainnet' && network !== 'testnet') return false
  if (purpose === 'native-zec-swap' && hasTransparentIncludingUnifiedEncoding(recipient, network))
    return recipient === destination
  try {
    return parseZcashAddress(recipient, network).address === destination
  } catch {
    // Not a Zcash address: Shield also pays SOL and Solana USDC to a Solana address.
  }
  try {
    return parseSolanaPublicKey(recipient) === recipient && recipient === destination
  } catch {
    return false
  }
}

// Cluster reviews on NEAR use account ids, including 64-hex implicit accounts.
function isConfidentialRouteAddress(value: unknown): boolean {
  if (typeof value !== 'string') return false
  if (/^0x[0-9a-fA-F]{40}$/.test(value)) return !/^0x0{40}$/i.test(value)
  try {
    return parseNearAccountId(value) === value
  } catch {
    return false
  }
}

function cancellablePreparedPlanId(value: unknown): string | null {
  if (!isRecord(value) || value.phase !== 'prepared' || typeof value.planId !== 'string')
    return null
  return value.planId.length > 0 ? value.planId : null
}

function parseReview(value: unknown): ConfidentialFundingReview {
  if (!isRecord(value)) throw new Error('Confidential funding review is invalid')
  const review = value as unknown as ConfidentialFundingReview
  if (
    typeof review.planId !== 'string' ||
    typeof review.transactionId !== 'string' ||
    !PHASES.has(review.phase) ||
    !/^[0-9a-f]{64}$/.test(review.payloadFingerprint) ||
    !Number.isSafeInteger(review.expiresAt) ||
    typeof review.requiresDeposit !== 'boolean' ||
    !/^\d+$/.test(review.sourceAmountRaw) ||
    !/^\d+$/.test(review.expectedOutputRaw) ||
    !/^\d+$/.test(review.minimumOutputRaw) ||
    (review.quoteAppFeeBps !== undefined &&
      (!Number.isSafeInteger(review.quoteAppFeeBps) ||
        review.quoteAppFeeBps < 0 ||
        review.quoteAppFeeBps > 10_000)) ||
    !isConfidentialRouteAddress(review.sourceAddress) ||
    (review.externalRecipient === undefined &&
      !isConfidentialRouteAddress(review.destinationAddress)) ||
    (review.externalRecipient !== undefined &&
      (review.operation !== 'withdraw' ||
        review.destinationDomain !== 'public' ||
        typeof review.externalRecipient !== 'string' ||
        /^0x0{40}$/i.test(review.externalRecipient) ||
        !matchesExternalRecipient(
          review.externalRecipient,
          review.destinationAddress,
          review.network,
          review.purpose
        ))) ||
    (review.purpose !== undefined &&
      (!CONFIDENTIAL_FUNDING_PURPOSES.includes(review.purpose) ||
        review.operation !== 'withdraw' ||
        review.sourceDomain !== 'shield' ||
        review.destinationDomain !== 'public' ||
        review.externalRecipient === undefined)) ||
    !Number.isSafeInteger(review.withdrawCount) ||
    (review.operation !== undefined &&
      !['deposit', 'withdraw', 'cluster', 'swap', 'confidential-transfer'].includes(
        review.operation
      )) ||
    (review.operation === 'deposit'
      ? review.withdrawCount !== 0
      : review.operation === 'withdraw' ||
          review.operation === 'swap' ||
          review.operation === 'confidential-transfer'
        ? review.withdrawCount !== 1
        : review.withdrawCount < 2 || review.withdrawCount > 5) ||
    (review.operation === 'swap' &&
      (review.sourceDomain !== 'shield' ||
        review.destinationDomain !== 'shield' ||
        review.sourceAddress.toLowerCase() !== review.destinationAddress.toLowerCase() ||
        review.requiresDeposit ||
        !Number.isSafeInteger(review.slippageBps) ||
        review.slippageBps! < 0 ||
        review.slippageBps! > 10_000)) ||
    (review.operation !== undefined &&
      ((review.network !== 'mainnet' && review.network !== 'testnet') ||
        typeof review.keyDomainId !== 'string' ||
        typeof review.accountId !== 'string' ||
        !['public', 'private', 'shield'].includes(review.sourceDomain ?? '') ||
        !['public', 'private', 'shield'].includes(review.destinationDomain ?? ''))) ||
    (review.sourceNetworkFee !== undefined &&
      (!/^\d+$/.test(review.sourceNetworkFee.raw) ||
        typeof review.sourceNetworkFee.symbol !== 'string' ||
        !Number.isSafeInteger(review.sourceNetworkFee.decimals) ||
        (review.sourceNetworkFee.storageReserveRaw !== undefined &&
          !/^\d+$/.test(review.sourceNetworkFee.storageReserveRaw)) ||
        (review.sourceNetworkFee.storageFeeRaw !== undefined &&
          !/^\d+$/.test(review.sourceNetworkFee.storageFeeRaw)) ||
        (review.sourceNetworkFee.attachedDepositsRaw !== undefined &&
          !/^\d+$/.test(review.sourceNetworkFee.attachedDepositsRaw)))) ||
    (review.sourceEvmFee !== undefined &&
      (!isRecord(review.sourceEvmFee) ||
        !/^\d+$/.test(review.sourceEvmFee.gasLimit) ||
        (review.sourceEvmFee.transactionType === 'legacy'
          ? !/^\d+$/.test(review.sourceEvmFee.gasPriceWei ?? '')
          : review.sourceEvmFee.transactionType === 'eip1559'
            ? !/^\d+$/.test(review.sourceEvmFee.maxFeePerGasWei ?? '') ||
              !/^\d+$/.test(review.sourceEvmFee.maxPriorityFeePerGasWei ?? '')
            : true)))
  ) {
    throw new Error('Confidential funding review is invalid')
  }
  return Object.freeze(review)
}

function parsePlan(value: unknown): ConfidentialFundingPlan {
  if (!isRecord(value) || !Array.isArray(value.withdraws)) {
    throw new Error('Confidential funding status is invalid')
  }
  const plan = value as unknown as ConfidentialFundingPlan
  if (
    typeof plan.planId !== 'string' ||
    typeof plan.transactionId !== 'string' ||
    !PHASES.has(plan.phase) ||
    !/^\d+$/.test(plan.expectedOutputRaw) ||
    (plan.operation !== undefined &&
      !['deposit', 'withdraw', 'cluster', 'swap', 'confidential-transfer'].includes(
        plan.operation
      )) ||
    (plan.externalRecipient !== undefined &&
      (plan.operation !== 'withdraw' ||
        plan.destinationDomain !== 'public' ||
        typeof plan.externalRecipient !== 'string' ||
        /^0x0{40}$/i.test(plan.externalRecipient) ||
        !matchesExternalRecipient(
          plan.externalRecipient,
          plan.destination.address,
          plan.network,
          plan.purpose
        ))) ||
    (plan.purpose !== undefined &&
      (!CONFIDENTIAL_FUNDING_PURPOSES.includes(plan.purpose) ||
        plan.operation !== 'withdraw' ||
        plan.sourceDomain !== 'shield' ||
        plan.destinationDomain !== 'public' ||
        plan.externalRecipient === undefined)) ||
    (plan.batchSubmissionAttemptedAt !== undefined &&
      (!Number.isSafeInteger(plan.batchSubmissionAttemptedAt) ||
        plan.batchSubmissionAttemptedAt <= 0)) ||
    (plan.operation === 'deposit'
      ? plan.withdraws.length !== 0
      : plan.operation === 'withdraw' ||
          plan.operation === 'swap' ||
          plan.operation === 'confidential-transfer'
        ? plan.withdraws.length !== 1
        : plan.withdraws.length < 2 || plan.withdraws.length > 5) ||
    (plan.operation === 'swap' &&
      (plan.sourceDomain !== 'shield' ||
        plan.destinationDomain !== 'shield' ||
        plan.requiresDeposit ||
        !plan.swapQuote)) ||
    (plan.purpose === 'native-zec-swap' &&
      (!plan.swapQuote || plan.swapQuote.quoteRequest.dry !== false)) ||
    (plan.operation !== undefined &&
      (!['public', 'private', 'shield'].includes(plan.sourceDomain ?? '') ||
        !['public', 'private', 'shield'].includes(plan.destinationDomain ?? ''))) ||
    plan.withdraws.some(
      (row, index) =>
        !isRecord(row) ||
        row.sequence !== index ||
        typeof row.status !== 'string' ||
        !/^\d+$/.test(row.amountRaw) ||
        (row.scheduledAt !== undefined &&
          (!Number.isSafeInteger(row.scheduledAt) || row.scheduledAt <= 0))
    )
  ) {
    throw new Error('Confidential funding status is invalid')
  }
  return Object.freeze(plan)
}

function parseExternalDeposit(value: unknown): ExternalShieldDeposit {
  if (
    !isRecord(value) ||
    !isRecord(value.source) ||
    value.schemaVersion !== 1 ||
    (value.amountMode !== undefined && value.amountMode !== 'minimum') ||
    typeof value.depositId !== 'string' ||
    value.transactionId !== `tx:confidential-external:${value.depositId}` ||
    (value.network !== 'mainnet' && value.network !== 'testnet') ||
    typeof value.keyDomainId !== 'string' ||
    typeof value.accountId !== 'string' ||
    typeof value.source.chainId !== 'string' ||
    typeof value.source.chainName !== 'string' ||
    typeof value.source.assetId !== 'string' ||
    typeof value.source.protocolAssetId !== 'string' ||
    !/^[1-9]\d*$/.test(String(value.source.amountRaw)) ||
    (value.amountMode !== undefined && value.amountMode !== 'minimum') ||
    typeof value.destinationAssetId !== 'string' ||
    typeof value.sourceSymbol !== 'string' ||
    !Number.isSafeInteger(value.sourceDecimals) ||
    typeof value.signerId !== 'string' ||
    typeof value.depositAddress !== 'string' ||
    !value.depositAddress ||
    (value.depositMemo !== undefined && typeof value.depositMemo !== 'string') ||
    typeof value.refundAddress !== 'string' ||
    value.amountRaw !== value.source.amountRaw ||
    !/^\d+$/.test(String(value.expectedOutputRaw)) ||
    !/^\d+$/.test(String(value.minimumOutputRaw)) ||
    (value.settledOutputRaw !== undefined && !/^[1-9]\d*$/.test(String(value.settledOutputRaw))) ||
    (value.depositedAmountRaw !== undefined && !/^\d+$/.test(String(value.depositedAmountRaw))) ||
    (value.providerStatus !== undefined && typeof value.providerStatus !== 'string') ||
    (value.balanceRefreshedAt !== undefined && !Number.isSafeInteger(value.balanceRefreshedAt)) ||
    !Number.isSafeInteger(value.slippageBps) ||
    !Number.isSafeInteger(value.expiresAt) ||
    !['awaiting-payment', 'processing', 'ready', 'refunded', 'failed'].includes(
      String(value.phase)
    ) ||
    !Number.isSafeInteger(value.createdAt) ||
    !Number.isSafeInteger(value.updatedAt)
  ) {
    throw new Error('External Shield deposit response is invalid')
  }
  const { quote, ...view } = value
  const minimumInputRaw = isRecord(quote) && isRecord(quote.quote) ? quote.quote.minAmountIn : null
  const quoteAppFeeBps =
    isRecord(quote) && isRecord(quote.quoteRequest)
      ? confidentialQuoteAppFeeBps({ quoteRequest: quote.quoteRequest })
      : 0
  return Object.freeze({
    ...view,
    ...(quoteAppFeeBps > 0 ? { quoteAppFeeBps } : {}),
    ...(value.amountMode === 'minimum' &&
    typeof minimumInputRaw === 'string' &&
    /^[1-9]\d{0,77}$/.test(minimumInputRaw)
      ? { minimumInputRaw }
      : {})
  }) as ExternalShieldDeposit
}

export function createConfidentialFundingClient(
  send: RuntimeMessenger = message => chrome.runtime.sendMessage(message)
) {
  const previewSourceNetworkFee = async (request: PrepareConfidentialFundingRequest) =>
    parseClusterNetworkFee(
      unwrap(await send({ type: 'PREVIEW_CONFIDENTIAL_FUNDING', request, clusterFeeOnly: true }))
    )
  return Object.freeze({
    preview: async (
      request: PrepareConfidentialFundingRequest
    ): Promise<ConfidentialFundingPreview> =>
      parsePreview(unwrap(await send({ type: 'PREVIEW_CONFIDENTIAL_FUNDING', request }))),
    previewClusterNetworkFee: previewSourceNetworkFee,
    previewSourceNetworkFee,
    prepare: async (
      request: PrepareConfidentialFundingRequest
    ): Promise<ConfidentialFundingReview> => {
      const value = unwrap(await send({ type: 'PREPARE_CONFIDENTIAL_FUNDING', request }))
      try {
        return parseReview(value)
      } catch (error) {
        const planId = cancellablePreparedPlanId(value)
        // The plan is already stored. A rejected review must not keep its balance reserved.
        if (planId)
          await send({ type: 'CANCEL_CONFIDENTIAL_FUNDING', planId }).catch(() => undefined)
        throw error
      }
    },
    confirm: async (planId: string, payloadFingerprint: string): Promise<ConfidentialFundingPlan> =>
      parsePlan(
        unwrap(
          await send({
            type: 'CONFIRM_CONFIDENTIAL_FUNDING',
            planId,
            payloadFingerprint
          })
        )
      ),
    get: async (planId: string): Promise<ConfidentialFundingPlan> =>
      parsePlan(unwrap(await send({ type: 'GET_CONFIDENTIAL_FUNDING', planId }))),
    checkSubmission: async (planId: string): Promise<ConfidentialFundingPlan> =>
      parsePlan(unwrap(await send({ type: 'CHECK_CONFIDENTIAL_FUNDING_SUBMISSION', planId }))),
    ensureDepositOrderStatus: async (planId: string): Promise<ConfidentialFundingPlan> =>
      parsePlan(unwrap(await send({ type: 'ENSURE_CONFIDENTIAL_DEPOSIT_ORDER_STATUS', planId }))),
    cancel: async (planId: string): Promise<void> => {
      unwrap(await send({ type: 'CANCEL_CONFIDENTIAL_FUNDING', planId }))
    }
  })
}

export function createExternalShieldDepositClient(
  send: RuntimeMessenger = message => chrome.runtime.sendMessage(message)
) {
  return Object.freeze({
    create: async (request: CreateExternalShieldDepositInput): Promise<ExternalShieldDeposit> =>
      parseExternalDeposit(unwrap(await send({ type: 'CREATE_EXTERNAL_SHIELD_DEPOSIT', request }))),
    get: async (depositId: string): Promise<ExternalShieldDeposit> =>
      parseExternalDeposit(unwrap(await send({ type: 'GET_EXTERNAL_SHIELD_DEPOSIT', depositId }))),
    list: async (scope: ExternalShieldDepositScope): Promise<readonly ExternalShieldDeposit[]> => {
      const result = unwrap(await send({ type: 'LIST_EXTERNAL_SHIELD_DEPOSITS', scope }))
      if (!Array.isArray(result)) throw new Error('External Shield deposit history is unavailable')
      return Object.freeze(result.map(parseExternalDeposit))
    },
    refresh: async (depositId: string, force = true): Promise<ExternalShieldDeposit> =>
      parseExternalDeposit(
        unwrap(await send({ type: 'REFRESH_EXTERNAL_SHIELD_DEPOSIT', depositId, force }))
      )
  })
}

export const externalShieldDepositClient = createExternalShieldDepositClient()

export const confidentialFundingClient = createConfidentialFundingClient()

export async function previewStationShieldMove(
  request: PrepareConfidentialFundingRequest,
  estimates: {
    readonly selected: 'cluster' | 'deposit' | 'direct'
    readonly cluster: { readonly expiresAt: number } | null
    readonly deposit: { readonly expiresAt: number } | null
    readonly direct: { readonly expiresAt: number } | null
  },
  isCurrent: () => boolean
) {
  const sourceNetworkFee = await confidentialFundingClient.previewSourceNetworkFee({
    ...request,
    stationPaysGas: true
  })
  if (!isCurrent()) return null
  const estimate = estimates[estimates.selected]
  if (!sourceNetworkFee || !estimate) return null
  const sourceAmountRaw = request.source.amountRaw
  if (request.operation === 'deposit') {
    return {
      sourceAmountRaw,
      sourceNetworkFee,
      expectedOutputRaw: sourceAmountRaw,
      minimumOutputRaw: sourceAmountRaw,
      expiresAt: (estimates.deposit ?? estimate).expiresAt
    }
  }
  const preview = await confidentialFundingClient.preview(request)
  if (!isCurrent()) return null
  return {
    sourceAmountRaw,
    sourceNetworkFee,
    expectedOutputRaw: preview.amountOutRaw,
    minimumOutputRaw: preview.minimumOutputRaw,
    expiresAt: preview.expiresAt,
    ...(preview.timeEstimateSeconds === undefined
      ? {}
      : { quoteTimeEstimateSeconds: preview.timeEstimateSeconds }),
    ...(preview.appFeeBps === undefined ? {} : { quoteAppFeeBps: preview.appFeeBps })
  }
}

export async function previewReviewedConfidentialDepositFeeTiers(
  review: ConfidentialFundingReview,
  assetId: string,
  reviewedTier?: NetworkFeeTier,
  stationPaysGas = false
): Promise<NetworkFeePreviews> {
  const { depositAddress, sourceAmountRaw, sourceNetworkFee, sourceDomain } = review
  if (
    !depositAddress ||
    !sourceNetworkFee ||
    (sourceDomain !== 'public' && sourceDomain !== 'private')
  ) {
    return {}
  }
  const executionMode = sourceDomain === 'public' ? 'main' : 'private'
  const estimate = await getChainAdapter('evm').transaction.estimateFee(
    { assetId, recipient: depositAddress, amountRaw: sourceAmountRaw },
    {
      executionMode,
      feeTier: reviewedTier ?? 'low',
      ...(stationPaysGas ? { stationPaysGas: true } : {})
    }
  )
  return getEvmFeeTierPreviews(estimate, sourceNetworkFee, reviewedTier)
}

export async function previewClusterNetworkFeeTiers(
  request: PrepareConfidentialFundingRequest,
  reviewedTier?: NetworkFeeTier
): Promise<NetworkFeePreviews> {
  const previews: NetworkFeePreviews = {}
  await Promise.allSettled(
    NETWORK_FEE_TIERS.filter(tier => tier !== reviewedTier).map(async tier => {
      const fee = await confidentialFundingClient.previewClusterNetworkFee({
        ...request,
        feeSelection: { kind: 'tier', tier }
      })
      if (fee)
        previews[tier] = {
          amount: formatBaseUnitAmount(fee.raw, fee.decimals),
          symbol: formatShieldSymbol(fee.symbol),
          approximate: true
        }
    })
  )
  return previews
}

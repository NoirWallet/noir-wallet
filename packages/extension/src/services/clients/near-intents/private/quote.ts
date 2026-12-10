import { parseNearAccountId } from '@/core/chains/near/identifiers'
import type { ConfidentialQuote } from '@/core/services/confidential-funding'
import type { IntentsAppFee } from '../types'
import {
  NOIR_PUBLIC_CONFIDENTIAL_TRANSFER_APP_FEES,
  NOIR_RECEIVE_REFERRAL,
  NOIR_SEND_REFERRAL,
  NOIR_SWAP_APP_FEES,
  NOIR_SWAP_REFERRAL
} from '../constants'
import { isNoirPublicConfidentialTransferReferral } from '../validate'
import {
  assertConfidentialQuoteBinding,
  assertFlexibleExternalDepositQuoteBinding
} from '@/core/services/confidential-funding'
import {
  isNearChainConfidentialProtocolAsset,
  NEAR_CONFIDENTIAL_DEPOSIT_MODE,
  normalizeNearConfidentialQuote
} from '@/services/shield/providers/near-confidential/quote'
import type { OneClickViewer } from '../types'
import { createOneClickOrder } from '../order'
import {
  createOneClickQuoteRequest,
  matchesOneClickQuoteViewer,
  requestOneClickQuote
} from '@/services/swap/quote/one-click'
import type { OneClickQuoteOptions, OneClickQuoteRequest } from '@/services/swap/types'
import { isAddress } from 'viem'
import { MAX_CONFIDENTIAL_PROVIDER_FEE_BPS } from './constants'
import {
  ConfidentialFundingApiError,
  isRecord,
  optionalString,
  positiveRaw,
  requestJson,
  requireSwapToken,
  swapUrl
} from './api'
import { optionalDepositMemo } from './status'
import type {
  ConfidentialExactOutputQuote,
  ConfidentialFundingContext,
  ConfidentialQuoteInput
} from './types'

function parseClusterAppFees(value: unknown): readonly IntentsAppFee[] {
  if (!isRecord(value)) throw new Error('Cluster app fee config is invalid')
  const fees: IntentsAppFee[] = []
  for (const [rateKey, recipientKey] of [
    ['confidentialAppFeeBps', 'confidentialAppFeeRecipient'],
    ['confidentialPlatformFeeBps', 'confidentialPlatformFeeRecipient']
  ] as const) {
    const fee = value[rateKey]
    if (typeof fee !== 'number' || !Number.isInteger(fee) || fee < 0 || fee > 10_000) {
      throw new Error('Cluster app fee rate is invalid')
    }
    if (fee > 0) {
      fees.push({
        recipient: parseNearAccountId(value[recipientKey], 'Cluster app fee recipient'),
        fee
      })
    }
  }
  if (fees.reduce((sum, entry) => sum + entry.fee, 0) > 10_000) {
    throw new Error('Cluster app fee total is invalid')
  }
  return fees
}

export function readConfidentialQuoteAppFees(
  quote: ConfidentialQuote | undefined
): readonly IntentsAppFee[] {
  const value = quote?.quoteRequest.appFees
  if (value === undefined) return []
  if (!Array.isArray(value)) throw new Error('Confidential quote app fees are invalid')
  return value.map(entry => {
    if (
      !isRecord(entry) ||
      typeof entry.fee !== 'number' ||
      !Number.isInteger(entry.fee) ||
      entry.fee < 0 ||
      entry.fee > 10_000
    ) {
      throw new Error('Confidential quote app fees are invalid')
    }
    return {
      recipient: parseNearAccountId(entry.recipient, 'Confidential quote app fee recipient'),
      fee: entry.fee as number
    }
  })
}

/**
 * 1Click charges quoteRequest app fees in integer raw units (bps / 10_000).
 * A positive fee that truncates to 0 is later rejected with business code 2002.
 * amountOut staying equal to amountIn is the same outcome from the provider.
 */
export function confidentialQuoteAppFeeUnrepresentable(quote: ConfidentialQuote): boolean {
  const feeBps = readConfidentialQuoteAppFees(quote).reduce((sum, fee) => sum + fee.fee, 0)
  if (feeBps <= 0) return false
  if (feeBps > 10_000) throw new Error('Confidential quote app fees are invalid')
  const amountIn = quote.quote.amountIn
  const amountOut = quote.quote.amountOut
  if (!/^(0|[1-9]\d*)$/.test(amountIn) || !/^(0|[1-9]\d*)$/.test(amountOut)) {
    throw new Error('Confidential quote amount is invalid')
  }
  if ((BigInt(amountIn) * BigInt(feeBps)) / 10_000n === 0n) return true
  return BigInt(amountOut) === BigInt(amountIn)
}

function assertQuoteAppFees(
  quote: ConfidentialQuote,
  expected: readonly IntentsAppFee[],
  providerFees: readonly IntentsAppFee[]
): void {
  const actual = readConfidentialQuoteAppFees(quote)
  const allExpected = [...expected, ...providerFees]
  if (
    allExpected.reduce((sum, fee) => sum + fee.fee, 0) > 10_000 ||
    actual.length !== allExpected.length ||
    actual.some(
      (entry, index) =>
        entry.recipient !== allExpected[index]?.recipient || entry.fee !== allExpected[index]?.fee
    )
  ) {
    throw new Error('Confidential quote app fees do not match the request')
  }
}

export function parseQuote(
  value: unknown,
  viewer: OneClickViewer | null = null
): ConfidentialQuote {
  if (!isRecord(value) || !isRecord(value.quote) || !isRecord(value.quoteRequest)) {
    throw new Error('Confidential quote response is invalid')
  }
  const quote = value.quote
  const deadline =
    optionalString(quote, 'deadline') ??
    optionalString(quote, 'timeWhenInactive') ??
    optionalString(value.quoteRequest, 'deadline')
  if (!deadline || !Number.isFinite(Date.parse(deadline))) {
    throw new Error('Confidential quote deadline is invalid')
  }
  const depositMemo = optionalDepositMemo(quote)
  const depositAddress = typeof quote.depositAddress === 'string' ? quote.depositAddress : ''
  if (!matchesOneClickQuoteViewer(value.quoteRequest, viewer)) {
    throw new Error('Confidential quote has an unexpected status viewer')
  }
  const withdrawFee = optionalRawAmount(quote.withdrawFee)
  const refundFee = optionalRawAmount(quote.refundFee)
  return Object.freeze({
    correlationId: requiredCorrelation(value),
    ...(viewer && depositAddress
      ? { oneClickOrder: createOneClickOrder(depositAddress, depositMemo, viewer) }
      : {}),
    quoteRequest: Object.freeze({ ...value.quoteRequest }),
    quote: Object.freeze({
      amountIn: positiveRaw(quote.amountIn, 'Confidential input amount'),
      ...(quote.minAmountIn !== undefined
        ? { minAmountIn: positiveRaw(quote.minAmountIn, 'Confidential minimum input') }
        : {}),
      amountOut: positiveRaw(quote.amountOut, 'Confidential output amount'),
      minAmountOut: positiveRaw(
        quote.minAmountOut ?? quote.amountOut,
        'Confidential minimum output'
      ),
      depositAddress,
      ...(depositMemo ? { depositMemo } : {}),
      deadline,
      ...(withdrawFee ? { withdrawFee } : {}),
      ...(refundFee ? { refundFee } : {}),
      ...(typeof quote.timeEstimate === 'number' &&
      Number.isFinite(quote.timeEstimate) &&
      quote.timeEstimate >= 0
        ? { timeEstimate: quote.timeEstimate }
        : {})
    })
  })
}

function optionalRawAmount(value: unknown): string | undefined {
  return typeof value === 'string' && /^\d+$/.test(value) ? value : undefined
}

const BRIDGE_MINIMUM_AMOUNT = /amount is too low for bridge,?\s*try at least (0|[1-9][0-9]*)\b/i

function reportedBridgeMinimum(error: unknown): string | undefined {
  return error instanceof ConfidentialFundingApiError && error.status === 400
    ? error.message.match(BRIDGE_MINIMUM_AMOUNT)?.[1]
    : undefined
}

/** Quote probe when the bridge reports a zero floor. One tenth of a token, not a deposit minimum. */
function zeroFloorProbeRaw(decimals: number): string | undefined {
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) return undefined
  if (decimals === 0) return '1'
  return (10n ** BigInt(decimals - 1)).toString()
}

function bufferedFlexibleDepositAmount(minimumRaw: string): string {
  if (minimumRaw.length > 78) throw new Error('Confidential minimum input is invalid')
  const minimum = BigInt(minimumRaw)
  const amountRaw = (minimum + (minimum + 9n) / 10n).toString()
  if (amountRaw.length > 78) throw new Error('Confidential input amount is invalid')
  return amountRaw
}

function requiredCorrelation(value: Record<string, unknown>): string {
  const correlationId = value.correlationId
  if (typeof correlationId !== 'string' || !correlationId.trim()) {
    throw new Error('Confidential correlation ID is missing')
  }
  return correlationId.trim()
}

async function requestQuoteWithFees(
  context: ConfidentialFundingContext,
  request: OneClickQuoteRequest,
  appFees: readonly IntentsAppFee[],
  providerFees: readonly IntentsAppFee[],
  options: OneClickQuoteOptions
): Promise<ConfidentialQuote> {
  if (appFees.some(appFee => providerFees.some(fee => fee.recipient === appFee.recipient))) {
    throw new Error('Confidential provider fee quote already includes the wallet fee recipient')
  }
  const quote = parseQuote(
    await requestOneClickQuote(
      context.config.oneClickApiUrl,
      { ...request, ...(appFees.length > 0 ? { appFees } : {}) },
      requestJson,
      options
    ),
    options.viewer
  )
  assertQuoteAppFees(quote, appFees, providerFees)
  return quote
}

async function quoteProviderFees(
  context: ConfidentialFundingContext,
  request: OneClickQuoteRequest,
  signal?: AbortSignal
) {
  const baseline = { ...request, dry: true }
  const quote = parseQuote(
    await requestOneClickQuote(context.config.oneClickApiUrl, baseline, requestJson, {
      viewer: null,
      signal
    })
  )
  const fees = readConfidentialQuoteAppFees(quote)
  if (
    Object.entries(baseline).some(([key, expected]) => quote.quoteRequest[key] !== expected) ||
    fees.length > 1 ||
    fees.some(fee => fee.fee > MAX_CONFIDENTIAL_PROVIDER_FEE_BPS)
  ) {
    throw new Error('Confidential provider fee quote is invalid')
  }
  return { quote, fees }
}

export async function quote(
  context: ConfidentialFundingContext,
  input: ConfidentialQuoteInput,
  signal?: AbortSignal
): Promise<ConfidentialQuote> {
  const isWithdrawal =
    input.depositType === 'CONFIDENTIAL_INTENTS' && input.recipientType === 'DESTINATION_CHAIN'
  const isClusterWithdrawal = input.settlement === 'cluster'
  const isDeposit =
    input.depositType === 'ORIGIN_CHAIN' && input.recipientType === 'CONFIDENTIAL_INTENTS'
  const isOnchainRoute =
    input.depositType === 'ORIGIN_CHAIN' &&
    input.refundType === 'ORIGIN_CHAIN' &&
    input.recipientType === 'DESTINATION_CHAIN'
  const isPublicTransfer =
    isOnchainRoute && isNoirPublicConfidentialTransferReferral(input.referral)
  const isOnchainTransfer = input.settlement === 'onchain-transfer'
  const isPrivateWithdrawal =
    input.settlement === 'private-withdrawal' &&
    input.referral === NOIR_SWAP_REFERRAL &&
    input.depositType === 'ORIGIN_CHAIN' &&
    input.refundType === 'CONFIDENTIAL_INTENTS' &&
    input.recipientType === 'DESTINATION_CHAIN' &&
    input.refundTo === undefined &&
    isAddress(input.signerId) &&
    !/^0x0{40}$/i.test(input.signerId)
  const isInternalSwap =
    input.depositType === 'CONFIDENTIAL_INTENTS' &&
    input.refundType === 'CONFIDENTIAL_INTENTS' &&
    input.recipientType === 'CONFIDENTIAL_INTENTS' &&
    input.recipient.toLowerCase() === input.signerId.toLowerCase() &&
    input.refundTo === undefined &&
    input.originAsset !== input.destinationAsset
  const isConfidentialAccountTransfer =
    input.depositType === 'CONFIDENTIAL_INTENTS' &&
    input.refundType === 'CONFIDENTIAL_INTENTS' &&
    input.recipientType === 'CONFIDENTIAL_INTENTS' &&
    input.recipient.toLowerCase() !== input.signerId.toLowerCase() &&
    input.refundTo === undefined
  if (
    (isClusterWithdrawal && !isWithdrawal) ||
    (isOnchainTransfer && (!isOnchainRoute || input.referral !== NOIR_SWAP_REFERRAL)) ||
    (input.settlement === 'private-withdrawal' && !isPrivateWithdrawal) ||
    (!isWithdrawal &&
      !isDeposit &&
      !isInternalSwap &&
      !isConfidentialAccountTransfer &&
      !isPublicTransfer &&
      !isOnchainTransfer &&
      !isPrivateWithdrawal)
  ) {
    throw new Error('Confidential quote route is invalid')
  }
  const normalized = normalizeNearConfidentialQuote(input)
  const nearSource = isNearChainConfidentialProtocolAsset(normalized.originAsset)
  const request = createOneClickQuoteRequest({
    dry: normalized.dry,
    swapType: 'EXACT_INPUT',
    slippageTolerance: normalized.slippageBps,
    originAsset: normalized.originAsset,
    depositType: normalized.depositType,
    destinationAsset: normalized.destinationAsset,
    amount: normalized.amountRaw,
    refundTo: normalized.refundTo ?? normalized.signerId,
    refundType: normalized.refundType,
    recipient: normalized.recipient,
    recipientType: normalized.recipientType,
    ...(nearSource ? { depositMode: NEAR_CONFIDENTIAL_DEPOSIT_MODE } : {}),
    referral: normalized.referral,
    confidentiality: 'basic'
  })
  const appFees = isClusterWithdrawal
    ? await context.loadClusterAppFees(async () =>
        parseClusterAppFees(
          await requestJson(
            swapUrl(context, '/api/swap/confidential-app-fee'),
            {},
            requireSwapToken(context)
          )
        )
      )
    : isOnchainTransfer || isPrivateWithdrawal
      ? []
      : isInternalSwap
        ? NOIR_SWAP_APP_FEES
        : NOIR_PUBLIC_CONFIDENTIAL_TRANSFER_APP_FEES
  let providerFees: readonly IntentsAppFee[] = []
  if (!isClusterWithdrawal) {
    const { quote: baseline, fees } = await quoteProviderFees(context, request, signal)
    assertConfidentialQuoteBinding(baseline, normalized)
    if (nearSource && baseline.quote.depositMemo) {
      throw new Error('NEAR Shield quote must not include a memo')
    }
    providerFees = fees
    if (input.dry && appFees.length === 0) return baseline
  }
  const explicitViewer = input.dry ? undefined : input.viewer
  const viewer =
    input.dry || explicitViewer === null
      ? null
      : (explicitViewer ??
        (input.refundType === 'CONFIDENTIAL_INTENTS' && !nearSource
          ? ({
              chainFamily: 'evm',
              walletAddress: input.signerId,
              signingMode: 'public'
            } as const)
          : null))
  const priced = await requestQuoteWithFees(context, request, appFees, providerFees, {
    viewer,
    signal
  })
  if (Object.entries(request).some(([key, value]) => priced.quoteRequest[key] !== value)) {
    throw new Error('Confidential quote does not match the requested funding route')
  }
  assertQuoteAppFees(priced, appFees, providerFees)
  if (nearSource && priced.quote.depositMemo) {
    throw new Error('NEAR Shield quote must not include a memo')
  }
  assertConfidentialQuoteBinding(priced, normalized)
  return priced
}

export async function quoteFlexibleDeposit(
  context: ConfidentialFundingContext,
  input: {
    readonly originAsset: string
    readonly signerId: string
    readonly refundTo: string
    readonly slippageBps: number
    readonly viewer: OneClickViewer
    readonly decimals: number
  }
): Promise<ConfidentialQuote> {
  const normalized = normalizeNearConfidentialQuote({
    originAsset: input.originAsset,
    recipient: input.signerId,
    refundTo: input.refundTo,
    recipientType: 'CONFIDENTIAL_INTENTS',
    refundType: 'ORIGIN_CHAIN'
  })
  const nearSource = isNearChainConfidentialProtocolAsset(normalized.originAsset)
  const request = createOneClickQuoteRequest({
    dry: true,
    swapType: 'FLEX_INPUT',
    slippageTolerance: input.slippageBps,
    originAsset: normalized.originAsset,
    depositType: 'ORIGIN_CHAIN',
    destinationAsset: input.originAsset,
    amount: '1',
    refundTo: normalized.refundTo ?? input.refundTo,
    refundType: 'ORIGIN_CHAIN',
    recipient: normalized.recipient,
    recipientType: 'CONFIDENTIAL_INTENTS',
    ...(nearSource ? { depositMode: NEAR_CONFIDENTIAL_DEPOSIT_MODE } : {}),
    referral: NOIR_RECEIVE_REFERRAL,
    confidentiality: 'basic'
  })
  const binding = {
    originAsset: input.originAsset,
    destinationAsset: input.originAsset,
    amountRaw: request.amount,
    signerId: input.signerId,
    refundTo: input.refundTo,
    recipient: input.signerId,
    depositType: 'ORIGIN_CHAIN' as const,
    refundType: 'ORIGIN_CHAIN' as const,
    recipientType: 'CONFIDENTIAL_INTENTS' as const,
    slippageBps: input.slippageBps
  }
  let minimumInputRaw: string
  let usedZeroFloorProbe = false
  try {
    const quoted = parseQuote(
      await requestOneClickQuote(context.config.oneClickApiUrl, request, requestJson, {
        viewer: null
      })
    )
    assertFlexibleExternalDepositQuoteBinding(quoted, binding, Date.now(), true)
    if (nearSource && quoted.quote.depositMemo) {
      throw new Error('NEAR Shield quote must not include a memo')
    }
    minimumInputRaw = quoted.quote.minAmountIn!
  } catch (error) {
    const reported = reportedBridgeMinimum(error)
    const minimum = reported === '0' ? zeroFloorProbeRaw(input.decimals) : reported
    if (!minimum || minimum.length > 78 || BigInt(minimum) <= BigInt(request.amount)) throw error
    usedZeroFloorProbe = reported === '0'
    minimumInputRaw = minimum
  }
  const quoteAtFloor = async (floorRaw: string): Promise<ConfidentialQuote> => {
    const amountRaw = bufferedFlexibleDepositAmount(floorRaw)
    const pricedRequest = { ...request, dry: false, amount: amountRaw }
    const pricedBinding = { ...binding, amountRaw }
    const baseline = await quoteProviderFees(context, pricedRequest)
    assertFlexibleExternalDepositQuoteBinding(baseline.quote, pricedBinding, Date.now(), true)
    const priced = await requestQuoteWithFees(
      context,
      pricedRequest,
      NOIR_PUBLIC_CONFIDENTIAL_TRANSFER_APP_FEES,
      baseline.fees,
      { viewer: input.viewer }
    )
    assertFlexibleExternalDepositQuoteBinding(priced, pricedBinding)
    if (nearSource && priced.quote.depositMemo) {
      throw new Error('NEAR Shield quote must not include a memo')
    }
    return priced
  }
  try {
    return await quoteAtFloor(minimumInputRaw)
  } catch (error) {
    if (!usedZeroFloorProbe) throw error
    const reported = reportedBridgeMinimum(error)
    if (
      !reported ||
      reported === '0' ||
      reported.length > 78 ||
      BigInt(reported) <= BigInt(minimumInputRaw)
    ) {
      throw error
    }
    return quoteAtFloor(reported)
  }
}

export async function quoteExactOutput(
  context: ConfidentialFundingContext,
  input: {
    readonly asset: string
    readonly amountOutRaw: string
    readonly sender: string
    readonly recipient: string
    readonly slippageBps: number
    readonly viewer: OneClickViewer
  }
): Promise<ConfidentialExactOutputQuote> {
  const request = createOneClickQuoteRequest({
    dry: false,
    swapType: 'EXACT_OUTPUT',
    slippageTolerance: input.slippageBps,
    originAsset: input.asset,
    depositType: 'ORIGIN_CHAIN',
    destinationAsset: input.asset,
    amount: positiveRaw(input.amountOutRaw, 'Confidential target amount'),
    refundTo: input.sender,
    refundType: 'ORIGIN_CHAIN',
    recipient: input.recipient,
    recipientType: 'DESTINATION_CHAIN',
    referral: NOIR_SEND_REFERRAL,
    confidentiality: 'basic'
  })
  const { fees: providerFees } = await quoteProviderFees(context, request)
  const value = await requestOneClickQuote(context.config.oneClickApiUrl, request, requestJson, {
    viewer: input.viewer
  })
  const quoted = parseQuote(value, input.viewer)
  const rawQuote = isRecord(value) && isRecord(value.quote) ? value.quote : null
  const minimumInputRaw = positiveRaw(rawQuote?.minAmountIn, 'Confidential minimum input')
  const expirationValues = [
    rawQuote?.deadline,
    rawQuote?.timeWhenInactive,
    quoted.quoteRequest.deadline
  ].filter(value => value !== undefined && value !== null)
  const expirations = expirationValues.map(value =>
    typeof value === 'string' ? Date.parse(value) : Number.NaN
  )
  const expiresAt = Math.min(...expirations)
  if (
    Object.entries(request).some(([key, expected]) => {
      const actual = quoted.quoteRequest[key]
      return key === 'recipient' || key === 'refundTo'
        ? typeof actual !== 'string' ||
            !isAddress(actual) ||
            actual.toLowerCase() !== String(expected).toLowerCase()
        : actual !== expected
    }) ||
    quoted.quote.amountOut !== input.amountOutRaw ||
    quoted.quote.minAmountOut !== input.amountOutRaw ||
    BigInt(minimumInputRaw) > BigInt(quoted.quote.amountIn) ||
    !isAddress(quoted.quote.depositAddress) ||
    /^0x0{40}$/i.test(quoted.quote.depositAddress) ||
    expirations.length === 0 ||
    expirations.some(value => !Number.isSafeInteger(value)) ||
    expiresAt <= Date.now()
  ) {
    throw new Error('Confidential exact-output quote does not match the requested transfer')
  }
  assertQuoteAppFees(quoted, [], providerFees)
  return Object.freeze({ ...quoted, minimumInputRaw, expiresAt })
}

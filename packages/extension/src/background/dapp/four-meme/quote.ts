import { RHEA_API_URL } from '@/config/intents'
import { ShieldProviderError } from '@/core/dapp/shield-provider'
import { useAccountDataStore } from '@/store/account-data-store'
import { useWalletStore } from '@/store/wallet-store'
import { backgroundZcashWalletRuntime } from '../../chains/zcash/zcash-wallet-runtime'
import { createFourMemeBscRpc, fourMemeTokenAmountRaw, readFourMemeZecBalance } from './bsc'
import { fourMemeBuildDigest, type FourMemeDigestBuild } from './digest'
import type { FourMemeBuild } from './execute'
import {
  fourMemeMcaPaymentRaw,
  readFourMemeMcaAccountId,
  readFourMemeMcaCreateFee,
  readFourMemeMcaNearValue
} from './mca-lookup'
import { fourMemeMcaSetupPreviewMessage, quoteFourMemeMcaSetupPayment } from './one-click'
import { FOUR_MEME_BSC_ZEC, FOUR_MEME_BSC_ZEC_DECIMALS } from './origin'
import type { FourMemeParams, FourMemeScope } from './params'
import { resolveFourMemePayerAccount } from './payer'
import { assertFourMemePrivacyRoute } from './privacy'
import { postFourMemeRheaJson } from './rhea'
import { getFourMemeReceivingAddress, readShieldedAddress } from './shield'
import type { FourMemeDirection } from './store'
import { formatFourMemeUnits, fourMemeDecimalToRaw, parseFourMemeUnits } from './units'

const FOUR_MEME_ZCASH_CHAIN = 'zcash'
const FOUR_MEME_ZCASH_DECIMALS = 8
const FOUR_MEME_SLIPPAGE_BPS = 50
const FOUR_MEME_BNB_DECIMALS = 18
const FOUR_MEME_MCA_FEE_DECIMALS = 8
const FOUR_MEME_REVIEW_TTL_MS = 180_000
const QUOTE_URL = `${RHEA_API_URL}/crosschain/swap/quote`
const SWAP_URL = `${RHEA_API_URL}/crosschain/swap/swap`

export interface FourMemeQuote {
  readonly quoteId: string
  readonly amount: string
  readonly estimatedReceived: string
  readonly estimatedTime: string
  readonly totalFee: string
  readonly requiresGasBootstrap: boolean
  readonly requiresMcaSetup: boolean
  readonly mcaSetupFeeZec?: string
  readonly mcaSetupFeeBnb?: string
  readonly payerAddress?: string
  readonly mode: 'privacy'
  readonly expiresAt: number
}

export interface FourMemeReview {
  readonly estimatedReceived: string
  readonly estimatedTime: string
  readonly totalFee: string
  readonly requiresMcaSetup: boolean
  readonly requiresGasBootstrap: boolean
  readonly expiresAt: number
  readonly mcaSetupFeeBnb?: string
  readonly mcaSetupFeeZec?: string
  readonly payerAddress?: string
}

interface FourMemeQuotedSwap {
  readonly quote: FourMemeQuote
  readonly request: Record<string, unknown>
  readonly rawQuote: Record<string, unknown>
  readonly receivingAddress: string
  readonly mcaAccountId: string | null
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function readTxValue(value: unknown): string {
  if (typeof value === 'string' && value.length > 0) return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'bigint') return value.toString()
  return '0'
}

function readTx(value: unknown): FourMemeBuild['transaction'] | undefined {
  const record = asRecord(value)
  if (!record || typeof record.to !== 'string' || typeof record.data !== 'string') return undefined
  return Object.freeze({
    to: record.to,
    data: record.data,
    value: readTxValue(record.value),
    ...(typeof record.from === 'string' ? { from: record.from } : {})
  })
}

function readTimestamp(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value
  if (typeof value === 'string' && /^\d+$/.test(value)) return Number(value)
  return undefined
}

/** Wallet approval needs more than a few seconds after quote and build. */
export function fourMemeReviewExpiresAt(rawExpiresAt?: number, now = Date.now()): number {
  const fallback = now + FOUR_MEME_REVIEW_TTL_MS
  if (typeof rawExpiresAt !== 'number' || !Number.isFinite(rawExpiresAt) || rawExpiresAt <= 0) {
    return fallback
  }
  const expiresAt = rawExpiresAt < 1_000_000_000_000 ? rawExpiresAt * 1000 : rawExpiresAt
  return expiresAt > now ? expiresAt : fallback
}

function quoteIdOf(
  rawQuote: Record<string, unknown>,
  referenceId: string,
  receivedAt: number
): string {
  const best = asRecord(rawQuote.bestQuote)
  const id = readString(rawQuote.quoteId) ?? readString(best?.quoteId) ?? readString(rawQuote.id)
  return id ?? `fourmeme:${referenceId}:${receivedAt}`
}

function routeOf(rawQuote: Record<string, unknown>): {
  router: string
  amountOut: string
  minAmountOut: string
  raw: Record<string, unknown>
} {
  const best = asRecord(rawQuote.bestQuote) ?? rawQuote
  const router = readString(best.router) ?? readString(rawQuote.router) ?? ''
  const amountOut =
    readString(best.amountOut) ??
    readString(best.estimatedOut) ??
    readString(rawQuote.estimatedOut) ??
    ''
  const minAmountOut = readString(best.minAmountOut) ?? amountOut
  if (!router || !amountOut) {
    throw new ShieldProviderError(4900, 'Privacy Mode is unavailable for this quote.')
  }
  return { router, amountOut, minAmountOut, raw: best }
}

function feeFromQuote(
  routeRaw: Record<string, unknown>,
  amount: string,
  estimatedReceived: string
): string {
  const fee = routeRaw.gasFeeUsd ?? routeRaw.networkFeeUsd
  if (typeof fee === 'number' && Number.isFinite(fee)) return String(fee)
  if (typeof fee === 'string' && fee.length > 0) return fee
  const spent = Number(amount)
  const received = Number(estimatedReceived)
  if (Number.isFinite(spent) && Number.isFinite(received) && spent > received) {
    return (spent - received).toString()
  }
  return '0'
}

function estimatedTimeOf(routeRaw: Record<string, unknown>): string {
  const seconds = routeRaw.timeEstimate
  if (typeof seconds === 'number' && Number.isFinite(seconds)) return `${seconds}s`
  if (typeof seconds === 'string' && seconds.length > 0) return `${seconds}s`
  return '3-10 min'
}

export function serializeFourMemeQuoteRequest(input: {
  readonly direction: FourMemeDirection
  readonly amount: string
  readonly sender: string
  readonly recipient: string
  readonly refund?: string
  readonly mcaAccountId: string | null
  readonly identityKey: string
}): Record<string, unknown> {
  const sourceDecimals =
    input.direction === 'shield' ? FOUR_MEME_BSC_ZEC_DECIMALS : FOUR_MEME_ZCASH_DECIMALS
  return {
    omniTradeConfidentiality: 'basic',
    ...(input.refund ? { refund: input.refund } : {}),
    enableDestinationSwap: false,
    enableOmniTrade: true,
    ...(input.mcaAccountId
      ? {
          mca: {
            mcaAccountId: input.mcaAccountId,
            signer: {
              chain: 'evm',
              identityKey: input.identityKey.toLowerCase()
            }
          }
        }
      : {}),
    fromChain: input.direction === 'shield' ? '56' : FOUR_MEME_ZCASH_CHAIN,
    toChain: input.direction === 'shield' ? FOUR_MEME_ZCASH_CHAIN : '56',
    tokenIn: input.direction === 'shield' ? FOUR_MEME_BSC_ZEC : 'zec',
    tokenOut: input.direction === 'shield' ? 'zec' : FOUR_MEME_BSC_ZEC,
    amountIn: (() => {
      try {
        return parseFourMemeUnits(input.amount, sourceDecimals)
      } catch {
        throw new ShieldProviderError(-32602, 'Shield amount is invalid.')
      }
    })(),
    slippage: FOUR_MEME_SLIPPAGE_BPS,
    quoteWaitingTimeMs: 3000,
    sameChainTimeoutMs: 500,
    crossChainTimeoutMs: 3000,
    sender: input.sender,
    recipient: input.recipient
  }
}

export function extractFourMemeSwapBuild(
  raw: unknown,
  amount: string
): Omit<FourMemeBuild, 'quoteId' | 'direction' | 'referenceId' | 'amount' | 'digest' | 'mca'> {
  const record = asRecord(raw) ?? {}
  const signing = asRecord(record.mcaSigning)
  const approve = readTx(asRecord(record.approve)?.tx ?? record.approve)
  // Omni Trade Privacy Mode returns the bridge call as unsignedTx, including the native relayer fee.
  const transaction = readTx(record.tx) ?? readTx(record.unsignedTx)
  const deposit =
    readString(record.depositAddress) ??
    readString(asRecord(record.deposit)?.depositAddress) ??
    readString(asRecord(record.deposit)?.deposit_address)
  const zcashTransfer = deposit ? Object.freeze({ to: deposit, amount }) : undefined
  const omniTradeMessage =
    typeof signing?.messageToSign === 'string' ? signing.messageToSign : undefined
  return Object.freeze({
    ...(approve ? { approve } : {}),
    ...(transaction ? { transaction } : {}),
    ...(omniTradeMessage ? { omniTradeMessage } : {}),
    ...(zcashTransfer ? { zcashTransfer } : {})
  })
}

async function readLegacyAddress(scope: FourMemeScope): Promise<string> {
  const account = useWalletStore.getState().getAccount(scope.keyDomainId, scope.accountId)
  const transparent = account?.addresses?.transparent
  if (typeof transparent !== 'string' || transparent.length === 0) {
    throw new ShieldProviderError(4100, 'The current account has no legacy Zcash address.')
  }
  return transparent
}

async function readShieldedBalance(scope: FourMemeScope): Promise<string> {
  try {
    await backgroundZcashWalletRuntime.refreshBalances(scope.keyDomainId, {
      canApply: () => true
    })
  } catch {
    // Use the last cached shielded balance when a refresh cannot run.
  }
  const cached = useAccountDataStore
    .getState()
    .getBalance(scope.network, scope.keyDomainId, scope.accountId)
  return typeof cached?.shielded === 'string' ? cached.shielded : '0'
}

async function buildQuotedSwap(input: {
  readonly origin: string
  readonly scope: FourMemeScope
  readonly direction: FourMemeDirection
  readonly amount: string
  readonly params: FourMemeParams
}): Promise<FourMemeQuotedSwap> {
  const receiving = await getFourMemeReceivingAddress({
    origin: input.origin,
    scope: input.scope,
    fourMeme: input.params
  })
  const shielded = await readShieldedAddress(input.scope)
  const sender = input.direction === 'shield' ? receiving.address : shielded
  const recipient = input.direction === 'shield' ? shielded : receiving.address
  const refund = input.direction === 'unshield' ? await readLegacyAddress(input.scope) : undefined
  if (input.direction === 'unshield') {
    const shieldedBalance = await readShieldedBalance(input.scope)
    if (
      fourMemeDecimalToRaw(shieldedBalance, FOUR_MEME_ZCASH_DECIMALS) <
      fourMemeTokenAmountRaw(input.amount, FOUR_MEME_ZCASH_DECIMALS)
    ) {
      throw new ShieldProviderError(-32602, 'Shielded ZEC balance is too low for this unshield.')
    }
  } else {
    const receivingBalance = await readFourMemeZecBalance(createFourMemeBscRpc(), receiving.address)
    if (
      BigInt(receivingBalance.raw) <
      fourMemeTokenAmountRaw(input.amount, FOUR_MEME_BSC_ZEC_DECIMALS)
    ) {
      throw new ShieldProviderError(-32602, 'Shield amount exceeds the receiving address balance.')
    }
  }
  const destDecimals =
    input.direction === 'shield' ? FOUR_MEME_ZCASH_DECIMALS : FOUR_MEME_BSC_ZEC_DECIMALS
  let mcaAccountId: string | null = null
  try {
    mcaAccountId = await readFourMemeMcaAccountId(receiving.address)
  } catch (error) {
    if (error instanceof ShieldProviderError) throw error
    throw new ShieldProviderError(4900, 'MCA account is unavailable.')
  }
  const request = serializeFourMemeQuoteRequest({
    direction: input.direction,
    amount: input.amount,
    sender,
    recipient,
    ...(refund ? { refund } : {}),
    mcaAccountId,
    identityKey: receiving.address
  })
  let rawQuote: Record<string, unknown>
  try {
    const data = await postFourMemeRheaJson(
      QUOTE_URL,
      request,
      'Privacy Mode is unavailable for this quote.'
    )
    rawQuote = asRecord(data) ?? {}
  } catch {
    throw new ShieldProviderError(4900, 'Privacy Mode is unavailable for this quote.')
  }
  const route = routeOf(rawQuote)
  try {
    assertFourMemePrivacyRoute({
      router: route.router,
      routeRaw: route.raw,
      raw: rawQuote
    })
  } catch {
    throw new ShieldProviderError(4900, 'Privacy Mode is unavailable for this quote.')
  }
  const estimatedReceived = formatFourMemeUnits(route.amountOut, destDecimals)
  let mcaSetupFeeZec: string | undefined
  let mcaSetupFeeBnb: string | undefined
  let payerAddress: string | undefined
  if (mcaAccountId === null) {
    let mcaFee = '0'
    try {
      mcaFee = await readFourMemeMcaCreateFee()
    } catch {
      mcaFee = '0'
    }
    if (mcaFee !== '0') {
      const payer = await resolveFourMemePayerAccount(input.scope)
      const nearValue = await readFourMemeMcaNearValue()
      const paymentAmount = fourMemeMcaPaymentRaw(mcaFee, nearValue)
      const setupQuote = await quoteFourMemeMcaSetupPayment({
        dry: true,
        amount: paymentAmount,
        refundTo: payer.address,
        customRecipientMsg: fourMemeMcaSetupPreviewMessage(receiving.address)
      })
      mcaSetupFeeZec = formatFourMemeUnits(paymentAmount, FOUR_MEME_MCA_FEE_DECIMALS)
      mcaSetupFeeBnb = formatFourMemeUnits(setupQuote.amountIn, FOUR_MEME_BNB_DECIMALS)
      payerAddress = payer.address
    }
  }
  const routeFee = feeFromQuote(route.raw, input.amount, estimatedReceived)
  const totalFee = mcaSetupFeeBnb ? `${routeFee} + MCA ${mcaSetupFeeBnb} BNB` : routeFee
  const receivedAt = Date.now()
  const expiresAt = fourMemeReviewExpiresAt(
    readTimestamp(route.raw.expiresAt) ?? readTimestamp(route.raw.expirationTime)
  )
  return Object.freeze({
    quote: Object.freeze({
      quoteId: quoteIdOf(rawQuote, input.params.referenceId, receivedAt),
      amount: input.amount,
      estimatedReceived,
      estimatedTime: estimatedTimeOf(route.raw),
      totalFee,
      requiresGasBootstrap: input.direction === 'shield',
      requiresMcaSetup: mcaAccountId === null,
      ...(mcaSetupFeeZec ? { mcaSetupFeeZec } : {}),
      ...(mcaSetupFeeBnb ? { mcaSetupFeeBnb } : {}),
      ...(payerAddress ? { payerAddress } : {}),
      mode: 'privacy' as const,
      expiresAt
    }),
    request,
    rawQuote,
    receivingAddress: receiving.address,
    mcaAccountId
  })
}

/** Quote a four.meme Privacy Mode Shield or Unshield. */
export async function quoteFourMeme(input: {
  readonly origin: string
  readonly scope: FourMemeScope
  readonly direction: FourMemeDirection
  readonly amount: string
  readonly params: FourMemeParams
}): Promise<FourMemeQuote> {
  const quoted = await buildQuotedSwap(input)
  return quoted.quote
}

function buildSwapBody(
  quoted: FourMemeQuotedSwap,
  direction: FourMemeDirection
): Record<string, unknown> {
  const route = routeOf(quoted.rawQuote)
  const refund = direction === 'unshield' ? readString(quoted.request.refund) : undefined
  if (direction === 'unshield' && !refund) {
    throw new ShieldProviderError(4100, 'The current account has no legacy Zcash address.')
  }
  const request: Record<string, unknown> = {
    ...quoted.request,
    ...(refund ? { refund } : {}),
    omniTradeConfidentiality: 'basic',
    ...(refund ? { refund } : {})
  }
  delete request.quoteWaitingTimeMs
  delete request.sameChainTimeoutMs
  delete request.crossChainTimeoutMs
  return {
    ...request,
    router: route.router,
    ...(readString(route.raw.market) ? { market: route.raw.market } : {}),
    expectedOut: route.amountOut,
    minAmountOut: route.minAmountOut,
    preSwap: route.raw.preSwap ?? null,
    bridge: route.raw.bridge ?? null,
    ...(readString(route.raw.quoteId) ? { quoteId: route.raw.quoteId } : {}),
    ...(route.router.trim().toLowerCase() === 'omnitrade' && route.raw.fee !== undefined
      ? { fee: route.raw.fee }
      : {}),
    ...(route.router.trim().toLowerCase() === 'omnitrade'
      ? { quoteMinAmountOut: route.minAmountOut }
      : {})
  }
}

/** Quote, then build the unsigned Privacy Mode swap the wallet will approve. */
export async function buildFourMemeExecution(input: {
  readonly origin: string
  readonly scope: FourMemeScope
  readonly direction: FourMemeDirection
  readonly amount: string
  readonly params: FourMemeParams
}): Promise<{
  readonly quote: FourMemeQuote
  readonly build: FourMemeBuild
  readonly review: FourMemeReview
}> {
  const quoted = await buildQuotedSwap(input)
  if (quoted.quote.expiresAt <= Date.now()) {
    throw new ShieldProviderError(-32602, 'Shield quote has expired.')
  }
  if (quoted.mcaAccountId === null) {
    throw new ShieldProviderError(-32602, 'MCA account is required.')
  }
  let rawBuild: unknown
  try {
    rawBuild = await postFourMemeRheaJson(
      SWAP_URL,
      buildSwapBody(quoted, input.direction),
      'Privacy Mode swap is unavailable.'
    )
  } catch {
    throw new ShieldProviderError(4900, 'Privacy Mode swap is unavailable.')
  }
  const unsigned: FourMemeDigestBuild = {
    quoteId: quoted.quote.quoteId,
    direction: input.direction,
    referenceId: input.params.referenceId,
    amount: input.amount,
    ...extractFourMemeSwapBuild(rawBuild, input.amount)
  }
  const build = Object.freeze({
    ...unsigned,
    digest: fourMemeBuildDigest(unsigned)
  })
  const reviewExpiresAt =
    readTimestamp(routeOf(quoted.rawQuote).raw.expiresAt) == null
      ? Date.now() + FOUR_MEME_REVIEW_TTL_MS
      : quoted.quote.expiresAt
  return Object.freeze({
    quote: quoted.quote,
    build,
    review: Object.freeze({
      estimatedReceived: quoted.quote.estimatedReceived,
      estimatedTime: quoted.quote.estimatedTime,
      totalFee: quoted.quote.totalFee,
      requiresMcaSetup: quoted.quote.requiresMcaSetup,
      requiresGasBootstrap: quoted.quote.requiresGasBootstrap,
      expiresAt: reviewExpiresAt,
      ...(quoted.quote.mcaSetupFeeBnb ? { mcaSetupFeeBnb: quoted.quote.mcaSetupFeeBnb } : {}),
      ...(quoted.quote.mcaSetupFeeZec ? { mcaSetupFeeZec: quoted.quote.mcaSetupFeeZec } : {}),
      ...(quoted.quote.payerAddress ? { payerAddress: quoted.quote.payerAddress } : {})
    })
  })
}

import { RHEA_API_URL, getRheaAccessTokens } from '@/config/intents'
import { ShieldProviderError } from '@/core/dapp/shield-provider'
import { request } from '@/lib/fetch'
import { fourMemeMcaAccountManager } from './config'

const FOUR_MEME_SLIPPAGE_BPS = 50
const ONE_CLICK_BNB_ASSET = 'nep141:bnb.omdep.near'
const ONE_CLICK_NEAR_ZEC_ASSET = '1cs_v1:near:nep141:zec.omft.near'
const TERMINAL_MCA_SETUP_STATUSES = new Set(['SUCCESS', 'REFUNDED', 'FAILED'])

export interface FourMemeMcaSetupQuote {
  readonly amountIn: string
  readonly depositAddress?: string
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function quoteUrl(): string {
  return `${RHEA_API_URL.replace(/\/+$/, '')}/api/1click/quote`
}

function statusUrl(depositAddress: string): string {
  return `${RHEA_API_URL.replace(/\/+$/, '')}/api/1click/status?depositAddress=${encodeURIComponent(depositAddress)}`
}

function rheaHeaders(): Record<string, string> {
  try {
    const token = getRheaAccessTokens().swap?.trim() ?? ''
    return token ? { Authorization: `Bearer ${token}` } : {}
  } catch {
    return {}
  }
}

/** Quote a 1Click EXACT_OUTPUT payment of the MCA fee from main-account BNB. */
export async function quoteFourMemeMcaSetupPayment(input: {
  readonly dry: boolean
  readonly amount: string
  readonly refundTo: string
  readonly customRecipientMsg: string
}): Promise<FourMemeMcaSetupQuote> {
  const {
    ok,
    body: parsedBody,
    parseError
  } = await request(quoteUrl(), {
    method: 'POST',
    headers: rheaHeaders(),
    json: {
      dry: input.dry,
      swapType: 'EXACT_OUTPUT',
      slippageTolerance: FOUR_MEME_SLIPPAGE_BPS,
      originAsset: ONE_CLICK_BNB_ASSET,
      destinationAsset: ONE_CLICK_NEAR_ZEC_ASSET,
      amount: input.amount,
      refundTo: input.refundTo,
      recipient: fourMemeMcaAccountManager(),
      recipientType: 'DESTINATION_CHAIN',
      refundType: 'ORIGIN_CHAIN',
      depositType: 'ORIGIN_CHAIN',
      customRecipientMsg: input.customRecipientMsg,
      deadline: new Date(Date.now() + 60 * 60_000).toISOString()
    },
    responseType: 'jsonResponse'
  })
  const payload = asRecord(parseError ? null : parsedBody)
  const quote = asRecord(payload?.quote) ?? asRecord(asRecord(payload?.data)?.quote)
  if (!ok || !quote || typeof quote.amountIn !== 'string' || quote.amountIn.length === 0) {
    throw new ShieldProviderError(4900, 'MCA setup quote is unavailable.')
  }
  const depositAddress =
    typeof quote.depositAddress === 'string' && quote.depositAddress.length > 0
      ? quote.depositAddress
      : undefined
  if (!input.dry && !depositAddress) {
    throw new ShieldProviderError(4900, 'MCA setup deposit address is unavailable.')
  }
  return Object.freeze({
    amountIn: quote.amountIn,
    ...(depositAddress ? { depositAddress } : {})
  })
}

/** Read whether a previous MCA setup payment is still in flight. */
export async function readFourMemeMcaSetupPaymentStatus(depositAddress: string): Promise<string> {
  const {
    ok,
    body: parsedBody,
    parseError
  } = await request(statusUrl(depositAddress), {
    method: 'GET',
    headers: rheaHeaders(),
    responseType: 'jsonResponse'
  })
  const payload = asRecord(parseError ? null : parsedBody)
  const nested = asRecord(payload?.status_response)
  const status =
    typeof payload?.status === 'string'
      ? payload.status
      : typeof nested?.status === 'string'
        ? nested.status
        : ''
  if (!ok || status.length === 0) {
    throw new ShieldProviderError(4900, 'MCA setup payment status is unavailable.')
  }
  return status
}

export function isFourMemeMcaSetupPaymentPending(status: string): boolean {
  return !TERMINAL_MCA_SETUP_STATUSES.has(status)
}

export function fourMemeMcaSetupPreviewMessage(identityKey: string): string {
  const address = identityKey.replace(/^0x/i, '').toLowerCase()
  return JSON.stringify({
    w: [{ EVM: address }],
    b: { r: 'BurrowRegisterAndSupply' },
    s: ['00']
  })
}

import type { Network } from '@/types'

export const ONE_CLICK_TOKEN_CATALOG_URL = `${__SERVICE_CONFIG__.noirApiUrl}/v1/1click/v0/tokens`
export const ONE_CLICK_TOKEN_REFRESH_INTERVAL_MS = 60_000
export const RHEA_CATALOG_BASE_URL = 'https://assets.zknoir.com/data'
export const {
  rheaApiUrl: RHEA_API_URL,
  rheaMcaManager: RHEA_MCA_MANAGER,
  rheaZecWrapper: RHEA_ZEC_WRAPPER
} = __SERVICE_CONFIG__

export const RHEA_ONE_CLICK_QUOTE_URL = `${RHEA_API_URL}/api/1click/quote`

export function rheaOneClickStatusUrl(depositAddress: string): string {
  return `${RHEA_API_URL}/api/1click/status?depositAddress=${encodeURIComponent(depositAddress)}`
}

export interface ConfidentialFundingNetworkConfig {
  readonly oneClickApiUrl: string
  readonly oneClickDirectApiUrl: string
  readonly rheaSwapApiUrl: string
}

export function getConfidentialFundingNetworkConfig(
  network: Network
): ConfidentialFundingNetworkConfig | null {
  if (network !== 'mainnet') return null
  return Object.freeze({
    oneClickApiUrl: `${RHEA_API_URL}/proxy/1click/v0`,
    oneClickDirectApiUrl: 'https://1click.chaindefuser.com/v0',
    rheaSwapApiUrl: RHEA_API_URL
  })
}

/** ZEC Intents asset ID from the multichain token list. */
export const ZEC_ZCASH_ASSET = 'nep141:zec.omft.near'

/** Native NEAR (wrapped) intents asset — the canonical default swap-to token. */
export const WNEAR_NEAR_ASSET = 'nep141:wrap.near'

/**
 * Intents app fee entry. `fee` is in basis points (100 = 1%).
 * Note: 1Click applies a 50/50 revenue share by default, so half of `fee`
 * reaches the recipient and half goes to the 1Click protocol.
 */
export interface IntentsAppFee {
  recipient: string
  fee: number
}

export type RheaFeePurpose = 'send' | 'swap'
export type RheaAccessTokens = Readonly<Record<RheaFeePurpose, string>>

export function getRheaAccessTokens(): RheaAccessTokens {
  return { send: __RHEA_SEND_ACCESS_TOKEN__, swap: __RHEA_SWAP_ACCESS_TOKEN__ }
}

export const NOIR_SWAP_REFERRAL = 'noir_swap'
export const NOIR_SEND_REFERRAL = 'noir_send'
export const NOIR_RECEIVE_REFERRAL = 'noir_receive'
export const NOIR_PRIVATELY_REFERRAL = 'noir_privately'
export const NOIR_MOVE_REFERRAL = 'noir_move'

export type NoirPublicConfidentialTransferReferral =
  | typeof NOIR_PRIVATELY_REFERRAL
  | typeof NOIR_MOVE_REFERRAL

export function isNoirPublicConfidentialTransferReferral(
  referral: unknown
): referral is NoirPublicConfidentialTransferReferral {
  return referral === NOIR_PRIVATELY_REFERRAL || referral === NOIR_MOVE_REFERRAL
}

export type NoirIntentsReferral =
  | typeof NOIR_SWAP_REFERRAL
  | typeof NOIR_SEND_REFERRAL
  | typeof NOIR_RECEIVE_REFERRAL
  | NoirPublicConfidentialTransferReferral

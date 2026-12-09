import type { IntentsAppFee } from './types/fee'

export const RHEA_SWAP_API_BASE = 'https://api.rhea.finance'
export const RHEA_CATALOG_BASE_URL = 'https://assets.zknoir.com/data'
export const INTENTS_API_BASE = `${RHEA_SWAP_API_BASE}/api/1click`
export const ONE_CLICK_API_BASE = `${RHEA_SWAP_API_BASE}/proxy/1click/v0`
export const ONE_CLICK_DIRECT_API_BASE = 'https://1click.chaindefuser.com/v0'
export const ONE_CLICK_TOKEN_CATALOG_URL = 'https://api.zknoir.com/v1/1click/v0/tokens'
export const MAX_TOKEN_COUNT = 4_096
export const MAX_TOKEN_CLOCK_SKEW_MS = 5 * 60 * 1000
export const QUOTE_TIMEOUT_MS = 20_000
export const QUOTE_MAX_BYTES = 1024 * 1024
export const STATUS_TIMEOUT_MS = 15_000
export const STATUS_MAX_BYTES = 1024 * 1024
export const TOKEN_CATALOG_MAX_BYTES = 8 * 1024 * 1024
export const STATUS_AUTH_CHALLENGE_PATH = '/api/1click/status/auth/challenge'
export const STATUS_AUTH_VERIFY_PATH = '/api/1click/status/auth/verify'
export const STATUS_OWNER_PATH = '/status/owner'
export const ONE_CLICK_API_URL = __CONFIDENTIAL_ONE_CLICK_API_URL__ || ONE_CLICK_API_BASE

const NOIR_APP_FEE_RECIPIENT = 'noir_swap.near'
/** Swap app fee: 0.2% (20 bps), collected to noir's swap account. */
export const NOIR_SWAP_APP_FEES: IntentsAppFee[] = [{ recipient: NOIR_APP_FEE_RECIPIENT, fee: 20 }]
export const NOIR_SWAP_REFERRAL = 'noir_swap'
export const NOIR_SEND_REFERRAL = 'noir_send'
export const NOIR_RECEIVE_REFERRAL = 'noir_receive'
export const NOIR_PRIVATELY_REFERRAL = 'noir_privately'
export const NOIR_MOVE_REFERRAL = 'noir_move'
export const NOIR_PUBLIC_CONFIDENTIAL_TRANSFER_APP_FEES: readonly IntentsAppFee[] = [
  { recipient: NOIR_APP_FEE_RECIPIENT, fee: 2 }
]

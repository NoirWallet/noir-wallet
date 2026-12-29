const MCA_ACCOUNT_MANAGER = 'multica.near'
const NEAR_RPC_URL = 'https://free.rpc.fastnear.com'

export const FOUR_MEME_MCA_RPC_FALLBACKS = Object.freeze([
  'https://free.rpc.fastnear.com',
  'https://rpc.mainnet.near.org',
  'https://nearinner.deltarpc.com'
])

/** MCA manager for four.meme receiving-address accounts. */
export function fourMemeMcaAccountManager(): string {
  return MCA_ACCOUNT_MANAGER
}

/** NEAR RPC used for four.meme MCA lookups. */
export function fourMemeNearRpcUrl(): string {
  return NEAR_RPC_URL
}

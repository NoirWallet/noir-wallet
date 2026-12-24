import { isDevelopmentBuild } from '@/config/build-channel'
import { RHEA_API_URL } from '@/config/intents'

const TEST_MCA_ACCOUNT_MANAGER = 'ma.private-mainnet.ref-dev-team.near'
const TEST_NEAR_RPC_URL = 'https://nearinner.deltarpc.com'
const PRODUCTION_MCA_ACCOUNT_MANAGER = 'multica.near'
const PRODUCTION_NEAR_RPC_URL = 'https://free.rpc.fastnear.com'

export const FOUR_MEME_MCA_RPC_FALLBACKS = Object.freeze([
  'https://free.rpc.fastnear.com',
  'https://rpc.mainnet.near.org',
  'https://nearinner.deltarpc.com'
])

function usesTestFourMemeMca(): boolean {
  if (isDevelopmentBuild()) return true
  return RHEA_API_URL.includes('privateindexer') || RHEA_API_URL.includes('refburrow.top')
}

/** MCA manager for four.meme receiving-address accounts in the current wallet build. */
export function fourMemeMcaAccountManager(): string {
  return usesTestFourMemeMca() ? TEST_MCA_ACCOUNT_MANAGER : PRODUCTION_MCA_ACCOUNT_MANAGER
}

/** NEAR RPC used for four.meme MCA lookups. */
export function fourMemeNearRpcUrl(): string {
  return usesTestFourMemeMca() ? TEST_NEAR_RPC_URL : PRODUCTION_NEAR_RPC_URL
}

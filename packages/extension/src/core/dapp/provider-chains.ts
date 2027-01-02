import type { AdapterFamily } from '@/config/multichain-feature-flags'
import { NEAR_NETWORKS, SOLANA_NETWORKS } from '@/config/networks'
import { parseChainId } from '@/core/chains/registry/caip2'
import { BITCOIN_CHAIN_IDS, ZCASH_CHAIN_IDS } from '@/core/chains/registry/chain-ids'

const nativeProviders = {
  bitcoin: [BITCOIN_CHAIN_IDS.mainnet, BITCOIN_CHAIN_IDS.testnet],
  zcash: [ZCASH_CHAIN_IDS.mainnet, ZCASH_CHAIN_IDS.testnet],
  solana: [SOLANA_NETWORKS.mainnet.chainId, SOLANA_NETWORKS.devnet.chainId],
  near: [NEAR_NETWORKS.mainnet.chainId, NEAR_NETWORKS.testnet.chainId]
} satisfies Partial<Record<AdapterFamily, readonly string[]>>

export type ProviderFamily = keyof typeof nativeProviders | 'evm'

const providerById = new Map<string, ProviderFamily>()
for (const family of Object.keys(nativeProviders) as (keyof typeof nativeProviders)[]) {
  for (const id of nativeProviders[family]) {
    if (providerById.has(id)) throw new Error('Duplicate dApp provider chain')
    providerById.set(id, family)
  }
}

export function providerFamily(value: string): ProviderFamily | undefined {
  const chain = parseChainId(value)
  return chain.namespace === 'eip155' ? 'evm' : providerById.get(chain.id)
}

export const ZCASH_DAPP_CHAIN_IDS: ReadonlySet<string> = new Set(nativeProviders.zcash)

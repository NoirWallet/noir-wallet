import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { Network } from '@/types/wallet'
import {
  availableDepositTokens,
  depositSourceAssetId,
  depositSourceNetworks,
  depositTokenChainId
} from './deposit-options'

export function listExternalShieldReceiveAssets(network: Network, tokens: readonly SwapToken[]) {
  if (network !== 'mainnet') return []
  const chains = depositSourceNetworks()
  const byChain = new Map<string, (typeof chains)[number]>(chains.map(chain => [chain.id, chain]))
  return availableDepositTokens(tokens, chains).flatMap(token => {
    const chain = byChain.get(depositTokenChainId(token) ?? '')
    if (!chain) return []
    const assetId = depositSourceAssetId(token, chain)
    return assetId ? [{ assetId, token, chain }] : []
  })
}

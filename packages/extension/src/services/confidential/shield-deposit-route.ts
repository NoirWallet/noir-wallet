import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { Network } from '@/types/wallet'
import type { ShieldProvider } from '@/services/portfolio/asset-domains'
import { selectShieldProvider } from '@/services/shield/provider-registry'
import {
  availableDepositTokens,
  depositSourceAssetId,
  depositSourceNetworks,
  depositTokenChainId
} from './shield-deposit-options'

export type ShieldDepositSource = 'public' | 'private' | 'external'

export function shieldDepositSource(value: string | null): ShieldDepositSource {
  return value === 'private' || value === 'external' ? value : 'public'
}

export function resolveShieldReceiveProvider(input: {
  readonly nativeZec: boolean
  readonly canReceiveNativeZec: boolean
  readonly nearSupportsAsset: boolean
  readonly preferred: ShieldProvider | null
}) {
  const available = {
    'near-confidential': input.nearSupportsAsset,
    'zcash-shield': input.nativeZec && input.canReceiveNativeZec
  }
  const providers: ShieldProvider[] = []
  if (available['zcash-shield']) providers.push('zcash-shield')
  if (available['near-confidential']) providers.push('near-confidential')
  const selected = selectShieldProvider(providers, input.preferred, 'zcash-shield')
  return { available, selected }
}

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

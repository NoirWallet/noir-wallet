import type { SwapToken } from '@/core/chains/swap-token-catalog'
import { getEvmNetworkConfigs } from '@/config/networks'
import { resolveIntentsEvmChainId } from '@/core/chains/intents-assets'

export function resolveAssetIdContractIconIdentity(assetId: string | undefined): string | null {
  if (!assetId) return null
  const match = /^(eip155:[1-9][0-9]*)\/erc20:(0x[0-9a-fA-F]{40})$/.exec(assetId)
  return match ? `${match[1]}/erc20:${match[2].toLowerCase()}` : null
}

export function resolveTokenContractIconIdentity(token: SwapToken): string | null {
  if (!token.contractAddress || !/^0x[0-9a-fA-F]{40}$/.test(token.contractAddress)) return null
  const networks = getEvmNetworkConfigs('mainnet')
  const rheaChainId = 'rheaChainId' in token ? token.rheaChainId : null
  const chainId =
    rheaChainId === null
      ? resolveIntentsEvmChainId(token.blockchain, networks)
      : networks.find(network => String(network.numericChainId) === rheaChainId)?.chainId
  return chainId ? `${chainId}/erc20:${token.contractAddress.toLowerCase()}` : null
}

export async function lookupTokenContractIcon(
  identity: string,
  isActive: () => boolean
): Promise<string | null> {
  if (!isActive()) return null
  try {
    const response = await chrome.runtime.sendMessage({ type: 'GET_TOKEN_CONTRACT_ICON', identity })
    return isActive() && typeof response?.result === 'string' ? response.result : null
  } catch {
    return null
  }
}

import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { BITCOIN_NETWORKS, getNearNetworkConfigs, getSolanaNetworkConfigs } from '@/config/networks'
import type { Network } from '@/types'

export interface LedgerSigningNetworkPresentation {
  readonly networkName: string
  readonly iconChain?: string
}

/**
 * Resolves the approval-page network label for a Ledger signing chain id.
 * An unrecognized chain keeps its original chain id and has no icon.
 */
export function resolveLedgerSigningNetworkPresentation(
  chainId: string,
  options: {
    readonly networkMode: Network
    readonly chainEndpointSettings: unknown
  }
): LedgerSigningNetworkPresentation {
  const evm = resolveEvmNetworkCatalog(options.networkMode, options.chainEndpointSettings).find(
    network => network.chainId === chainId
  )
  if (evm) return { networkName: evm.displayName, iconChain: evm.iconChain }

  const bitcoin = Object.values(BITCOIN_NETWORKS).find(network => network.chainId === chainId)
  if (bitcoin) return { networkName: bitcoin.displayName, iconChain: 'btc' }

  const solana = getSolanaNetworkConfigs().find(network => network.chainId === chainId)
  if (solana) return { networkName: solana.displayName, iconChain: 'solana' }

  const near = getNearNetworkConfigs().find(network => network.chainId === chainId)
  if (near) return { networkName: near.displayName, iconChain: 'near' }

  return { networkName: chainId }
}

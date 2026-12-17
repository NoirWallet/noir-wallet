import {
  BLOCK_EXPLORER_GROUPS,
  DEFAULT_BLOCK_EXPLORER_PREFERENCES,
  ZCASH_TESTNET_EXPLORERS,
  type BlockExplorerPreferences
} from '@/config/block-explorers'
import { isBonsaiTestnetRpc, ZECBLOCK_PRIVATE_URL } from '@/config/networks'
import {
  findChainEndpointOverride,
  getActiveChainEndpointSettings,
  type CustomChainExplorer
} from '@/core/chains/chain-endpoint-settings'
import { getZcashChainId } from '@/core/chains/registry'
import { getZcashRegistryChain } from '@/infrastructure/chains/rpc-registry-client'
import { getNetworkConfig } from './runtime-network'
import type { Network } from '@/types'

export function formatBlockExplorerLink(baseUrl: string, path: string, identifier: string): string {
  const url = new URL(baseUrl)
  if (url.origin === ZECBLOCK_PRIVATE_URL) {
    if (path === 'tx') {
      const txid = identifier.replace(/^0x/i, '')
      return /^[a-f\d]{64}$/i.test(txid) ? `${url.origin}/#tx=${txid.toLowerCase()}` : ''
    }
    if (
      path === 'address' &&
      /^(?:t[13][1-9A-HJ-NP-Za-km-z]{33}|tu1[02-9ac-hj-np-z]{20,120})$/.test(identifier)
    ) {
      return `${url.origin}/#address=${identifier}`
    }
    return ''
  }
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/${path}/${encodeURIComponent(identifier)}`
  return url.toString()
}

let activeBlockExplorerPreferences: BlockExplorerPreferences = {
  ...DEFAULT_BLOCK_EXPLORER_PREFERENCES
}

export function setActiveBlockExplorerPreferences(preferences?: Partial<BlockExplorerPreferences>) {
  activeBlockExplorerPreferences = {
    ...DEFAULT_BLOCK_EXPLORER_PREFERENCES,
    ...preferences
  }
}

export function getZcashExplorerOptions(
  network: Network,
  settings = getActiveChainEndpointSettings()
) {
  const bonsai =
    network === 'testnet' && isBonsaiTestnetRpc(getNetworkConfig(network, settings).rpcUrl)
  const bundled = BLOCK_EXPLORER_GROUPS[0].options
  const chain = getZcashRegistryChain(network)
  const presets =
    (bonsai ? chain?.bonsaiExplorers : chain?.explorers) ??
    (network === 'mainnet' ? bundled : [ZCASH_TESTNET_EXPLORERS[bonsai ? 'bonsai' : 'standard']])
  const legacyPreference =
    network === 'mainnet' &&
    activeBlockExplorerPreferences.zcash !== DEFAULT_BLOCK_EXPLORER_PREFERENCES.zcash
      ? bundled.find(option => option.id === activeBlockExplorerPreferences.zcash)
      : undefined
  return { presets, defaultExplorer: legacyPreference ?? presets[0] }
}

export function resolveZcashExplorer(network: Network): CustomChainExplorer {
  const settings = getActiveChainEndpointSettings()
  return (
    findChainEndpointOverride(settings, getZcashChainId(network))?.explorer ??
    getZcashExplorerOptions(network, settings).defaultExplorer
  )
}

import {
  BLOCK_EXPLORER_GROUPS,
  CHAIN_BLOCK_EXPLORER_ALTERNATIVES,
  DEFAULT_BLOCK_EXPLORER_PREFERENCES,
  ZCASH_TESTNET_EXPLORERS,
  type BlockExplorerPreferences
} from '@/config/block-explorers'
import {
  getBitcoinNetworkConfig,
  getKnownEvmNetworkIdentities,
  getNearNetworkConfig,
  getRetiredEvmNetworkIdentities,
  getSolanaNetworkConfig,
  isBonsaiTestnetRpc,
  ZECBLOCK_PRIVATE_URL
} from '@/config/networks'
import {
  findChainEndpointOverride,
  type CustomChainExplorer
} from '@/core/chains/chain-endpoint-settings'
import { getActiveChainEndpointSettings } from '@/infrastructure/chains/active-chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import {
  getBitcoinChainId,
  getZcashChainId,
  type AssetDefinitionInput
} from '@/core/chains/registry'
import { getZcashRegistryChain } from '@/infrastructure/chains/rpc-registry-client'
import { assetChainMap } from './format'
import { DEFAULT_NETWORK, getNetworkConfig } from '@/infrastructure/chains/runtime-network'
import type { Network } from '@/types'

type ExplorerTarget = Pick<CustomChainExplorer, 'baseUrl' | 'transactionPath'> & {
  readonly addressPath?: string
  readonly tokenPath?: string
}

export function isSameExplorer(first: ExplorerTarget, second: ExplorerTarget): boolean {
  return (
    first.baseUrl.replace(/\/+$/, '') === second.baseUrl.replace(/\/+$/, '') &&
    first.transactionPath === second.transactionPath
  )
}

export function resolveChainExplorerTarget(
  chainId: string,
  network: Network
): ExplorerTarget | null {
  if (chainId === getZcashChainId(network))
    return { ...resolveZcashExplorer(network), tokenPath: network === 'mainnet' ? 'ua' : 'token' }
  const settings = getActiveChainEndpointSettings()
  const custom = settings.overrides.find(override => override.chainId === chainId)?.explorer
  const solana = getSolanaNetworkConfig(network === 'mainnet' ? 'mainnet' : 'devnet')
  if (custom) {
    const preset = CHAIN_BLOCK_EXPLORER_ALTERNATIVES[chainId]?.find(explorer =>
      isSameExplorer(explorer, custom)
    )
    return {
      baseUrl:
        preset && chainId === solana.chainId && network === 'testnet'
          ? `${custom.baseUrl}?cluster=devnet`
          : custom.baseUrl,
      transactionPath: custom.transactionPath,
      addressPath: preset?.addressPath,
      tokenPath: preset && chainId.startsWith('eip155:') ? 'token' : undefined
    }
  }
  const bitcoin = getBitcoinNetworkConfig(network)
  if (chainId === bitcoin.chainId) return { baseUrl: bitcoin.explorerUrl, transactionPath: 'tx' }
  if (chainId === solana.chainId)
    return {
      baseUrl: solana.explorerUrl,
      transactionPath: 'tx',
      addressPath: 'account',
      tokenPath: 'token'
    }
  const near = getNearNetworkConfig(network)
  if (chainId === near.chainId)
    return { baseUrl: near.explorerUrl, transactionPath: 'txns', tokenPath: 'token' }
  if (!chainId.startsWith('eip155:')) return null
  const evm = resolveEvmNetworkCatalog(network, settings).find(config => config.chainId === chainId)
  const baseUrl =
    evm?.explorerUrl ??
    (network === 'mainnet'
      ? getRetiredEvmNetworkIdentities(network).find(config => config.chainId === chainId)
          ?.explorerUrl
      : undefined)
  return baseUrl ? { baseUrl, transactionPath: 'tx', tokenPath: 'token' } : null
}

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

function explorerChainId(chain: string, network: Network) {
  if (chain.includes(':')) return chain
  const alias = assetChainMap[chain] ?? chain
  switch (alias) {
    case 'zcash':
      return getZcashChainId(network)
    case 'bitcoin':
      return getBitcoinChainId(network)
    case 'solana':
      return getSolanaNetworkConfig(network === 'mainnet' ? 'mainnet' : 'devnet').chainId
    case 'near':
      return getNearNetworkConfig(network).chainId
    default:
      return getKnownEvmNetworkIdentities(network).find(
        ({ iconChain }) => (assetChainMap[iconChain] ?? iconChain) === alias
      )?.chainId
  }
}

type ExplorerAsset = Pick<AssetDefinitionInput, 'kind' | 'namespace' | 'reference'>

export function formatExplorerUrl(
  chain: string,
  ...args:
    | [value: string, type?: 'transaction' | 'account' | 'token', network?: Network]
    | [value: ExplorerAsset, type: 'asset', network?: Network]
): string {
  const [value, type, network = DEFAULT_NETWORK] = args
  const chainId = explorerChainId(chain, network)
  if (!chainId) return ''
  const target = resolveChainExplorerTarget(chainId, network)
  if (!target) return ''
  if (type === 'asset') {
    return target.tokenPath && value.kind === 'token' && value.namespace === 'erc20'
      ? formatBlockExplorerLink(target.baseUrl, target.tokenPath, value.reference)
      : target.baseUrl
  }
  const path =
    type === 'account'
      ? (target.addressPath ?? 'address')
      : type === 'token'
        ? target.tokenPath
        : target.transactionPath
  return path ? formatBlockExplorerLink(target.baseUrl, path, value) : target.baseUrl
}

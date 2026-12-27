import type { Network } from '@/types'
import type { EvmNetworkConfig } from '@/config/networks'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { ConfidentialPortfolioAssetMapping } from '@/services/confidential'
import { isAddress } from 'viem'
import { parseZcashAddress } from '@/core/address-book/address-book'
import { resolveManagedIntentsAssets } from '@/services/tokens/intents-managed-assets'
import { getPrivateCrossChainTransferAssetGroup } from '@/core/chains/cross-chain-asset-group'
import { getAssetMarketMappings } from '@/core/prices/asset-market-mappings'
import {
  createInitialProductChainRegistry,
  getZcashChainId,
  parseAssetId,
  type AssetRegistry,
  selectAdditionalEvmNetworks
} from '@/core/chains/registry'
import { filterConfidentialPortfolioMappings } from '@/services/confidential/confidential-funding-portfolio'
import {
  projectShieldDappCatalog,
  selectShieldSameTokenAsset
} from '@/services/confidential/shield-dapp-projection'

interface ShieldCatalogOptions {
  readonly network: Network
  readonly assets: AssetRegistry
  readonly evmNetworks: readonly EvmNetworkConfig[]
  readonly assetMappings: readonly ConfidentialPortfolioAssetMapping[]
  readonly protocolTokens?: readonly SwapToken[]
  readonly getProtocolTokens?: () => readonly SwapToken[]
}

export interface ShieldCatalogToken {
  readonly chainId: string
  readonly assetId: string
  readonly symbol: string
  readonly decimals: number
  readonly protocolAssetId: string
  readonly blockchain: string
}

export class ShieldDappCatalog {
  constructor(private readonly options: ShieldCatalogOptions) {}

  productChains() {
    return createInitialProductChainRegistry(
      this.options.network,
      selectAdditionalEvmNetworks(this.options.network, this.options.evmNetworks)
    )
  }

  inputs() {
    const tokens = this.options.getProtocolTokens?.() ?? this.options.protocolTokens ?? []
    const managedAssets = (() => {
      try {
        return resolveManagedIntentsAssets(tokens, this.options.network, this.options.evmNetworks)
      } catch {
        return []
      }
    })()
    const chains = this.productChains()
    const zcashChainId = getZcashChainId(this.options.network)
    return { tokens, managedAssets, chains, zcashChainId }
  }

  list(): Readonly<{
    chains: readonly Readonly<{ chainId: string; name: string }>[]
    tokens: readonly Readonly<{
      chainId: string
      assetId: string
      symbol: string
      decimals: number
    }>[]
  }> {
    const { tokens, managedAssets, chains, zcashChainId } = this.inputs()
    return projectShieldDappCatalog({
      tokens,
      managedAssets,
      mappings: filterConfidentialPortfolioMappings(
        this.options.assetMappings,
        this.options.network
      ),
      assets: this.options.assets,
      network: this.options.network,
      acceptChain: chainId => {
        try {
          const chain = chains.resolve(chainId)
          return (
            (chain.family === 'evm' || chain.id === zcashChainId) &&
            chain.capabilities.transaction.status === 'available'
          )
        } catch {
          return false
        }
      },
      chainNameFor: chainId => {
        try {
          return chains.resolve(chainId).displayName
        } catch {
          return chainId
        }
      }
    })
  }

  resolveToken(chainId: string, assetId: string): ShieldCatalogToken {
    const { tokens, managedAssets } = this.inputs()
    const catalog = this.list().tokens.find(
      token => token.chainId === chainId && token.assetId === assetId
    )
    const managed = managedAssets.find(
      asset => asset.management === 'evm' && asset.chainId === chainId && asset.assetId === assetId
    )
    const mapping = managed
      ? undefined
      : filterConfidentialPortfolioMappings(this.options.assetMappings, this.options.network).find(
          item => item.assetId === assetId
        )
    const protocolAssetId = managed?.protocolAssetId ?? mapping?.protocolAssetId
    const protocol = protocolAssetId
      ? tokens.find(token => token.assetId === protocolAssetId)
      : undefined
    if (!catalog || !protocolAssetId || !protocol || protocol.decimals !== catalog.decimals) {
      throw new Error('Shield token is not available.')
    }
    return Object.freeze({
      chainId,
      assetId,
      symbol: catalog.symbol,
      decimals: catalog.decimals,
      protocolAssetId,
      blockchain: protocol.blockchain
    })
  }

  private shieldTokenIdentity(assetId: string): string | null {
    if (this.options.network === 'mainnet') {
      try {
        // BNB USDC shares the private USDC group. Public send does not map that contract.
        const group = getPrivateCrossChainTransferAssetGroup(parseAssetId(assetId))
        if (group) return group
      } catch {
        return null
      }
    }
    return (
      getAssetMarketMappings(this.options.network, this.options.assets).find(
        mapping => mapping.assetId === assetId
      )?.marketAssetId ?? null
    )
  }

  resolveTransferDestinationToken(
    source: ShieldCatalogToken,
    destinationChainId?: string
  ): ShieldCatalogToken {
    if (!destinationChainId || destinationChainId === source.chainId) return source
    const selected = selectShieldSameTokenAsset({
      sourceAssetId: source.assetId,
      sourceSymbol: source.symbol,
      destinationChainId,
      tokens: this.list().tokens,
      identityFor: assetId => this.shieldTokenIdentity(assetId)
    })
    if (!selected) throw new Error('Shield token is not available.')
    return this.resolveToken(selected.chainId, selected.assetId)
  }

  publicRecipient(chainId: string, address: string): string {
    if (chainId.startsWith('eip155:')) {
      if (!isAddress(address) || /^0x0{40}$/i.test(address)) {
        throw new Error('Shield destination address is invalid.')
      }
      return address
    }
    if (chainId === getZcashChainId(this.options.network)) {
      parseZcashAddress(address, this.options.network)
      return address
    }
    throw new Error('Shield destination chain is invalid.')
  }
}

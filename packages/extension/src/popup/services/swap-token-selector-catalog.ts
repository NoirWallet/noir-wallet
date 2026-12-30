import {
  decodeNearContractId,
  NEAR_MAINNET_CHAIN_ID
} from '@/core/chains/near/near-portfolio-assets'
import { nearQuoteCatalogProtocolAssetId } from '@/core/chains/near/near-incognito-move'
import type { PortfolioReadModel } from '@/core/portfolio'
import type { RheaSwapToken } from '@/core/services/rhea-swap'
import { readNearSwapBalanceRaw } from '@/popup/services/near-quote-asset-execution'
import type { ManagedTokenRow } from '@/popup/services/managed-token-list'
import {
  getSwapCatalogDisplaySeeds,
  mergeTokenCatalogs
} from '@/popup/services/swap-catalog-loading'
import {
  preferWalletEvmQuoteToken,
  toManagedEvmSwapToken,
  toWalletEvmQuoteToken
} from '@/core/tokens/evm-swap-token'
import { toWalletNearQuoteToken } from '@/core/tokens/near-swap-token'
import { resolveAccountAvailableRaw } from '@/popup/services/transfer-availability'

export interface SwapTokenSelectorCatalog {
  readonly tokens: readonly RheaSwapToken[]
  readonly defaultRoutes: ReadonlySet<string>
}

function swapTokenAssetRoute(token: RheaSwapToken): string {
  return `${token.rheaChainId}:${token.isNative ? 'native' : token.rheaAddress.toLowerCase()}:${token.decimals}`
}

function hasPositiveRawBalance(raw: string | undefined): boolean {
  return raw !== undefined && /^(?:0|[1-9][0-9]*)$/.test(raw) && BigInt(raw) > 0n
}

/** All-tab rows are natives plus these routes. A chain tab still uses the full catalog. */
export function isDefaultSwapSelectorToken(
  token: RheaSwapToken,
  defaultRoutes: ReadonlySet<string>
): boolean {
  return token.isNative || defaultRoutes.has(swapTokenAssetRoute(token))
}

export function buildSwapTokenSelectorCatalog(input: {
  readonly catalogTokens: readonly RheaSwapToken[]
  readonly chainIds: readonly number[]
  readonly portfolio: Pick<PortfolioReadModel, 'assets'> | null
  readonly balanceMode: 'main' | 'private'
  readonly managedRows: readonly ManagedTokenRow[]
}): SwapTokenSelectorCatalog {
  const configured = new Set(input.chainIds)
  const defaultRoutes = new Set<string>()
  const catalog = input.catalogTokens.filter(token => !token.isDisplaySeed)
  const byRoute = new Map<string, RheaSwapToken>()
  for (const token of catalog) {
    const route = swapTokenAssetRoute(token)
    if (!byRoute.has(route)) byRoute.set(route, token)
  }
  const held: RheaSwapToken[] = []
  if (input.portfolio) {
    for (const asset of input.portfolio.assets) {
      if (asset.asset.chainId === NEAR_MAINNET_CHAIN_ID && asset.asset.namespace === 'nep141') {
        // Incognito spends the PEA balance. privateRaw also contains confidential holdings.
        const raw = readNearSwapBalanceRaw(
          asset.balance,
          input.balanceMode === 'private' ? 'incognito' : 'main'
        )
        if (!hasPositiveRawBalance(raw)) continue
        const contractId = decodeNearContractId(asset.asset.reference)
        const catalogProtocolAssetId = nearQuoteCatalogProtocolAssetId(
          contractId,
          input.catalogTokens.map(token => token.assetId)
        )
        const listed = catalogProtocolAssetId
          ? input.catalogTokens.find(
              token => token.assetId === catalogProtocolAssetId && token.rheaChainId === 'near'
            )
          : undefined
        if (listed && configured.has(listed.tokenListChainId)) {
          defaultRoutes.add(swapTokenAssetRoute(listed))
          continue
        }
        const walletToken = toWalletNearQuoteToken({
          chainId: asset.asset.chainId,
          reference: asset.asset.reference,
          metadata: asset.metadata,
          catalogProtocolAssetId
        })
        if (!walletToken || !configured.has(walletToken.tokenListChainId)) continue
        const route = swapTokenAssetRoute(walletToken)
        defaultRoutes.add(route)
        if (byRoute.has(route)) continue
        held.push(walletToken)
        byRoute.set(route, walletToken)
        continue
      }
      if (!asset.asset.chainId.startsWith('eip155:')) continue
      try {
        if (BigInt(resolveAccountAvailableRaw(asset.balance, input.balanceMode)) <= 0n) continue
      } catch {
        continue
      }
      const walletToken = toWalletEvmQuoteToken(asset)
      if (!walletToken || !configured.has(walletToken.tokenListChainId)) continue
      const route = swapTokenAssetRoute(walletToken)
      defaultRoutes.add(route)
      const preferred = preferWalletEvmQuoteToken(asset, byRoute.get(route))
      if (!preferred || byRoute.get(route) === preferred) continue
      held.push(preferred)
      byRoute.set(route, preferred)
    }
  }
  const managed = input.managedRows.flatMap(asset => {
    const listed = asset.catalogAsset
      ? [...byRoute.values()].find(token => token.assetId === asset.catalogAsset?.protocolAssetId)
      : undefined
    if (listed && configured.has(listed.tokenListChainId)) {
      defaultRoutes.add(swapTokenAssetRoute(listed))
      return []
    }
    const token =
      toManagedEvmSwapToken(asset) ??
      toWalletNearQuoteToken({
        chainId: asset.chainId,
        reference: asset.reference,
        metadata: asset.metadata,
        catalogProtocolAssetId: asset.catalogAsset?.protocolAssetId
      })
    if (!token || !configured.has(token.tokenListChainId)) return []
    const route = swapTokenAssetRoute(token)
    defaultRoutes.add(route)
    if (byRoute.has(route)) return []
    byRoute.set(route, token)
    return [token]
  })
  const seeds = [
    ...input.catalogTokens.filter(token => token.isDisplaySeed),
    ...getSwapCatalogDisplaySeeds(input.chainIds)
  ].flatMap(seed => {
    const route = swapTokenAssetRoute(seed)
    if (byRoute.has(route)) return []
    byRoute.set(route, seed)
    return [seed]
  })
  return {
    tokens: mergeTokenCatalogs(catalog, held, managed, seeds),
    defaultRoutes
  }
}

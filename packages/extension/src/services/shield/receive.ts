import { WNEAR_NEAR_ASSET } from '@/config/intents'
import type { ChainDefinition } from '@/core/chains/registry'
import type { PortfolioReadModel } from '@/core/portfolio'
import { findAssetPrice, type AssetPriceReadModel } from '@/core/prices'
import { resolveSwapTokenIconUrl, type SwapToken } from '@/core/chains/swap-token-catalog'
import { ZEC_DECIMALS } from '@/config/wallet'
import Big from '@/lib/big'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import type { Network } from '@/types/wallet'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
import { shieldPickerOrder, shieldProviders, type ShieldProvider } from './provider-registry'
import type { ShieldAddress, ShieldProviderDefinition } from './provider-types'
import type { NearMessageKeyFacts } from '@/core/chains/near/key-capabilities'
import { listDepositTokenChoices } from './deposit-options'
import { listExternalShieldReceiveAssets } from './deposit-route'
import { parseTokenBalanceDecimal } from '@/services/tokens/token-balance-format'
import type { TokenPickerBalance } from '@/services/tokens/token-selector-visibility'

export const SHIELD_RECEIVE_SLIPPAGE_BPS = 1

type ExternalAsset = ReturnType<typeof listExternalShieldReceiveAssets>[number]

export type ShieldReceiveRoute = Readonly<{
  id: string
  assetId: string
  chain: ChainDefinition
}> &
  (
    | Readonly<{ provider: ShieldProvider } & ShieldAddress>
    | Readonly<{ provider: 'near-confidential'; asset: ExternalAsset }>
  )

export interface ShieldReceiveToken {
  readonly id: string
  readonly symbol: string
  readonly name?: string
  readonly contractAddress?: string
  readonly iconUrl?: string
  readonly subtitle?: string
  readonly routes: readonly ShieldReceiveRoute[]
}

export function canReceiveNearShield(
  network: Network,
  account: AccountNetworksView,
  facts?: NearMessageKeyFacts | null
): boolean {
  return shieldProviders['near-confidential'].isEligible({
    account,
    network,
    facts,
    operation: 'receive'
  })
}

export function listShieldReceiveTokens(
  network: Network,
  account: AccountNetworksView,
  catalog: readonly SwapToken[],
  facts?: NearMessageKeyFacts | null
): readonly ShieldReceiveToken[] {
  const external = canReceiveNearShield(network, account, facts)
    ? listExternalShieldReceiveAssets(network, catalog)
    : []
  const byProtocolId = new Map(external.map(asset => [asset.token.assetId, asset]))
  const tokens = listDepositTokenChoices(
    [...byProtocolId.values()].map(asset =>
      asset.token.assetId === WNEAR_NEAR_ASSET ? { ...asset.token, symbol: 'NEAR' } : asset.token
    )
  ).map(
    (choice): ShieldReceiveToken => ({
      id: choice.id,
      symbol: choice.token.symbol,
      name: choice.token.name,
      contractAddress: choice.token.contractAddress || undefined,
      iconUrl: resolveSwapTokenIconUrl(choice.token),
      subtitle: choice.distinguish
        ? choice.token.contractAddress || choice.token.name
        : choice.token.name !== choice.token.symbol
          ? choice.token.name
          : undefined,
      routes: choice.assetIds.flatMap(protocolId => {
        const asset = byProtocolId.get(protocolId)
        return asset
          ? [
              {
                id: `near-confidential:${protocolId}`,
                assetId: asset.assetId,
                chain: asset.chain,
                provider: 'near-confidential',
                asset
              }
            ]
          : []
      })
    })
  )

  const context = { account, network, facts }
  for (const id of [...shieldPickerOrder].reverse()) {
    const provider: ShieldProviderDefinition = shieldProviders[id]
    if (
      !provider.receiveAddress ||
      !provider.operations.includes('receive') ||
      !provider.isEligible({ ...context, operation: 'receive' })
    )
      continue
    const direct = provider.receiveAddress(context)
    if (
      !direct?.address ||
      direct.chain.network.kind !== network ||
      !direct.assetId.startsWith(`${direct.chain.id}/`) ||
      !account.networks.some(
        ({ chain }) => chain.id === direct.chain.id && chain.network.kind === network
      )
    )
      continue
    const route: ShieldReceiveRoute = { ...direct, provider: id, id }
    const index = tokens.findIndex(token =>
      token.routes.some(item => item.assetId === direct.assetId)
    )
    const token = index < 0 ? undefined : tokens.splice(index, 1)[0]
    tokens.unshift({
      symbol: direct.symbol,
      name: direct.name,
      ...token,
      id: direct.tokenId,
      routes: [route, ...(token?.routes ?? [])]
    })
  }
  return tokens
}

export function createShieldReceiveBalanceReader(
  model: PortfolioReadModel | null,
  prices: AssetPriceReadModel | null
): (token: ShieldReceiveToken) => TokenPickerBalance {
  const nativeAssets = new Map<string, PortfolioReadModel['assets'][number]>(
    model?.assets.map(asset => [asset.asset.id, asset])
  )
  const confidential = model?.confidential?.status === 'ready' ? model.confidential.assets : null
  const nearAssets = new Map(confidential?.map(asset => [asset.protocolAssetId, asset]))
  return token => {
    let amount: Big | null = null
    let fiat = new Big(0)
    let missingPrice = false
    const seen = new Set<string>()
    for (const route of token.routes) {
      const catalogAsset = 'asset' in route ? route.asset.token : null
      const balanceKey = `${route.provider}:${catalogAsset?.assetId ?? route.assetId}`
      if (seen.has(balanceKey)) continue
      seen.add(balanceKey)

      const holding = catalogAsset ? nearAssets.get(catalogAsset.assetId) : undefined
      if (holding?.decimals !== undefined && holding.decimals !== catalogAsset?.decimals) continue
      const native = catalogAsset ? undefined : nativeAssets.get(route.assetId)
      const raw = catalogAsset
        ? (holding?.availableRaw ?? (confidential ? '0' : null))
        : native
          ? (shieldProviders[route.provider].readBalance(native)?.raw ?? null)
          : null
      const price = parseTokenBalanceDecimal(findAssetPrice(prices, route.assetId)?.priceUsd)
      if (raw === null) continue
      const quantity = new Big(
        formatBaseUnitDecimalAmount(
          raw,
          'asset' in route ? route.asset.token.decimals : route.decimals
        )
      )
      amount = (amount ?? new Big(0)).plus(quantity)
      if (price) fiat = fiat.plus(quantity.times(price))
      else if (quantity.gt(0)) missingPrice = true
    }

    return {
      symbol: token.symbol,
      pinned: token.id === 'native-zec',
      isNative: token.routes.some(route => route.assetId.startsWith(`${route.chain.id}/slip44:`)),
      amount: amount?.toFixed() ?? null,
      decimals:
        token.routes.find(route => 'asset' in route)?.asset.token.decimals ??
        token.routes.find(route => 'address' in route)?.decimals ??
        ZEC_DECIMALS,
      valueUsd: missingPrice ? null : fiat.toFixed()
    }
  }
}

export function resolveShieldReceiveSelection(
  tokens: readonly ShieldReceiveToken[],
  selection: Readonly<{ tokenId: string | null; routeId: string | null }> | null,
  entry: Readonly<{ assetId: string | null; provider: ShieldProvider | null }>,
  autoSelect: boolean
) {
  if (!selection && !entry.assetId && !entry.provider) return { token: null, route: null }
  const exact = entry.assetId
    ? tokens.find(token => token.routes.some(route => route.assetId === entry.assetId))
    : null
  const initial = exact ?? (entry.assetId || !autoSelect || tokens.length !== 1 ? null : tokens[0])
  const token = selection ? tokens.find(token => token.id === selection.tokenId) : initial
  if (!token) return { token: null, route: null }

  const candidates = selection
    ? token.routes
    : token.routes.filter(
        route =>
          (!entry.assetId || route.assetId === entry.assetId) &&
          (!entry.provider || route.provider === entry.provider)
      )
  if (selection?.routeId) {
    return { token, route: candidates.find(route => route.id === selection.routeId) ?? null }
  }
  if (new Set(candidates.map(route => route.chain.id)).size !== 1) return { token, route: null }
  const native = candidates.find(route => 'address' in route)
  return {
    token,
    route: native ?? (autoSelect && candidates.length === 1 ? candidates[0] : null) ?? null
  }
}

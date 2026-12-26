import type { ShieldProvider } from '@/services/portfolio/asset-domains'
import type { ShieldReceiveRoute, ShieldReceiveToken } from '@/services/confidential/shield-receive'

export type ShieldReceivePicker = 'token' | 'network' | 'provider'

export type ShieldReceiveSelection = {
  readonly tokenId: string
  readonly routeId: string | null
  readonly provider?: ShieldProvider
}

export function nextPickerAfterTokenSelect(token: ShieldReceiveToken): ShieldReceivePicker | null {
  const chainIds = new Set(token.routes.map(candidate => candidate.chain.id))
  return chainIds.size > 1 ? 'network' : null
}

export function selectionAfterTokenSelect(token: ShieldReceiveToken): ShieldReceiveSelection {
  return { tokenId: token.id, routeId: null }
}

export function resolveRouteAfterNetworkSelect(input: {
  readonly token: ShieldReceiveToken | null
  readonly chainId: string
  readonly currentChainId: string | undefined
  readonly preferredProvider: ShieldProvider | undefined
}): ShieldReceiveRoute | null {
  if (!input.token || input.chainId === input.currentChainId) return null
  return (
    input.token.routes.find(
      item => item.chain.id === input.chainId && item.provider === input.preferredProvider
    ) ??
    input.token.routes.find(item => item.chain.id === input.chainId) ??
    null
  )
}

export function resolveRouteAfterProviderSelect(input: {
  readonly token: ShieldReceiveToken | null
  readonly provider: ShieldProvider
  readonly currentProvider: ShieldProvider | undefined
  readonly providerRoutes: readonly ShieldReceiveRoute[]
}): ShieldReceiveRoute | null {
  if (!input.token || input.provider === input.currentProvider) return null
  return input.providerRoutes.find(item => item.provider === input.provider) ?? null
}

export function shouldCloseReceiveOnTokenPickerDismiss(input: {
  readonly picker: ShieldReceivePicker | null
  readonly hasSelection: boolean
  readonly assetId: string | null
  readonly provider: ShieldProvider | null
}): boolean {
  return input.picker === 'token' && !input.hasSelection && !input.assetId && !input.provider
}

export function uniqueReceiveNetworks(token: ShieldReceiveToken | null) {
  return [...new Map(token?.routes.map(item => [item.chain.id, item.chain])).values()]
}

export function routesForSelectedChain(
  token: ShieldReceiveToken | null,
  chainId: string | undefined
): readonly ShieldReceiveRoute[] {
  return token?.routes.filter(item => item.chain.id === chainId) ?? []
}

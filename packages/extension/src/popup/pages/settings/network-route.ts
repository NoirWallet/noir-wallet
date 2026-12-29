import { isRecord } from '@/lib/record'

export const NETWORK_SETTINGS_PATH = '/networks'

export function networkDetailsRouteState(chainId: string): { readonly networkDetails: string } {
  return { networkDetails: chainId }
}

export function requestedNetworkDetails(routeState: unknown): string | null {
  return isRecord(routeState) && typeof routeState.networkDetails === 'string'
    ? routeState.networkDetails
    : null
}

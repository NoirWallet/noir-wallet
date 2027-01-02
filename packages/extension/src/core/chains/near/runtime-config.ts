import { getNearNetworkConfig, type NearNetworkConfig } from '@/config/networks'
import type { Network } from '@/types'
import { resolveRuntimeRpcConfig } from '../chain-endpoint-settings'

export function resolveNearRuntimeNetworkConfig(
  networkMode: Network,
  settingsValue?: unknown
): NearNetworkConfig {
  return resolveRuntimeRpcConfig(getNearNetworkConfig(networkMode), settingsValue, 'near-json-rpc')
}

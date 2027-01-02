import { NetworkSettingsError, type NetworkErrorKey } from '@/core/chains/network-settings-error'

export function networkErrorKey(reason: unknown, fallback: NetworkErrorKey): NetworkErrorKey {
  if (reason instanceof NetworkSettingsError) return reason.key
  if (!(reason instanceof Error)) return fallback
  switch (reason.message) {
    case 'networks.settingsChanged':
    case 'networks.pendingTransactions':
    case 'networks.broadcastFirst':
    case 'networks.recoverFirst':
    case 'networks.alreadyAdded':
    case 'networks.wrongRpcChain':
    case 'networks.rpcUnreachable':
    case 'networks.duplicateNode':
    case 'networks.invalidLabel':
    case 'networks.invalidServiceUrl':
    case 'networks.checkExplorer':
    case 'networks.invalidSymbol':
      return reason.message
    default:
      return fallback
  }
}

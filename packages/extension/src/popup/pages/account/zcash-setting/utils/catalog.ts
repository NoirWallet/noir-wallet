import type { MessageKey } from '@/i18n'
import type {
  AccountNetworksCatalogView,
  AccountNetworksView,
  AccountNetworkView
} from '@/services/account/account-networks-client'

export type ResolvedZcashCatalog =
  | {
      readonly ok: true
      readonly network: AccountNetworkView
      readonly active: boolean
      readonly canRotateShielded: boolean
    }
  | {
      readonly ok: false
      readonly error: MessageKey
    }

export function canRotateShieldedAddress(entry: AccountNetworksView): boolean {
  return (
    entry.walletSource.kind === 'software' ||
    (entry.walletSource.kind === 'hardware' &&
      entry.walletSource.hardware.capabilities.includes('zcash'))
  )
}

export function resolveZcashCatalog(
  catalog: AccountNetworksCatalogView | null | undefined,
  walletId: string,
  accountId: string
): ResolvedZcashCatalog {
  const entry = catalog?.accounts.find(
    candidate => candidate.walletId === walletId && candidate.accountId === accountId
  )
  if (!entry) {
    return { ok: false, error: 'networks.zcashUnavailable' }
  }

  const network = entry.networks.find(candidate => candidate.chain.family === 'zcash')
  if (!network) {
    return { ok: false, error: 'networks.zcashUnavailable' }
  }

  return {
    ok: true,
    network,
    active: entry.active,
    canRotateShielded: canRotateShieldedAddress(entry)
  }
}

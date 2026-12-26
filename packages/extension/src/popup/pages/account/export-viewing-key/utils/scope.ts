import { supportsZcashViewingKeyExport } from '@/core/wallet/account-network-selection'
import { getAccountDisplayName } from '@/lib/format'
import type { Network, WalletItem } from '@/types'

export type UnavailableExportViewingKeyScope = {
  readonly kind: 'unavailable'
}

export type ReadyExportViewingKeyScope = {
  readonly kind: 'ready'
  readonly walletId: string
  readonly accountId: string
  readonly accountName: string
  readonly network: Network
  readonly remountKey: string
}

export type ExportViewingKeyScope = UnavailableExportViewingKeyScope | ReadyExportViewingKeyScope

export function resolveExportViewingKeyScope(input: {
  readonly walletId: string | null
  readonly accountId: string | null
  readonly wallets: readonly WalletItem[]
  readonly accountDisplayNames: Record<string, string>
  readonly network: Network
  readonly locationKey: string
}): ExportViewingKeyScope {
  const wallet = input.wallets.find(item => item.id === input.walletId)
  const account = wallet?.accounts.find(item => item.id === input.accountId)
  if (!wallet || !account || !supportsZcashViewingKeyExport(wallet, account, input.network)) {
    return { kind: 'unavailable' }
  }

  return {
    kind: 'ready',
    walletId: wallet.id,
    accountId: account.id,
    accountName: getAccountDisplayName(
      wallet.id,
      account.id,
      account.name,
      input.accountDisplayNames
    ),
    network: input.network,
    remountKey: JSON.stringify([input.locationKey, input.network, wallet.id, account.id])
  }
}

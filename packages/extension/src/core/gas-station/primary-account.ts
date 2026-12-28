import {
  compareGasStationWalletOrder,
  supportsGasStationSigning,
  type GasStationSigningSource
} from '@/core/gas-station/signing'

export type GasStationCatalogAccount = {
  readonly walletId: string
  readonly accountId: string
  readonly accountIndex: number
  readonly walletCreatedAt?: number
  readonly walletSource: GasStationSigningSource
  readonly networks?: readonly {
    readonly chain?: { readonly family: string }
    readonly chainId?: string
    readonly addresses?: readonly { readonly value: string }[]
  }[]
}

function catalogNetworkFamily(network: {
  readonly chain?: { readonly family: string }
  readonly chainId?: string
}): string | null {
  if (network.chain?.family) return network.chain.family
  if (network.chainId?.startsWith('eip155:')) return 'evm'
  if (network.chainId?.startsWith('solana:')) return 'solana'
  if (network.chainId?.startsWith('near:')) return 'near'
  return null
}

function catalogWalletCanSign(
  source: GasStationSigningSource,
  account: GasStationCatalogAccount
): boolean {
  if (!supportsGasStationSigning(source)) return false
  if (source?.kind === 'software') return true
  const family =
    source?.kind === 'private-key' && source.chainFamily === 'eip155'
      ? 'evm'
      : source?.kind === 'private-key'
        ? source.chainFamily
        : null
  if (!family) return false
  return Boolean(
    account.networks?.some(
      network => catalogNetworkFamily(network) === family && (network.addresses?.length ?? 0) > 0
    )
  )
}

export function resolveGasStationPrimaryAccountFromCatalog(
  catalog: { readonly accounts: readonly GasStationCatalogAccount[] } | null | undefined
): { readonly walletId: string; readonly accountId: string } | null {
  if (!catalog) return null
  const wallets = new Map<
    string,
    {
      walletId: string
      createdAt: number
      source: GasStationSigningSource
      account: GasStationCatalogAccount
    }
  >()
  for (const account of catalog.accounts) {
    if (account.accountIndex !== 0) continue
    const current = wallets.get(account.walletId)
    if (current) continue
    wallets.set(account.walletId, {
      walletId: account.walletId,
      createdAt: account.walletCreatedAt ?? Number.MAX_SAFE_INTEGER,
      source: account.walletSource,
      account
    })
  }
  const ordered = [...wallets.values()].sort(compareGasStationWalletOrder)
  for (const wallet of ordered) {
    if (!catalogWalletCanSign(wallet.source, wallet.account)) continue
    return { walletId: wallet.walletId, accountId: wallet.account.accountId }
  }
  return null
}

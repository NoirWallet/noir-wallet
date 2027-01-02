import type { LedgerChainFamily } from './ledger-hardware-credential'

export function isLedgerAccountSource(
  keySource: string | undefined,
  source?: { readonly kind: string; readonly hardware?: { readonly vendor?: string } }
): boolean {
  return (
    keySource === 'ledger' || (source?.kind === 'hardware' && source.hardware?.vendor === 'ledger')
  )
}

export interface LedgerImportedAccountLookup {
  readonly walletId: string
  readonly accountDisplayName: string
  readonly chains: readonly {
    readonly family: LedgerChainFamily
    readonly addresses: readonly string[]
  }[]
}

export function importedLedgerWalletName(
  accounts: readonly LedgerImportedAccountLookup[],
  candidate: { readonly family: LedgerChainFamily; readonly address: string },
  ignoreWalletId?: string
): string | null {
  if (candidate.address === '') return null
  const expected = candidate.family === 'evm' ? candidate.address.toLowerCase() : candidate.address
  for (const account of accounts) {
    if (ignoreWalletId !== undefined && account.walletId === ignoreWalletId) continue
    for (const chain of account.chains) {
      if (chain.family !== candidate.family) continue
      for (const address of chain.addresses) {
        const actual = candidate.family === 'evm' ? address.toLowerCase() : address
        if (actual !== '' && actual === expected) return account.accountDisplayName
      }
    }
  }
  return null
}

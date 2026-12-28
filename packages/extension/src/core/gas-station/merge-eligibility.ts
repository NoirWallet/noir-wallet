import type { PrivateKeyFamily } from '@/config/multichain-feature-flags'
import { supportsGasStationSigning } from '@/core/gas-station/signing'

export type GasStationMergeWalletSource =
  | Readonly<{ kind: 'software' }>
  | Readonly<{
      kind: 'private-key'
      chainFamily: PrivateKeyFamily
    }>
  | Readonly<{ kind: 'hardware' }>
  | null
  | undefined

/** Non-primary wallets that can sign Gas Station keep a separate ledger and token. */
export function isGasStationMergeSourceWallet(input: {
  readonly mainWalletId: string | null | undefined
  readonly walletId: string | null | undefined
  readonly walletSource: GasStationMergeWalletSource
}): boolean {
  if (!input.mainWalletId || !input.walletId || input.walletId === input.mainWalletId) return false
  return supportsGasStationSigning(input.walletSource)
}

export function hasMergeableGasStationBalance(balance: string): boolean {
  return /^-?\d+(?:\.\d+)?$/.test(balance) && !/^-?0+(?:\.0+)?$/.test(balance)
}

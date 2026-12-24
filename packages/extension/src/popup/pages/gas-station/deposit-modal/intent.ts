/** User-controlled deposit inputs. Live balance, price, and quote refreshes are excluded. */
export interface GasStationDepositIntent {
  readonly network: string
  readonly walletId: string | null
  readonly accountId: string | null
  readonly amount: string
  readonly selectedAssetId: string | null
  readonly selectedFundingSource: string | null
  readonly selectedWalletId: string | null
  readonly selectedAccountId: string | null
}

export function gasStationDepositIntentKey(intent: GasStationDepositIntent): string {
  return JSON.stringify([
    intent.network,
    intent.walletId,
    intent.accountId,
    intent.amount,
    intent.selectedAssetId,
    intent.selectedFundingSource,
    intent.selectedWalletId,
    intent.selectedAccountId
  ])
}

export function isCurrentGasStationDepositIntent(
  started: GasStationDepositIntent,
  current: GasStationDepositIntent
): boolean {
  return gasStationDepositIntentKey(started) === gasStationDepositIntentKey(current)
}

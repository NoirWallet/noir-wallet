import type { GasStationWithdrawalIntent } from './withdrawal-intent'

export type AssetIntent = {
  asset_id: string
  recipient: string
  amount: string
  chain?: never
  token?: never
}

export type StablecoinIntent = GasStationWithdrawalIntent & { asset_id?: never }
export type WithdrawalIntent = StablecoinIntent | AssetIntent

export function isAssetIntent(intent: WithdrawalIntent): intent is AssetIntent {
  return typeof intent.asset_id === 'string'
}

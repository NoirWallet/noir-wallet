export interface GasStationWithdrawalIntent {
  chain: string
  token: 'USDC' | 'USDT'
  recipient: string
  amount: string
}

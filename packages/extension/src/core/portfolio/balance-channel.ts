export type BalanceChannel = 'portfolio' | 'bitcoin' | 'zcash' | 'confidential'

export function isBalanceChannel(value: unknown): value is BalanceChannel {
  return (
    value === 'portfolio' || value === 'bitcoin' || value === 'zcash' || value === 'confidential'
  )
}

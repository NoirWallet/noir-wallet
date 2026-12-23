import { getNoirWallet, type FundingSource } from '@noir-wallet/sdk'

export async function sendZec(to: string, amount: string, fundingSource: FundingSource) {
  const wallet = getNoirWallet()
  if (!wallet) throw new Error('Noir Wallet is unavailable')

  return wallet.zcash.sendTransaction({ to, amount, fundingSource })
}

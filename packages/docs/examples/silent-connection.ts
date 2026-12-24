import { getNoirWallet } from '@noir-wallet/sdk'

export async function getExistingConnection() {
  const wallet = getNoirWallet()
  if (!wallet) return null

  return wallet.zcash.getAccounts()
}

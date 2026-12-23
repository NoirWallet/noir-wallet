import { getNoirWallet } from '@noir-wallet/sdk'

export async function connectNoirWallet() {
  const wallet = getNoirWallet()
  if (!wallet) {
    throw new Error('Install Noir Wallet to continue')
  }

  return wallet.zcash.connect()
}

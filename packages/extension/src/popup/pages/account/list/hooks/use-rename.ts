import { nativeHardwareWalletClient } from '@/services/hardware/native-hardware-wallet-client'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'

export function useRename() {
  const renameWallet = async (walletId: string, name: string) => {
    await nativeHardwareWalletClient.renameWallet(walletId, name)
  }

  const renameAccount = async (walletId: string, accountId: string, name: string) => {
    await zcashWalletRuntimeClient.renameAccount(walletId, accountId, name)
  }

  return {
    renameWallet,
    renameAccount
  }
}

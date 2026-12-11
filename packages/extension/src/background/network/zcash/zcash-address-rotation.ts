import type { WalletAccountContext } from '@/core/wallet/account-scope'
import { dappHandler } from '../../dapp/shared/dapp-handler'
import { backgroundZcashWalletRuntime } from './zcash-wallet-runtime'

export async function rotateZcashShieldedAddress(
  { walletId, accountId }: WalletAccountContext,
  dependencies: {
    withAccountOperation: <T>(walletId: string, operation: () => Promise<T>) => Promise<T>
    assertActiveAccount: (walletId: string, accountId: string) => Promise<void>
    prepareAccount: (walletId: string, accountId: string) => Promise<unknown>
  }
) {
  return dependencies.withAccountOperation(walletId, async () => {
    await dependencies.assertActiveAccount(walletId, accountId)
    await dependencies.prepareAccount(walletId, accountId)
    const addresses = await backgroundZcashWalletRuntime.rotateShieldedReceiveAddress(
      walletId,
      accountId
    )
    await dappHandler.notifyAccountAddressesChanged({
      walletId,
      accountId,
      accounts: { transparent: addresses.transparent, shielded: addresses.shielded }
    })
    return addresses
  })
}

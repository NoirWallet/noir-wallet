import { useAccountDataStore } from '@/store/account-data-store'
import { useWalletStore } from '@/store/wallet-store'
import { backgroundZcashWalletRuntime } from '../../chains/zcash/zcash-wallet-runtime'
import { resolveFourMemePayerAccount } from './payer'
import { getFourMemeReceivingAddress, readShieldedAddress } from './shield'
import { ShieldProviderError } from '@/core/dapp/shield-provider'
import type { FourMemeScope } from '@/core/dapp/four-meme/params'
import type { FourMemeQuoteWallet } from '@/services/dapp/four-meme/quote'

async function readLegacyAddress(scope: FourMemeScope): Promise<string> {
  const account = useWalletStore.getState().getAccount(scope.keyDomainId, scope.accountId)
  const transparent = account?.addresses?.transparent
  if (typeof transparent !== 'string' || transparent.length === 0) {
    throw new ShieldProviderError(4100, 'The current account has no legacy Zcash address.')
  }
  return transparent
}

async function readShieldedBalance(scope: FourMemeScope): Promise<string> {
  try {
    await backgroundZcashWalletRuntime.refreshBalances(scope.keyDomainId, {
      canApply: () => true
    })
  } catch {
    // Use the last cached shielded balance when a refresh cannot run.
  }
  const cached = useAccountDataStore
    .getState()
    .getBalance(scope.network, scope.keyDomainId, scope.accountId)
  return typeof cached?.shielded === 'string' ? cached.shielded : '0'
}

export const fourMemeQuoteWallet: FourMemeQuoteWallet = {
  getFourMemeReceivingAddress,
  readShieldedAddress,
  readLegacyAddress,
  readShieldedBalance,
  resolveFourMemePayerAccount
}

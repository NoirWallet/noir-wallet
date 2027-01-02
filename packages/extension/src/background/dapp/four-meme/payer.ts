import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { parseEvmAccountBinding } from '@/core/chains/evm/account-binding'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { ShieldProviderError } from '@/core/dapp/shield-provider'
import { FOUR_MEME_CHAIN_ID } from '@/core/dapp/four-meme/origin'
import type { FourMemeScope } from '@/core/dapp/four-meme/params'

const repository = new IndexedDbStorageV2Repository()

export interface FourMemePayerAccount {
  readonly address: string
  readonly addressIndex: number
}

/** Resolve the connected account's BNB Chain main address used to pay the MCA fee. */
export async function resolveFourMemePayerAccount(
  scope: FourMemeScope
): Promise<FourMemePayerAccount> {
  const snapshot = await readActiveStorageV2Snapshot(repository)
  const chainAccount = snapshot?.chainAccounts.find(
    item =>
      item.scope.keyDomainId === scope.keyDomainId &&
      item.scope.accountId === scope.accountId &&
      item.scope.chainId === FOUR_MEME_CHAIN_ID &&
      item.identity.kind === 'account-identifier' &&
      /^0x[0-9a-fA-F]{40}$/.test(item.identity.value)
  )
  if (!chainAccount) {
    throw new ShieldProviderError(4100, 'The current account has no BNB Chain address.')
  }
  const binding = parseEvmAccountBinding(chainAccount, chainAccount.scope.chainId)
  return Object.freeze({
    address: binding.address,
    addressIndex: binding.addressIndex
  })
}

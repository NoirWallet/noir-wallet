import { resolveKeyDomain } from '@/core/accounts/application'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import type { TaskFundingFamily } from '@/services/task'
import { formatWalletNameAtIndex, getAccountDisplayName } from '@/lib/format'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import type { StorageV2ReadRepository } from '@/core/storage/storage-v2-repository'
import { isDAppNetworkEnabled } from '../dapp-chain-account-catalog'
import type { WorkbenchAccount } from './workbench-dapp-handler'

const BSC_CHAIN_ID = 'eip155:56'

export interface ActiveTaskAccount extends WorkbenchAccount {
  // The task chains enabled on the account, at least one: evm is BSC.
  readonly families: readonly TaskFundingFamily[]
}

/**
 * The active account as the workbench and Shield funding see it. Wallet metadata stays readable
 * while the wallet is locked, so the page can poll this. Task addresses derive from keys inside the
 * wallet, so only recovery phrase accounts qualify, with BSC or Solana enabled. The scope is the
 * same whichever of them is.
 */
export async function readActiveWorkbenchAccount(
  repository: Pick<StorageV2ReadRepository, 'getActivePointer' | 'getSnapshot'>,
  solanaChainId: string
): Promise<ActiveTaskAccount | null> {
  const snapshot = await readActiveStorageV2Snapshot(repository)
  const active = snapshot?.manifest.activeAccount
  if (!snapshot || !active) return null
  const accounts = snapshot.accounts.filter(
    account => account.keyDomainId === active.keyDomainId && account.id === active.accountId
  )
  if (accounts.length !== 1) throw new Error('Active Account metadata is missing or ambiguous')
  const keyDomain = resolveKeyDomain(snapshot.keyDomains, active.keyDomainId)
  if (keyDomain.source.kind !== 'software') return null
  const solanaAccounts = snapshot.chainAccounts.filter(
    chainAccount =>
      chainAccount.scope.keyDomainId === active.keyDomainId &&
      chainAccount.scope.accountId === active.accountId &&
      chainAccount.scope.chainId === solanaChainId
  )
  if (solanaAccounts.length > 1) {
    throw new Error('Active Account has ambiguous Solana ChainAccounts')
  }
  const enabled = (family: TaskFundingFamily, chainId: string) =>
    isDAppNetworkEnabled(keyDomain.source, active.keyDomainId, active.accountId, family, chainId)
  const families: TaskFundingFamily[] = []
  if (await enabled('evm', BSC_CHAIN_ID)) families.push('evm')
  if (solanaAccounts.length === 1 && (await enabled('solana', solanaChainId))) {
    families.push('solana')
  }
  if (families.length === 0) return null
  const walletOrder = [...snapshot.keyDomains].sort(
    (left, right) =>
      left.createdAt - right.createdAt || String(left.id).localeCompare(String(right.id))
  )
  return Object.freeze({
    scope: Object.freeze({
      network: DEFAULT_NETWORK,
      keyDomainId: String(active.keyDomainId),
      accountId: String(active.accountId),
      accountIndex: accounts[0].accountIndex
    }),
    walletName: formatWalletNameAtIndex(
      keyDomain.displayName,
      walletOrder.findIndex(item => item.id === keyDomain.id)
    ),
    accountName: getAccountDisplayName(
      String(active.keyDomainId),
      String(active.accountId),
      accounts[0].displayName,
      {}
    ),
    families: Object.freeze(families)
  })
}

import { listKeySourceAllowedAccountScopes } from '@/core/accounts/application'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'

export async function loadTransactionMonitorScopes(
  repository: Parameters<typeof readActiveStorageV2Snapshot>[0],
  chain: Pick<Parameters<typeof listKeySourceAllowedAccountScopes>[0], 'chainId' | 'family'>
) {
  const snapshot = await readActiveStorageV2Snapshot(repository)
  if (!snapshot) return Object.freeze([])
  return listKeySourceAllowedAccountScopes({
    ...chain,
    keyDomains: snapshot.keyDomains,
    chainAccounts: snapshot.chainAccounts
  })
}

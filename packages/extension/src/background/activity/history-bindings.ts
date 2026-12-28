import { keySourceSupportsChainFamily, resolveKeyDomain } from '@/core/accounts/application'
import type { ActivityScope } from '@/core/activity'
import type { ChainFamily } from '@/core/chains/registry'
import type { StorageV2ReadRepository } from '@/core/storage/storage-v2-repository'

export type ActivityStorageRepository = Pick<
  StorageV2ReadRepository,
  'getActivePointer' | 'getSnapshot'
>

export interface HistoryReaderContext {
  readonly storageRepository: ActivityStorageRepository
  readonly onHistoryRead?: (
    scope: ActivityScope,
    chainId: string,
    mode?: 'main' | 'private'
  ) => void
}

export async function resolveChainAddress(
  storageRepository: ActivityStorageRepository,
  scope: ActivityScope,
  family: ChainFamily,
  chainId: string
): Promise<string | null> {
  const pointer = await storageRepository.getActivePointer()
  if (!pointer) return null
  const snapshot = await storageRepository.getSnapshot(pointer.generationId)
  if (!snapshot) return null
  try {
    const resolved = resolveKeyDomain(snapshot.keyDomains, scope.keyDomainId)
    if (!keySourceSupportsChainFamily(resolved.source, family)) return null
  } catch {
    return null
  }
  const chainAccount = snapshot.chainAccounts.find(
    candidate =>
      candidate.scope.keyDomainId === scope.keyDomainId &&
      candidate.scope.accountId === scope.accountId &&
      candidate.scope.chainId === chainId &&
      candidate.identity.kind === 'account-identifier'
  )
  return chainAccount?.identity.value ?? null
}

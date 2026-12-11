import { parseAccountId } from '@/core/accounts/domain'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'

import { ActivityHistoryCache } from '@/background/activity/activity-history-cache'

export async function publishNearIdentityChange(change: {
  readonly keyDomainId: string
  readonly accountId: string
}): Promise<void> {
  const scope = {
    keyDomainId: parseKeyDomainId(change.keyDomainId),
    accountId: parseAccountId(change.accountId)
  }
  await new ActivityHistoryCache(DEFAULT_NETWORK).clearNearItems(scope).catch(() => undefined)
  const { createBackgroundNearDAppHandler } = await import('@/background/dapp/near/near-dapp')
  await createBackgroundNearDAppHandler()
    .notifyAccountsChanged()
    .catch(() => undefined)
}

import type { NearIntentsOrder, NearIntentsViewer } from '@/services/clients/near-intents/types'
import { NearIntentsStatusClient, type NearIntentsAccount } from './client'
import type { NearIntentsChallenge } from '@/services/clients/near-intents/types/near-intents'
import { hasNearIntentsWalletAccount, resolveNearIntentsSigner } from './signing'
import { nearIntentsStatusTokens } from './tokens'
import { ONE_CLICK_API_URL } from '@/services/clients/near-intents/constants'

export { resolveZcashNearIntentsViewer } from './signing'

const client = new NearIntentsStatusClient({
  tokens: nearIntentsStatusTokens,
  resolveSigner: resolveNearIntentsSigner
})

export async function authorizeNearIntentsOrderOwner(
  scope: NearIntentsAccount & { readonly viewer: NearIntentsViewer },
  sign: (challenge: NearIntentsChallenge) => Promise<Record<string, string>>
): Promise<void> {
  if (
    scope.network !== 'mainnet' ||
    !(await hasNearIntentsWalletAccount(scope)) ||
    !(await client.authorizeOwner({ ...scope, endpoint: ONE_CLICK_API_URL }, sign))
  ) {
    throw new Error('Could not authorize access to the Confidential order.')
  }
}

type NearIntentsStatusQuery = NearIntentsAccount & {
  readonly order: NearIntentsOrder
  readonly signal?: AbortSignal
}

export async function queryNearIntentsOrderStatus(
  input: NearIntentsStatusQuery
): Promise<unknown | null> {
  const { network, walletId, accountId, order, signal } = input
  if (network !== 'mainnet' || !order.viewer || !(await hasNearIntentsWalletAccount(input)))
    return null
  return client.query(
    { network, walletId, accountId, endpoint: ONE_CLICK_API_URL, viewer: order.viewer },
    order,
    signal
  )
}

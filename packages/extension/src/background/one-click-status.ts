import type { OneClickOrder, OneClickViewer } from '@/services/clients/near-intents/types'
import { OneClickStatusClient, type OneClickAccount } from './one-click-status-client'
import type { OneClickChallenge } from '@/services/swap/one-click-status-api'
import { hasOneClickWalletAccount, resolveOneClickSigner } from './one-click-status-signing'
import { oneClickStatusTokens } from './one-click-status-tokens'
import { ONE_CLICK_API_URL } from '@/services/clients/near-intents/constants'

export { resolveZcashOneClickViewer } from './one-click-status-signing'

const client = new OneClickStatusClient({
  tokens: oneClickStatusTokens,
  resolveSigner: resolveOneClickSigner
})

export async function authorizeOneClickOrderOwner(
  scope: OneClickAccount & { readonly viewer: OneClickViewer },
  sign: (challenge: OneClickChallenge) => Promise<Record<string, string>>
): Promise<void> {
  if (
    scope.network !== 'mainnet' ||
    !(await hasOneClickWalletAccount(scope)) ||
    !(await client.authorizeOwner({ ...scope, endpoint: ONE_CLICK_API_URL }, sign))
  ) {
    throw new Error('Could not authorize access to the Confidential order.')
  }
}

type OneClickStatusQuery = OneClickAccount & {
  readonly order: OneClickOrder
  readonly signal?: AbortSignal
}

export async function queryOneClickOrderStatus(
  input: OneClickStatusQuery
): Promise<unknown | null> {
  const { network, walletId, accountId, order, signal } = input
  if (network !== 'mainnet' || !order.viewer || !(await hasOneClickWalletAccount(input)))
    return null
  return client.query(
    { network, walletId, accountId, endpoint: ONE_CLICK_API_URL, viewer: order.viewer },
    order,
    signal
  )
}

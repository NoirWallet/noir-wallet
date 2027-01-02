import { NearRpcError, type NearAccessKeySnapshot } from '@/infrastructure/chains/near'

import type { NearAccountAccessObservation } from './near-named-account'

export async function readNearCreationAccessKey(
  rpc: {
    getAccessKey(
      accountId: string,
      publicKey: string,
      signal?: AbortSignal
    ): Promise<NearAccessKeySnapshot | null>
  },
  accountId: string,
  publicKey: string,
  signal?: AbortSignal
): Promise<NearAccountAccessObservation> {
  try {
    const accessKey = await rpc.getAccessKey(accountId, publicKey, signal)
    if (!accessKey) return 'present'
    return accessKey.permission.kind === 'full-access' ? 'full-access' : 'present'
  } catch (error) {
    if (signal?.aborted) throw error
    if (error instanceof NearRpcError && error.code === 'account-not-found') {
      return 'missing-account'
    }
    return 'unknown'
  }
}

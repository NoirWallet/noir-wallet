import {
  NearRpcError,
  type NearAccountSnapshot,
  type NearAccessKeySnapshot
} from '@/infrastructure/chains/near'

import type { NearAccountAccessObservation } from './near-named-account'

export interface NearAccountAccessReader {
  getAccessKey(accountId: string, publicKey: string): Promise<NearAccessKeySnapshot | null>
  getAccount(accountId: string): Promise<NearAccountSnapshot | null>
}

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

export async function observeNearAccountAccess(
  rpc: NearAccountAccessReader,
  accountId: string,
  publicKey: string
): Promise<NearAccountAccessObservation> {
  let accessKey: NearAccessKeySnapshot | null
  try {
    accessKey = await rpc.getAccessKey(accountId, publicKey)
  } catch (error) {
    if (error instanceof NearRpcError && error.code === 'account-not-found') {
      return 'missing-account'
    }
    return 'unknown'
  }
  if (accessKey) {
    return accessKey.permission.kind === 'full-access' ? 'full-access' : 'present'
  }
  // The access-key query reports a missing key both when the account does not
  // exist and when the account exists without this key. view_account separates them.
  try {
    return (await rpc.getAccount(accountId)) === null ? 'missing-account' : 'present'
  } catch {
    return 'unknown'
  }
}

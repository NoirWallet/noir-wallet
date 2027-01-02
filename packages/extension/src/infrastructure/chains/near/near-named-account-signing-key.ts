import {
  isNearImplicitAccountId,
  nearImplicitAccountIdFromPublicKey
} from '@/core/chains/near/identifiers'
import { NearTransferError } from './near-transfer-preparer'
import type { NearReadRpc } from './near-rpc-types'

function isDerivedImplicitSigner(accountId: string, publicKey: string): boolean {
  if (!isNearImplicitAccountId(accountId)) return false
  try {
    return nearImplicitAccountIdFromPublicKey(publicKey) === accountId
  } catch {
    return false
  }
}

export async function assertNearNamedAccountSigningKey(input: {
  readonly rpc: Pick<NearReadRpc, 'getAccessKey'>
  readonly accountId: string
  readonly publicKey: string
  readonly signal?: AbortSignal
}): Promise<void> {
  if (isDerivedImplicitSigner(input.accountId, input.publicKey)) return
  const accessKey = await input.rpc.getAccessKey(input.accountId, input.publicKey, input.signal)
  if (accessKey === null) {
    throw new NearTransferError(
      'access-key-not-found',
      'The derived NEAR access key is not registered on the sender account'
    )
  }
  if (accessKey.permission.kind !== 'full-access') {
    throw new NearTransferError(
      'access-key-not-full-access',
      'NEAR transactions require a full-access key'
    )
  }
}

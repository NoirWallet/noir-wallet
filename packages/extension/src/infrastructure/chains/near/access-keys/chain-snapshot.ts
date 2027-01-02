import { readNearChainPublicKey, type NearChainAccessKey } from '@/core/chains/near/access-keys'

import type { NearAccessKeyListSnapshot } from '../near-rpc-types'

export function nearChainAccessKeysFromList(
  list: NearAccessKeyListSnapshot
): readonly NearChainAccessKey[] {
  if (typeof list !== 'object' || list === null || !Array.isArray(list.keys)) {
    throw new Error('NEAR access key list is invalid')
  }
  return Object.freeze(
    list.keys.map(key => {
      const permission = key.permission.kind
      if (permission !== 'full-access' && permission !== 'function-call') {
        throw new Error('NEAR access key permission is invalid')
      }
      // readNearChainPublicKey keeps ml-dsa-65-hash as a hash. It does not invent a full key.
      return Object.freeze({
        publicKey: readNearChainPublicKey(key.publicKey).publicKey,
        permission,
        nonce: key.nonce
      })
    })
  )
}

import type { NearChainAccessKey } from './model'
import { readNearChainPublicKey } from './chain-public-key'

export type NearSecurityStatus = 'classical' | 'quantum-ready' | 'post-quantum-protected'

export function nearSecurityStatus(chainKeys: readonly NearChainAccessKey[]): NearSecurityStatus {
  if (!Array.isArray(chainKeys)) throw new Error('NEAR chain access keys must be a list')
  let mlDsa = false
  let classical = false
  for (const entry of chainKeys) {
    if (typeof entry !== 'object' || entry === null) {
      throw new Error('NEAR chain access key is invalid')
    }
    if (entry.permission !== 'full-access' && entry.permission !== 'function-call') {
      throw new Error('NEAR chain access key permission is invalid')
    }
    if (entry.permission !== 'full-access') continue
    const key = readNearChainPublicKey(entry.publicKey)
    if (key.form === 'ml-dsa-65' || key.form === 'ml-dsa-65-hash') mlDsa = true
    else classical = true
  }
  if (!mlDsa) return 'classical'
  if (classical) return 'quantum-ready'
  return 'post-quantum-protected'
}

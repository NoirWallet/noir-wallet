import type { NearAccessKeyRecord, NearAccessKeyScheme } from './access-keys/model'

const NEAR_IMPLICIT_ACCOUNT = /^[0-9a-f]{64}$/

export interface NearMessageKeyFacts {
  readonly nearAccountId: string | null
  readonly privateKeyScheme: NearAccessKeyScheme | null
  readonly primaryScheme: NearAccessKeyScheme | null
  readonly ed25519FullAccessOnChain: boolean
}

export function nearMessageKeyFactsFromRecords(input: {
  readonly nearAccountId: string | null
  readonly privateKeyScheme?: NearAccessKeyScheme | null
  readonly records: readonly NearAccessKeyRecord[]
  readonly primaryPublicKey: string | null
}): NearMessageKeyFacts {
  const primary = input.primaryPublicKey
    ? input.records.find(record => record.publicKey === input.primaryPublicKey)
    : undefined
  return Object.freeze({
    nearAccountId: input.nearAccountId,
    privateKeyScheme: input.privateKeyScheme ?? null,
    primaryScheme: primary?.scheme ?? null,
    ed25519FullAccessOnChain: input.records.some(
      record => record.scheme === 'ed25519' && record.addedAt !== undefined
    )
  })
}

export function nearAccessKeyChainId(value: string): 'near:mainnet' | 'near:testnet' | null {
  return value === 'near:mainnet' || value === 'near:testnet' ? value : null
}

/**
 * NEP-413 intents and Shield login need an ed25519 key.
 * An implicit account is outside this gate. A confirmed on-chain ed25519
 * full-access key clears it. A local-only ed25519 record does not.
 */
export function nearEd25519MessageBlocked(facts: NearMessageKeyFacts): boolean {
  if (facts.nearAccountId !== null && NEAR_IMPLICIT_ACCOUNT.test(facts.nearAccountId)) {
    return false
  }
  if (facts.ed25519FullAccessOnChain) return false
  return facts.privateKeyScheme === 'ml-dsa-65' || facts.primaryScheme === 'ml-dsa-65'
}

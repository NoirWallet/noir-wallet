import type { NearAccessKeyRecord, NearAccessKeyScheme } from './access-keys/model'

export interface NearMessageKeyFacts {
  readonly nearAccountId: string | null
  readonly privateKeyScheme: NearAccessKeyScheme | null
  readonly primaryScheme: NearAccessKeyScheme | null
  readonly ed25519FullAccessOnChain: boolean
  readonly ed25519KeyOnDevice: boolean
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
    ),
    ed25519KeyOnDevice: input.records.some(record => record.scheme === 'ed25519')
  })
}

export function nearAccessKeyChainId(value: string): 'near:mainnet' | 'near:testnet' | null {
  return value === 'near:mainnet' || value === 'near:testnet' ? value : null
}

// 交易和 NEP-413 都由生效 key 签名。没有 primary 记录时才看私钥类型。
// 链上另有 ed25519，或账户 id 是隐式 hex，都不能改去签那把 ed25519。
export function nearEd25519MessageBlocked(facts: NearMessageKeyFacts): boolean {
  const scheme = facts.primaryScheme ?? facts.privateKeyScheme
  return scheme === 'ml-dsa-65'
}

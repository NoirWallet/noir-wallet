import { readNearChainPublicKey } from './chain-public-key'

export const NEAR_ACCESS_KEY_ACTION_ERROR_CODES = Object.freeze([
  'hash-only-public-key',
  'invalid-public-key'
] as const)

export type NearAccessKeyActionErrorCode = (typeof NEAR_ACCESS_KEY_ACTION_ERROR_CODES)[number]

const ACTION_ERROR_MESSAGE: Readonly<Record<NearAccessKeyActionErrorCode, string>> = Object.freeze({
  'hash-only-public-key': 'NEAR add and delete key actions require the full public key',
  'invalid-public-key': 'NEAR access key must be a full ed25519 or ML-DSA-65 public key'
})

export class NearAccessKeyActionError extends Error {
  readonly code: NearAccessKeyActionErrorCode

  constructor(code: NearAccessKeyActionErrorCode) {
    super(ACTION_ERROR_MESSAGE[code])
    this.name = 'NearAccessKeyActionError'
    this.code = code
  }
}

export interface NearAddFullAccessKeyAction {
  readonly type: 'addKey'
  readonly publicKey: string
  readonly nonce: '0'
  readonly permission: { readonly type: 'fullAccess' }
}

export interface NearDeleteKeyAction {
  readonly type: 'deleteKey'
  readonly publicKey: string
}

export function buildNearAddFullAccessKeyAction(publicKey: string): NearAddFullAccessKeyAction {
  return Object.freeze({
    type: 'addKey',
    publicKey: requireFullPublicKey(publicKey),
    nonce: '0',
    permission: Object.freeze({ type: 'fullAccess' })
  })
}

export function buildNearDeleteKeyAction(publicKey: string): NearDeleteKeyAction {
  return Object.freeze({
    type: 'deleteKey',
    publicKey: requireFullPublicKey(publicKey)
  })
}

function requireFullPublicKey(value: string): string {
  // AddKey 和 DeleteKey 的 borsh 要写入完整公钥。只有 hash 时这两笔 action 都组不出来。
  if (typeof value === 'string' && value.startsWith('ml-dsa-65-hash:')) {
    throw new NearAccessKeyActionError('hash-only-public-key')
  }
  try {
    const key = readNearChainPublicKey(value)
    if (key.form === 'ed25519' || key.form === 'ml-dsa-65') return key.publicKey
  } catch {
    throw new NearAccessKeyActionError('invalid-public-key')
  }
  throw new NearAccessKeyActionError('invalid-public-key')
}

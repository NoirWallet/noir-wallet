import { parseNearAccountId } from '../identifiers'
import { parseNearAnyPublicKey } from '../keys/public-key'
import { readNearChainPublicKey } from './chain-public-key'

const ORIGIN = {
  mainnet: 'https://api.nearblocks.io',
  testnet: 'https://api-testnet.nearblocks.io'
} as const

export function nearBlocksApiOrigin(network: keyof typeof ORIGIN): string {
  return ORIGIN[network]
}

const TX_HASH = /^[1-9A-HJ-NP-Za-km-z]{32,64}$/

export interface NearMlDsaPublicKeyLookup {
  readonly network: 'mainnet' | 'testnet'
  readonly accountId: string
  readonly publicKeyHash: string
}

export class NearBlocksMlDsaKeyError extends Error {
  constructor() {
    super('NEAR ML-DSA public key is unavailable')
    this.name = 'NearBlocksMlDsaKeyError'
  }
}

/**
 * Recovers the full ML-DSA public key from the AddKey transaction that created
 * the on-chain hash. The hash itself cannot be submitted in DeleteKey.
 */
export async function resolveNearBlocksMlDsaPublicKey(
  input: NearMlDsaPublicKeyLookup,
  getJson: (url: string) => Promise<unknown>
): Promise<string> {
  const accountId = parseNearAccountId(input.accountId)
  const publicKeyHash = readHash(input.publicKeyHash)
  const origin = ORIGIN[input.network]
  if (!origin) throw new NearBlocksMlDsaKeyError()
  const listed = await readJson(getJson, `${origin}/v3/keys/${encodeURIComponent(publicKeyHash)}`)
  const transactionHash = creationTransaction(listed, accountId, publicKeyHash)
  const transaction = await readJson(getJson, `${origin}/v3/txns/${transactionHash}`)
  return addedPublicKey(transaction, accountId, publicKeyHash, transactionHash)
}

async function readJson(getJson: (url: string) => Promise<unknown>, url: string): Promise<unknown> {
  try {
    return await getJson(url)
  } catch {
    throw new NearBlocksMlDsaKeyError()
  }
}

function readHash(value: string): string {
  try {
    const key = readNearChainPublicKey(value)
    if (key.form === 'ml-dsa-65-hash') return key.publicKey
  } catch {
    throw new NearBlocksMlDsaKeyError()
  }
  throw new NearBlocksMlDsaKeyError()
}

function creationTransaction(value: unknown, accountId: string, publicKeyHash: string): string {
  if (!isRecord(value) || !Array.isArray(value.data)) throw new NearBlocksMlDsaKeyError()
  for (const entry of value.data) {
    if (!isRecord(entry) || entry.account_id !== accountId || entry.public_key !== publicKeyHash) {
      continue
    }
    if (wasDeleted(entry.deleted)) continue
    const created = entry.created
    if (!isRecord(created) || !isTransactionHash(created.transaction_hash)) continue
    return created.transaction_hash
  }
  throw new NearBlocksMlDsaKeyError()
}

function addedPublicKey(
  value: unknown,
  accountId: string,
  publicKeyHash: string,
  transactionHash: string
): string {
  if (!isRecord(value) || !isRecord(value.data)) throw new NearBlocksMlDsaKeyError()
  const data = value.data
  if (data.receiver_account_id !== accountId) throw new NearBlocksMlDsaKeyError()
  if (data.transaction_hash !== transactionHash) throw new NearBlocksMlDsaKeyError()
  if (!Array.isArray(data.actions)) throw new NearBlocksMlDsaKeyError()
  for (const action of data.actions) {
    if (!isRecord(action) || action.action !== 'ADD_KEY' || !isRecord(action.args)) continue
    if (typeof action.args.public_key !== 'string') continue
    const publicKey = fullKeyMatchingHash(action.args.public_key, publicKeyHash)
    if (publicKey) return publicKey
  }
  throw new NearBlocksMlDsaKeyError()
}

function fullKeyMatchingHash(publicKey: string, publicKeyHash: string): string | null {
  try {
    const parsed = parseNearAnyPublicKey(publicKey)
    if (parsed.scheme === 'ml-dsa-65' && parsed.publicKeyHash === publicKeyHash) {
      return parsed.publicKey
    }
  } catch {
    return null
  }
  return null
}

function wasDeleted(value: unknown): boolean {
  return isRecord(value) && isTransactionHash(value.transaction_hash)
}

function isTransactionHash(value: unknown): value is string {
  return typeof value === 'string' && TX_HASH.test(value)
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

import { sameNearChainPublicKey } from './chain-public-key'

const TX_HASH = /^[1-9A-HJ-NP-Za-km-z]{32,64}$/
const DECIMAL = /^(?:0|[1-9][0-9]*)$/
const NONCE_BLOCK_DIVISOR = 1_000_000n

export interface NearAccessKeyCreatedBlockInput {
  readonly publicKey: string
  readonly blocks: Readonly<Record<string, number>>
  readonly chainKeys: readonly { readonly publicKey: string; readonly nonce?: string | null }[]
}

export function parseNearBlocksAccountKeyBlocks(value: unknown): Readonly<Record<string, number>> {
  try {
    return readBlocks(value)
  } catch {
    return {}
  }
}

export function nearAccessKeyCreatedBlock(input: NearAccessKeyCreatedBlockInput): number | null {
  let matched: number | null = null
  for (const [candidate, height] of Object.entries(input.blocks)) {
    if (!sameAccessKey(candidate, input.publicKey)) continue
    if (matched === null || height > matched) matched = height
  }
  if (matched !== null) return matched
  let fromNonce: number | null = null
  for (const key of input.chainKeys) {
    if (!sameAccessKey(key.publicKey, input.publicKey)) continue
    const block = createdBlockFromNonce(key.nonce)
    if (block === null) continue
    if (fromNonce === null || block > fromNonce) fromNonce = block
  }
  return fromNonce
}

function sameAccessKey(left: string, right: string): boolean {
  return sameNearChainPublicKey(left, right) || sameNearChainPublicKey(right, left)
}

function readBlocks(value: unknown): Readonly<Record<string, number>> {
  const blocks: Record<string, number> = {}
  for (const row of keyRows(value)) {
    if (!isRecord(row) || wasDeleted(row.deleted)) continue
    if (typeof row.public_key !== 'string' || !isSafeKey(row.public_key)) continue
    const height = createdBlockHeight(row)
    if (height === null) continue
    const current = blocks[row.public_key]
    if (current === undefined || height > current) blocks[row.public_key] = height
  }
  return blocks
}

function keyRows(value: unknown): readonly unknown[] {
  if (Array.isArray(value)) return value
  if (!isRecord(value)) return []
  if (Array.isArray(value.keys)) return value.keys
  if (Array.isArray(value.data)) return value.data
  if (isRecord(value.data) && Array.isArray(value.data.keys)) return value.data.keys
  return []
}

function createdBlockHeight(entry: Readonly<Record<string, unknown>>): number | null {
  const created = entry.created
  if (isRecord(created)) {
    const block = isRecord(created.block) ? created.block.block_height : created.block_height
    const height = readBlockHeight(block)
    if (height !== null) return height
  }
  return readBlockHeight(entry.block_height)
}

function readBlockHeight(value: unknown): number | null {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) return null
    return value
  }
  if (typeof value !== 'string' || !DECIMAL.test(value)) return null
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed)) return null
  return parsed
}

function createdBlockFromNonce(nonce: string | null | undefined): number | null {
  if (typeof nonce !== 'string' || !DECIMAL.test(nonce)) return null
  const quotient = (BigInt(nonce) + 1n) / NONCE_BLOCK_DIVISOR
  if (quotient > BigInt(Number.MAX_SAFE_INTEGER)) return null
  return Number(quotient)
}

function wasDeleted(value: unknown): boolean {
  return (
    isRecord(value) &&
    typeof value.transaction_hash === 'string' &&
    TX_HASH.test(value.transaction_hash)
  )
}

function isSafeKey(key: string): boolean {
  return key !== '__proto__' && key !== 'constructor' && key !== 'prototype'
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

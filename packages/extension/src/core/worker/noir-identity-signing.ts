import { HDKey } from '@scure/bip32'
import { secp256k1 } from '@noble/curves/secp256k1'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToBase64, bytesToHex } from '@/lib/bytes'

export type GasStationMergeFamily = 'zec' | 'evm' | 'solana' | 'near'

export type GasStationMergeParty = {
  family: GasStationMergeFamily
  address: string
}

export type NoirIdentityIntent =
  | { kind: 'login'; time: number }
  | { kind: 'binding'; time: number; itemsHash: string }
  | {
      kind: 'withdrawal'
      time: number
      idempotency_key: string
      chain: string
      token: string
      amount: string
      recipient: string
      asset_id?: string
    }
  | {
      kind: 'gas'
      time: number
      idempotency_key: string
      chain: string
      amount: string
      recipient: string
    }
  | {
      kind: 'merge'
      time: number
      idempotency_key: string
      from: readonly GasStationMergeParty[]
      to: GasStationMergeParty
    }
  | {
      kind: 'bind-address'
      time: number
      base: string
      family: 'zec'
      address: string
    }

function isGasStationChain(chain: string): boolean {
  return /^(eth|bnb|base|arb|op|pol|sol|near)$/.test(chain)
}

function isGasStationRecipient(chain: string, recipient: string): boolean {
  return chain === 'sol'
    ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(recipient)
    : chain === 'near'
      ? /^[a-z0-9_.-]{2,64}$/.test(recipient)
      : /^0x[0-9a-f]{40}$/.test(recipient)
}

function isAssetWithdrawalRecipient(blockchain: string, recipient: string): boolean {
  const normalized = blockchain.trim().toLowerCase()
  if (normalized === 'sol' || normalized === 'solana')
    return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(recipient)
  if (normalized === 'near') return /^[a-z0-9_.-]{2,64}$/.test(recipient)
  return /^0x[0-9a-f]{40}$/.test(recipient)
}

function isAssetWithdrawalField(value: string, maximum: number): boolean {
  return (
    value.length > 0 &&
    value.length <= maximum &&
    value.trim() === value &&
    !/[\s,]/.test(value) &&
    !/[\u0000-\u001f\u007f-\u009f]/.test(value)
  )
}

export function normalizeGasStationMergeAddress(
  family: GasStationMergeFamily,
  address: string
): string {
  return family === 'solana' ? address : address.toLowerCase()
}

function isGasStationMergeAddress(family: GasStationMergeFamily, address: string): boolean {
  if (family === 'zec') return /^[0-9a-f]{66}$/.test(address)
  if (family === 'evm') return /^0x[0-9a-f]{40}$/.test(address)
  if (family === 'solana') return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)
  return /^[a-z0-9_.-]{2,64}$/.test(address)
}

function mergePartyKey(party: GasStationMergeParty): string {
  return `${party.family}:${normalizeGasStationMergeAddress(party.family, party.address)}`
}

function isGasStationMergeParty(value: unknown): value is GasStationMergeParty {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const party = value as Partial<GasStationMergeParty>
  return (
    (party.family === 'zec' ||
      party.family === 'evm' ||
      party.family === 'solana' ||
      party.family === 'near') &&
    typeof party.address === 'string' &&
    isGasStationMergeAddress(
      party.family,
      normalizeGasStationMergeAddress(party.family, party.address)
    )
  )
}

function isGasStationBindBase(address: string): boolean {
  return (
    /^[0-9a-f]{66}$/.test(address) ||
    /^0x[0-9a-f]{40}$/.test(address) ||
    /^[a-z0-9_.-]{2,64}$/.test(address) ||
    /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)
  )
}

/** ZEC bind-item messages are built here so callers cannot supply arbitrary signing text. */
export function gasStationBindAddressMessage(intent: {
  time: number
  base: string
  family: 'zec'
  address: string
}): string {
  if (
    intent.family !== 'zec' ||
    !isGasStationBindBase(intent.base) ||
    !/^[0-9a-f]{66}$/.test(intent.address)
  )
    throw new Error('Invalid Noir identity bind-address intent')
  return `Noir Gas Station Bind\nVersion: 1\nBase: ${intent.base}\nFamily: ${intent.family}\nAddress: ${intent.address}\nTime: ${intent.time}`
}

/** Protocol messages are constructed in the credential boundary, never supplied by the caller. */
export function noirIdentityMessage(intent: NoirIdentityIntent): string {
  if (!Number.isSafeInteger(intent.time) || Math.abs(Date.now() - intent.time) > 4 * 60_000)
    throw new Error('Invalid Noir identity signing time')
  if (intent.kind === 'login') return `login Noir,time:${intent.time}`
  if (intent.kind === 'binding') {
    if (!/^[0-9a-f]{64}$/.test(intent.itemsHash)) throw new Error('Invalid binding digest')
    return `bind Noir,time:${intent.time},items:${intent.itemsHash}`
  }
  if (intent.kind === 'gas') {
    if (
      !/^[a-zA-Z0-9_-]{1,64}$/.test(intent.idempotency_key) ||
      !isGasStationChain(intent.chain) ||
      !/^[1-9]\d{0,77}$/.test(intent.amount) ||
      !isGasStationRecipient(intent.chain, intent.recipient)
    )
      throw new Error('Invalid Noir identity gas intent')
    return gasStationGasRequestMessage(intent)
  }
  if (intent.kind === 'merge') {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(intent.idempotency_key))
      throw new Error('Invalid Noir identity merge intent')
    return gasStationMergeMessage(intent)
  }
  if (intent.kind === 'bind-address') return gasStationBindAddressMessage(intent)
  if (intent.kind !== 'withdrawal' || !/^[a-zA-Z0-9_-]{1,64}$/.test(intent.idempotency_key))
    throw new Error('Invalid Noir identity withdrawal intent')
  if (!/^(?:0|[1-9]\d{0,72})(?:\.\d{1,6})?$/.test(intent.amount) || !/[1-9]/.test(intent.amount))
    throw new Error('Invalid Noir identity withdrawal intent')
  if (intent.asset_id) {
    if (
      !isAssetWithdrawalField(intent.asset_id, 512) ||
      !isAssetWithdrawalField(intent.chain, 64) ||
      !isAssetWithdrawalField(intent.token, 64) ||
      !isAssetWithdrawalRecipient(intent.chain, intent.recipient)
    )
      throw new Error('Invalid Noir identity withdrawal intent')
    return gasStationWithdrawalMessage(intent)
  }
  if (
    !isGasStationChain(intent.chain) ||
    (intent.token !== 'USDC' && intent.token !== 'USDT') ||
    !isGasStationRecipient(intent.chain, intent.recipient)
  )
    throw new Error('Invalid Noir identity withdrawal intent')
  return gasStationWithdrawalMessage(intent)
}

export function gasStationWithdrawalMessage(intent: {
  time: number
  idempotency_key: string
  chain: string
  token: string
  amount: string
  recipient: string
  asset_id?: string
}): string {
  const { time, idempotency_key, chain, token, amount, recipient, asset_id } = intent
  if (asset_id)
    return `withdraw Noir,time:${time},key:${idempotency_key},chain:${chain},token:${token},asset:${asset_id},amount:${amount},to:${recipient}`
  return `withdraw Noir,time:${time},key:${idempotency_key},chain:${chain},token:${token},amount:${amount},to:${recipient}`
}

export function gasStationGasRequestMessage(intent: {
  time: number
  idempotency_key: string
  chain: string
  amount: string
  recipient: string
}): string {
  const { time, idempotency_key, chain, amount, recipient } = intent
  return `gas Noir,time:${time},key:${idempotency_key},chain:${chain},amount:${amount},to:${recipient}`
}

export function gasStationMergeMessage(intent: {
  time: number
  idempotency_key: string
  from: readonly GasStationMergeParty[]
  to: GasStationMergeParty
}): string {
  if (
    !Array.isArray(intent.from) ||
    intent.from.length < 1 ||
    intent.from.length > 10 ||
    !intent.from.every(isGasStationMergeParty) ||
    !isGasStationMergeParty(intent.to)
  )
    throw new Error('Invalid Noir identity merge intent')
  const from = [...intent.from].map(mergePartyKey).sort()
  if (new Set(from).size !== from.length) throw new Error('Invalid Noir identity merge intent')
  const to = mergePartyKey(intent.to)
  if (from.includes(to)) throw new Error('Invalid Noir identity merge intent')
  return `merge Noir,time:${intent.time},key:${intent.idempotency_key},from:${from.join(';')},to:${to}`
}

/** Only the credential Worker receives the seed; callers provide a fixed, validated protocol intent. */
export function signNoirIdentityMessage(
  seed: Uint8Array,
  expectedUncompressed: string,
  message: string
): { address: string; signature: string } {
  const signer = HDKey.fromMasterSeed(seed).derive("m/44'/133'/0'/0/0")
  if (
    !signer.privateKey ||
    !signer.publicKey ||
    !/^04[0-9a-fA-F]{128}$/.test(expectedUncompressed) ||
    secp256k1.ProjectivePoint.fromHex(expectedUncompressed).toHex(true).toLowerCase() !==
      bytesToHex(signer.publicKey).toLowerCase()
  )
    throw new Error('Noir identity mismatch')
  return {
    address: bytesToHex(signer.publicKey),
    signature: bytesToBase64(
      secp256k1
        .sign(sha256(new TextEncoder().encode(message)), signer.privateKey, { lowS: true })
        .toCompactRawBytes()
    )
  }
}

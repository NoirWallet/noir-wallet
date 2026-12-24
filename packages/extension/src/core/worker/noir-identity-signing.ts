import { HDKey } from '@scure/bip32'
import { secp256k1 } from '@noble/curves/secp256k1'
import { sha256 } from '@noble/hashes/sha256'
import { bytesToBase64, bytesToHex } from '@/lib/bytes'

export type NoirIdentityIntent =
  | { kind: 'login'; time: number }
  | { kind: 'binding'; time: number; itemsHash: string }
  | {
      kind: 'withdrawal'
      time: number
      idempotency_key: string
      chain: string
      token: 'USDC' | 'USDT'
      amount: string
      recipient: string
    }
  | {
      kind: 'gas'
      time: number
      idempotency_key: string
      chain: string
      amount: string
      recipient: string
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
  if (
    intent.kind !== 'withdrawal' ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(intent.idempotency_key) ||
    !isGasStationChain(intent.chain) ||
    (intent.token !== 'USDC' && intent.token !== 'USDT') ||
    !/^(?:0|[1-9]\d{0,72})(?:\.\d{1,6})?$/.test(intent.amount) ||
    !/[1-9]/.test(intent.amount) ||
    !isGasStationRecipient(intent.chain, intent.recipient)
  )
    throw new Error('Invalid Noir identity withdrawal intent')
  return gasStationWithdrawalMessage(intent)
}

export function gasStationWithdrawalMessage(intent: {
  time: number
  idempotency_key: string
  chain: string
  token: 'USDC' | 'USDT'
  amount: string
  recipient: string
}): string {
  const { time, idempotency_key, chain, token, amount, recipient } = intent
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

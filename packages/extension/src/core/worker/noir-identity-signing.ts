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
      kind: 'bind-address'
      time: number
      base: string
      family: 'zec'
      address: string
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
  if (intent.kind === 'bind-address') return gasStationBindAddressMessage(intent)
  if (
    intent.kind !== 'withdrawal' ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(intent.idempotency_key) ||
    !/^(eth|bnb|base|arb|op|pol|sol|near)$/.test(intent.chain) ||
    (intent.token !== 'USDC' && intent.token !== 'USDT') ||
    !/^(?:0|[1-9]\d{0,72})(?:\.\d{1,6})?$/.test(intent.amount) ||
    !/[1-9]/.test(intent.amount) ||
    (intent.chain === 'sol'
      ? !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(intent.recipient)
      : intent.chain === 'near'
        ? !/^[a-z0-9_.-]{2,64}$/.test(intent.recipient)
        : !/^0x[0-9a-f]{40}$/.test(intent.recipient))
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

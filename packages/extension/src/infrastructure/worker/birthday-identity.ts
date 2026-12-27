import { secp256k1 } from '@noble/curves/secp256k1'
import { ripemd160 } from '@noble/hashes/ripemd160'
import { sha256 } from '@noble/hashes/sha256'
import { concatBytes } from '@noble/hashes/utils'
import { base64, base64urlnopad, hex } from '@scure/base'
import {
  mnemonic_to_addresses,
  mnemonic_to_seed,
  mnemonic_to_spending_key,
  sign_message_with_transparent
} from '../../lib/wasm-pkg/zcash_wallet_wasm'
import type { Network } from '../../types/wallet'
import { isSoftwareAccountIndex } from '@/core/wallet/account-index'
import { encodeZcashP2pkh } from '@/core/zcash/address'
import type { BirthdayProof, BirthdayRecord } from '@/core/zcash/birthday-record'

const VERSION = 1
const SALT_LENGTH = 16
const NONCE_LENGTH = 12
const TAG_LENGTH = 16
const NONCE_OFFSET = 1 + SALT_LENGTH
const PAYLOAD_OFFSET = NONCE_OFFSET + NONCE_LENGTH
const MAX_CIPHERTEXT_LENGTH = 2048
const COMPACT_HEADER_OFFSET = 27
const COMPRESSED_KEY_FLAG = 4
const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function birthdayMessage(address: string, timestamp: number, ciphertext?: string): string {
  const action = ciphertext === undefined ? 'Query' : 'Register'
  const message = `NoirWallet Birthday Registry\nAction: ${action}\nAddress: ${address}\nTimestamp: ${timestamp}`
  return ciphertext === undefined ? message : `${message}\nCiphertext: ${ciphertext}`
}

function varstring(value: string): Uint8Array {
  const bytes = encoder.encode(value)
  const length = bytes.length
  const prefix = length < 253 ? [length] : [253, length & 0xff, length >>> 8]
  return concatBytes(Uint8Array.from(prefix), bytes)
}

function parseCompactSignature(value: string): Uint8Array {
  const hexValue = value.startsWith('0x') ? value.slice(2) : value
  const bytes =
    hexValue.length === 130 && !/[^0-9a-f]/i.test(hexValue)
      ? hex.decode(hexValue.toLowerCase())
      : value.length === 88
        ? base64.decode(value)
        : undefined
  if (!bytes || bytes.length !== 65 || bytes[0] < COMPACT_HEADER_OFFSET || bytes[0] > 34) {
    throw new Error('Invalid Birthday Registry signature')
  }
  return bytes
}

export function createBirthdayIdentity(mnemonic: string, network: Network, accountIndex: number) {
  if ((network !== 'mainnet' && network !== 'testnet') || !isSoftwareAccountIndex(accountIndex)) {
    throw new Error('Invalid Birthday Registry identity')
  }
  const wasmNetwork = network === 'mainnet' ? 'main' : 'test'
  const address = (() => {
    try {
      const transparent: unknown = mnemonic_to_addresses(
        wasmNetwork,
        mnemonic,
        '',
        accountIndex
      ).transparent
      if (typeof transparent !== 'string' || !transparent) throw new Error()
      return transparent
    } catch {
      throw new Error('Birthday Registry identity unavailable')
    }
  })()
  const keyInfo = encoder.encode(
    `NoirWallet Birthday Registry/v${VERSION}/${network}/${accountIndex}`
  )

  async function deriveKey(salt: Uint8Array<ArrayBuffer>, usage: KeyUsage): Promise<CryptoKey> {
    const seed = mnemonic_to_seed(mnemonic, '') as Uint8Array<ArrayBuffer>
    let material: CryptoKey
    try {
      material = await crypto.subtle.importKey('raw', seed, 'HKDF', false, ['deriveKey'])
    } finally {
      seed.fill(0)
    }
    return crypto.subtle.deriveKey(
      { name: 'HKDF', hash: 'SHA-256', salt, info: keyInfo },
      material,
      { name: 'AES-GCM', length: 256 },
      false,
      [usage]
    )
  }

  function sign(timestamp: number, ciphertext?: string): BirthdayProof {
    try {
      const message = birthdayMessage(address, timestamp, ciphertext)
      const spendingKey = mnemonic_to_spending_key(wasmNetwork, mnemonic, '', accountIndex)
      const signed = sign_message_with_transparent(wasmNetwork, spendingKey, message)
      if (signed.address !== address) throw new Error()
      const compact = parseCompactSignature(signed.signature)
      const recovery = (compact[0] - COMPACT_HEADER_OFFSET) & 3
      compact[0] = COMPACT_HEADER_OFFSET + COMPRESSED_KEY_FLAG + recovery
      return { address, timestamp, signature: hex.encode(compact) }
    } catch {
      throw new Error('Birthday Registry signing failed')
    }
  }

  return {
    address,
    query(timestamp: number): BirthdayProof {
      if (!isPositiveInteger(timestamp)) throw new Error('Invalid Birthday Registry timestamp')
      return sign(timestamp)
    },
    async register(height: number, timestamp: number): Promise<BirthdayRecord> {
      if (!isPositiveInteger(height) || !isPositiveInteger(timestamp)) {
        throw new Error('Invalid Birthday Registry registration')
      }
      const plaintext = encoder.encode(JSON.stringify({ birthday_height: height }))
      try {
        const salt = crypto.getRandomValues(new Uint8Array(SALT_LENGTH))
        const nonce = crypto.getRandomValues(new Uint8Array(NONCE_LENGTH))
        const key = await deriveKey(salt, 'encrypt')
        const payload = await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plaintext)
        const envelope = concatBytes(Uint8Array.of(VERSION), salt, nonce, new Uint8Array(payload))
        const ciphertext = base64urlnopad.encode(envelope)
        return { ...sign(timestamp, ciphertext), ciphertext }
      } catch {
        throw new Error('Birthday Registry registration failed')
      } finally {
        plaintext.fill(0)
      }
    },
    async open(record: BirthdayRecord): Promise<number> {
      try {
        const { address: recordAddress, timestamp, signature, ciphertext } = record
        if (
          recordAddress !== address ||
          !isPositiveInteger(timestamp) ||
          typeof signature !== 'string' ||
          typeof ciphertext !== 'string' ||
          ciphertext.length > MAX_CIPHERTEXT_LENGTH
        ) {
          throw new Error()
        }

        const envelope = base64urlnopad.decode(ciphertext)
        if (envelope[0] !== VERSION || envelope.length <= PAYLOAD_OFFSET + TAG_LENGTH) {
          throw new Error()
        }

        const compact = parseCompactSignature(signature)
        const message = birthdayMessage(address, timestamp, ciphertext)
        const digest = sha256(
          sha256(concatBytes(varstring('Zcash Signed Message:\n'), varstring(message)))
        )
        const recovery = (compact[0] - COMPACT_HEADER_OFFSET) & 3
        const publicKey = secp256k1.Signature.fromCompact(compact.subarray(1))
          .addRecoveryBit(recovery)
          .recoverPublicKey(digest)
          .toRawBytes(true)
        if (encodeZcashP2pkh(network, ripemd160(sha256(publicKey))) !== address) throw new Error()

        const salt = envelope.slice(1, NONCE_OFFSET)
        const nonce = envelope.slice(NONCE_OFFSET, PAYLOAD_OFFSET)
        const key = await deriveKey(salt, 'decrypt')
        const plaintext = new Uint8Array(
          await crypto.subtle.decrypt(
            { name: 'AES-GCM', iv: nonce },
            key,
            envelope.slice(PAYLOAD_OFFSET)
          )
        )
        try {
          const height: unknown = JSON.parse(decoder.decode(plaintext)).birthday_height
          if (!isPositiveInteger(height)) throw new Error()
          return height
        } finally {
          plaintext.fill(0)
        }
      } catch {
        throw new Error('Invalid Birthday Registry record')
      }
    }
  }
}

import { secp256k1 } from '@noble/curves/secp256k1'
import {
  concat,
  getAddress,
  getTypesForEIP712Domain,
  hashDomain,
  hashMessage,
  hashStruct,
  hashTypedData,
  isAddressEqual,
  keccak256,
  type Hex
} from 'viem'
import type { LedgerEvmSigningRequest } from '@/core/keyring/protocol/ledger-signing'

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
const SECP256K1_HALF_N = SECP256K1_N >> 1n
const HARDENED_OFFSET = 0x80000000

type LedgerSignatureParts = {
  readonly r: string
  readonly s: string
  readonly v: number
}

export class LedgerBlindSigningDisabledError extends Error {
  constructor() {
    super(
      'Blind signing is turned off in the Ethereum app. Turn it on in the app settings, then try again.'
    )
    this.name = 'LedgerBlindSigningDisabledError'
  }
}

export class LedgerEthereumDataRejectedError extends Error {
  constructor() {
    super('The data was rejected, or the Ethereum app needs an update.')
    this.name = 'LedgerEthereumDataRejectedError'
  }
}

export function ledgerErrorHasStatus(error: unknown, status: string): boolean {
  const needle = status.toLowerCase()
  const numeric = /^[0-9]+$/.test(status) ? Number(status) : Number.NaN
  const seen = new Set<object>()
  const visit = (value: unknown): boolean => {
    if (typeof value === 'string') return new RegExp(`\\b${needle}\\b`, 'i').test(value)
    if (!value || typeof value !== 'object' || seen.has(value)) return false
    seen.add(value)
    const record = value as Record<string, unknown>
    for (const key of ['errorCode', 'statusCode', 'code']) {
      const code = record[key]
      if (typeof code === 'string' && code.toLowerCase() === needle) return true
      if (typeof code === 'number' && !Number.isNaN(numeric) && code === numeric) return true
    }
    if (typeof record.message === 'string' && visit(record.message)) return true
    return visit(record.cause) || visit(record.originalError) || visit(record.err)
  }
  return visit(error)
}

type Eip712TypedData = {
  readonly domain: Record<string, unknown>
  readonly message: Record<string, unknown>
  readonly primaryType: string
  readonly types: Record<string, unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function readEip712TypedData(typedData: Readonly<Record<string, unknown>>): Eip712TypedData {
  const { domain, message, primaryType, types } = typedData
  if (
    typeof primaryType !== 'string' ||
    primaryType.length === 0 ||
    !isRecord(domain) ||
    !isRecord(message) ||
    !isRecord(types)
  ) {
    throw new Error('Invalid Ledger EIP-712 typed data')
  }
  return { domain, message, primaryType, types }
}

export function formatLedgerEvmSignature(
  signature: LedgerSignatureParts,
  kind: LedgerEvmSigningRequest['kind']
): string {
  const r = signature.r.toLowerCase()
  const s = signature.s.toLowerCase()
  const parity = signature.v >= 27 ? signature.v - 27 : signature.v
  if (
    !/^0x[0-9a-f]{64}$/.test(r) ||
    !/^0x[0-9a-f]{64}$/.test(s) ||
    (parity !== 0 && parity !== 1)
  ) {
    throw new Error('Ledger returned an invalid EVM signature')
  }
  let sValue = BigInt(s)
  if (sValue === 0n || sValue >= SECP256K1_N) {
    throw new Error('Ledger returned an invalid EVM signature')
  }
  let recovery = kind === 'transaction' ? parity : parity + 27
  if (sValue > SECP256K1_HALF_N) {
    sValue = SECP256K1_N - sValue
    recovery = kind === 'transaction' ? recovery ^ 1 : recovery === 27 ? 28 : 27
  }
  return `${r}${sValue.toString(16).padStart(64, '0')}${recovery.toString(16).padStart(2, '0')}`
}

export function ledgerEip712SigningHashes(typedData: Readonly<Record<string, unknown>>): {
  readonly domainHash: Hex
  readonly structHash: Hex
} {
  const parsed = readEip712TypedData(typedData)
  const types = {
    EIP712Domain: getTypesForEIP712Domain({ domain: parsed.domain }),
    ...parsed.types
  }
  const domainHash = hashDomain({ domain: parsed.domain, types } as Parameters<
    typeof hashDomain
  >[0])
  const structHash = hashStruct({
    data: parsed.message,
    primaryType: parsed.primaryType,
    types
  } as Parameters<typeof hashStruct>[0])
  const digest = keccak256(concat(['0x1901', domainHash, structHash]))
  const approved = hashTypedData({
    domain: parsed.domain,
    message: parsed.message,
    primaryType: parsed.primaryType,
    types: parsed.types
  } as Parameters<typeof hashTypedData>[0])
  if (digest !== approved) {
    throw new Error('Ledger EIP-712 hash does not match the approved typed data')
  }
  return { domainHash, structHash }
}

function recoveryBit(v: number): number | undefined {
  if (v === 0 || v === 1) return v
  if (v === 27) return 0
  if (v === 28) return 1
  return undefined
}

// viem recovers a public key through a dynamic import, which Service Workers reject.
export function recoverEvmSigner(hash: Hex, signature: Hex): Hex | undefined {
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash) || !/^0x[0-9a-fA-F]{130}$/.test(signature)) return undefined
  const bit = recoveryBit(Number.parseInt(signature.slice(130), 16))
  if (bit === undefined) return undefined
  try {
    const publicKey = secp256k1.Signature.fromCompact(signature.slice(2, 130))
      .addRecoveryBit(bit)
      .recoverPublicKey(hash.slice(2))
      .toHex(false)
    return getAddress(`0x${keccak256(`0x${publicKey.slice(2)}`).slice(-40)}`)
  } catch {
    return undefined
  }
}

function signerMatches(address: string, signer: Hex | undefined): boolean {
  if (!signer) return false
  try {
    return isAddressEqual(getAddress(address), signer)
  } catch {
    return false
  }
}

export function evmPersonalSignatureRecovers(
  address: string,
  messageHex: Hex,
  signature: Hex
): boolean {
  try {
    return signerMatches(address, recoverEvmSigner(hashMessage({ raw: messageHex }), signature))
  } catch {
    return false
  }
}

export function evmTypedDataSignatureRecovers(
  typedData: Readonly<Record<string, unknown>>,
  address: string,
  signature: string
): boolean {
  try {
    const parsed = readEip712TypedData(typedData)
    const hash = hashTypedData({
      domain: parsed.domain,
      message: parsed.message,
      primaryType: parsed.primaryType,
      types: parsed.types
    } as Parameters<typeof hashTypedData>[0])
    return signerMatches(address, recoverEvmSigner(hash, signature as Hex))
  } catch {
    return false
  }
}

function ledgerTypedDataRecovers(
  typedData: Readonly<Record<string, unknown>>,
  address: string,
  signature: string
): boolean {
  return evmTypedDataSignatureRecovers(typedData, address, signature)
}

export async function recoverLedgerTypedDataSignature(input: {
  readonly signature: LedgerSignatureParts
  readonly typedData: Readonly<Record<string, unknown>>
  readonly address: string
  readonly signHashes: () => Promise<LedgerSignatureParts>
}): Promise<string> {
  const first = formatLedgerEvmSignature(input.signature, 'typed-data')
  if (ledgerTypedDataRecovers(input.typedData, input.address, first)) return first
  const second = formatLedgerEvmSignature(await input.signHashes(), 'typed-data')
  if (ledgerTypedDataRecovers(input.typedData, input.address, second)) return second
  throw new Error('Ledger EVM signature does not match the approved request')
}

function ledgerClearSigningNeedsHash(error: unknown): boolean {
  const seen = new Set<object>()
  const visit = (value: unknown): boolean => {
    if (typeof value === 'string') return /\b6985\b/.test(value)
    if (!value || typeof value !== 'object' || seen.has(value)) return false
    seen.add(value)
    const record = value as Record<string, unknown>
    if (record.errorCode === '6985' || record.errorCode === 6985) return true
    if (typeof record.message === 'string' && visit(record.message)) return true
    return visit(record.cause) || visit(record.originalError) || visit(record.err)
  }
  return visit(error)
}

export async function resolveLedgerTypedDataSignature(input: {
  readonly typedData: Readonly<Record<string, unknown>>
  readonly address: string
  readonly signClear: () => Promise<LedgerSignatureParts>
  readonly signHashes: () => Promise<LedgerSignatureParts>
  readonly reviewedPayload?: boolean
  readonly guardBlindSigning?: () => Promise<void>
}): Promise<string> {
  let signature: LedgerSignatureParts
  try {
    signature = await input.signClear()
  } catch (error) {
    const rejectedHash = ledgerClearSigningNeedsHash(error)
    const incorrectData = ledgerErrorHasStatus(error, '6a80')
    // The Ethereum kit treats 6985 as a refusal and skips its hash command.
    if (!rejectedHash && !incorrectData) throw error
    if (input.reviewedPayload) throw error
    if (input.guardBlindSigning) {
      await input.guardBlindSigning()
      if (incorrectData) throw new LedgerEthereumDataRejectedError()
    } else if (!rejectedHash) {
      throw error
    }
    const hashed = formatLedgerEvmSignature(await input.signHashes(), 'typed-data')
    if (ledgerTypedDataRecovers(input.typedData, input.address, hashed)) return hashed
    throw new Error('Ledger EVM signature does not match the approved request')
  }
  return recoverLedgerTypedDataSignature({
    signature,
    typedData: input.typedData,
    address: input.address,
    signHashes: input.signHashes
  })
}

function ledgerDerivationComponents(path: string): number[] {
  return path.split('/').map(element => {
    const value = Number.parseInt(element, 10)
    if (!Number.isInteger(value) || value < 0) throw new Error('Invalid Ledger derivation path')
    const component = element.length > 1 && element.endsWith("'") ? value + HARDENED_OFFSET : value
    if (!Number.isSafeInteger(component) || component > 0xffffffff) {
      throw new Error('Invalid Ledger derivation path')
    }
    return component
  })
}

function hashBytes(hash: Hex): Uint8Array {
  if (!/^0x[0-9a-fA-F]{64}$/.test(hash))
    throw new Error('Ledger EIP-712 signing payload is invalid')
  const bytes = new Uint8Array(32)
  for (let index = 0; index < 32; index += 1) {
    bytes[index] = Number.parseInt(hash.slice(2 + index * 2, 4 + index * 2), 16)
  }
  return bytes
}

export function ledgerEip712HashApdu(path: string, domainHash: Hex, structHash: Hex): Uint8Array {
  const components = ledgerDerivationComponents(path)
  if (components.length > 255) throw new Error('Invalid Ledger derivation path')
  const domain = hashBytes(domainHash)
  const struct = hashBytes(structHash)
  const data = new Uint8Array(1 + components.length * 4 + domain.length + struct.length)
  data[0] = components.length
  components.forEach((component, index) => {
    const offset = 1 + index * 4
    data[offset] = (component >>> 24) & 0xff
    data[offset + 1] = (component >>> 16) & 0xff
    data[offset + 2] = (component >>> 8) & 0xff
    data[offset + 3] = component & 0xff
  })
  const hashesAt = 1 + components.length * 4
  data.set(domain, hashesAt)
  data.set(struct, hashesAt + domain.length)
  if (data.length > 255) throw new Error('Ledger EIP-712 signing payload is invalid')
  const apdu = new Uint8Array(5 + data.length)
  apdu.set([0xe0, 0x0c, 0x00, 0x00, data.length], 0)
  apdu.set(data, 5)
  return apdu
}

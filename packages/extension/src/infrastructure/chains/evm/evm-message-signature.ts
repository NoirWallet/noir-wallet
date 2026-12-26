import { secp256k1 } from '@noble/curves/secp256k1'
import { getAddress, hashMessage, hashTypedData, isAddressEqual, keccak256, type Hex } from 'viem'

type Eip712TypedData = {
  readonly domain: Record<string, unknown>
  readonly message: Record<string, unknown>
  readonly primaryType: string
  readonly types: Record<string, unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function readEip712TypedData(typedData: Readonly<Record<string, unknown>>): Eip712TypedData {
  const { domain, message, primaryType, types } = typedData
  if (
    typeof primaryType !== 'string' ||
    primaryType.length === 0 ||
    !isRecord(domain) ||
    !isRecord(message) ||
    !isRecord(types)
  ) {
    throw new Error('Invalid EIP-712 typed data')
  }
  return { domain, message, primaryType, types }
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
    const hash = hashTypedData(parsed as Parameters<typeof hashTypedData>[0])
    return signerMatches(address, recoverEvmSigner(hash, signature as Hex))
  } catch {
    return false
  }
}

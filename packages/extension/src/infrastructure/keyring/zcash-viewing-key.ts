import { secp256k1 } from '@noble/curves/secp256k1'
import { blake2b } from '@noble/hashes/blake2b'
import { bech32m } from '@scure/base'
import { HDKey } from '@scure/bip32'
import { isZcashAccountIndex } from '@/core/wallet/account-index'
import { encodeZcashP2pkh } from '@/core/zcash/address'
import type { AccountAddresses, Network } from '@/types'

function applyF4JumbleMask(target: Uint8Array, source: Uint8Array, kind: 'H' | 'G', round: number) {
  const personalization = new Uint8Array(16)
  personalization.set(new TextEncoder().encode(`UA_F4Jumble_${kind}`))
  personalization[13] = round
  const blockNumber = new DataView(personalization.buffer)
  const dkLen = kind === 'H' ? target.length : 64
  for (let offset = 0; offset < target.length; offset += 64) {
    blockNumber.setUint16(14, offset / 64, true)
    const mask = blake2b(source, { dkLen, personalization })
    const block = target.subarray(offset, offset + 64)
    for (let index = 0; index < block.length; index++) block[index] ^= mask[index]
  }
}

function externalViewingKey(canonicalUfvk: string, network: Network): HDKey {
  const { prefix, bytes } = bech32m.decodeToBytes(canonicalUfvk)
  if (prefix !== (network === 'mainnet' ? 'uview' : 'uviewtest')) throw new Error()
  const left = bytes.subarray(0, Math.min(64, Math.floor(bytes.length / 2)))
  const right = bytes.subarray(left.length)
  for (const round of [1, 0]) {
    applyF4JumbleMask(left, right, 'H', round)
    applyF4JumbleMask(right, left, 'G', round)
  }
  if (bytes[0] !== 0 || bytes[1] !== 65) throw new Error()
  return new HDKey({ chainCode: bytes.slice(2, 34), publicKey: bytes.slice(34, 67) }).deriveChild(0)
}

export function deriveZcashViewingKeyIdentities(
  canonicalUfvk: string,
  network: Network,
  {
    transparent,
    transparentAddressIndex
  }: Pick<AccountAddresses, 'transparent' | 'transparentAddressIndex'>
) {
  if (!transparent || !isZcashAccountIndex(transparentAddressIndex)) {
    throw new Error('Missing Zcash transparent receiver or index')
  }
  try {
    const external = externalViewingKey(canonicalUfvk, network)
    const identity = (index: number) => {
      const child = external.deriveChild(index)
      if (child.index !== index || !child.publicKey || !child.pubKeyHash) throw new Error()
      return {
        pubkey: secp256k1.ProjectivePoint.fromHex(child.publicKey).toHex(false),
        address: encodeZcashP2pkh(network, child.pubKeyHash)
      }
    }
    const current = identity(transparentAddressIndex)
    if (external.index !== 0 || current.address !== transparent) throw new Error()
    return {
      current,
      legacy: transparentAddressIndex === 0 ? current : identity(0),
      transparentAddressIndex
    }
  } catch {
    throw new Error('Zcash transparent public key is unavailable for this account')
  }
}

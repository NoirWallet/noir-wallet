import { hmac } from '@noble/hashes/hmac'
import { sha512 } from '@noble/hashes/sha2'
import { concatBytes, utf8ToBytes } from '@noble/hashes/utils'
import { HDKey } from '@scure/bip32'

// The engine's PEA v1 KDF (multichain-wallet-wasm docs/pea.md, wallet-hd derive_pea_private_key)
// for a task leg, whose request names an appId and no derivation chain:
//   field(v) = u32_be(byte length of v) || v
//   context  = field("multichain-wallet/pea") || u16_be(1) || 0x01 || field(appId) || 0x00
//   seed     = HMAC-SHA-512(key = parent private key, data = context)
//   key      = BIP-32 secp256k1 key of seed at m/44'/60'/0'/0/0
// The engine never exports a PEA key; a task key export derives it here from the parent key.

const HARDENED = 0x80000000
const PEA_KEY_PATH = Object.freeze([44 + HARDENED, 60 + HARDENED, HARDENED, 0, 0])
const PEA_DOMAIN = utf8ToBytes('multichain-wallet/pea')
const PEA_V1 = Uint8Array.of(0, 1)
const SOME = Uint8Array.of(1)
const NONE = Uint8Array.of(0)

function field(value: Uint8Array): Uint8Array {
  const length = new Uint8Array(4)
  new DataView(length.buffer).setUint32(0, value.length)
  return concatBytes(length, value)
}

/**
 * The private key of a task leg's EVM address, from the account's EVM parent key at
 * m/44'/60'/0'/0/{accountIndex}. The caller clears the returned buffer.
 */
export function deriveTaskPeaPrivateKey(parentPrivateKey: Uint8Array, appId: string): Uint8Array {
  const context = concatBytes(field(PEA_DOMAIN), PEA_V1, SOME, field(utf8ToBytes(appId)), NONE)
  const seed = hmac(sha512, parentPrivateKey, context)
  let node: HDKey
  try {
    node = HDKey.fromMasterSeed(seed)
  } finally {
    seed.fill(0)
  }
  try {
    for (const index of PEA_KEY_PATH) {
      const child = node.deriveChild(index)
      node.wipePrivateData()
      node = child
    }
    if (!node.privateKey) throw new Error('Task PEA key derivation failed')
    return node.privateKey.slice()
  } finally {
    node.wipePrivateData()
  }
}

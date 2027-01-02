import { xchacha20poly1305 } from '@noble/ciphers/chacha'
import { mnemonicToSeedSync } from '@scure/bip39'
import { argon2id } from 'hash-wasm'
import type { RawEncryptedVault } from '@/core/keyring/protocol/raw-wallet-engine'

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder('utf-8', { fatal: true })

function hexToBytes(value: string): Uint8Array {
  if (value.length % 2 !== 0 || !/^[0-9a-f]+$/.test(value)) {
    throw new Error('Invalid vault hex')
  }
  const bytes = new Uint8Array(value.length / 2)
  for (let index = 0; index < bytes.length; index += 1) {
    bytes[index] = Number.parseInt(value.slice(index * 2, index * 2 + 2), 16)
  }
  return bytes
}

function associatedData(vault: RawEncryptedVault): Uint8Array {
  return textEncoder.encode(
    `multichain-wallet-vault|v=${vault.version}|kdf=argon2id|m=${vault.kdfParams.memoryKib}|t=${vault.kdfParams.iterations}|p=${vault.kdfParams.parallelism}|cipher=xchacha20poly1305`
  )
}

/**
 * Decrypt a Multichain vault inside the Worker and return the BIP-39 seed.
 * The committed WASM engine cannot derive Product ID 1 paths, so four.meme
 * keys are derived here from the same vault the engine already unlocked.
 */
export async function decryptMultichainVaultSeed(
  vault: RawEncryptedVault,
  vaultPassword: string
): Promise<Uint8Array> {
  const key = await argon2id({
    password: vaultPassword,
    salt: hexToBytes(vault.salt),
    iterations: vault.kdfParams.iterations,
    parallelism: vault.kdfParams.parallelism,
    memorySize: vault.kdfParams.memoryKib,
    hashLength: 32,
    outputType: 'binary'
  })
  let plaintext: Uint8Array | undefined
  try {
    plaintext = xchacha20poly1305(key, hexToBytes(vault.nonce), associatedData(vault)).decrypt(
      hexToBytes(vault.ciphertext)
    )
    const secret = JSON.parse(textDecoder.decode(plaintext)) as {
      kind?: unknown
      mnemonic?: unknown
      bip39Passphrase?: unknown
    }
    const mnemonic =
      vault.version === 1
        ? secret.mnemonic
        : secret.kind === 'mnemonic'
          ? secret.mnemonic
          : undefined
    const passphrase =
      typeof secret.bip39Passphrase === 'string' ? secret.bip39Passphrase : undefined
    if (typeof mnemonic !== 'string' || passphrase === undefined) {
      throw new Error('Four.meme derivation requires a mnemonic vault')
    }
    return mnemonicToSeedSync(mnemonic, passphrase)
  } finally {
    key.fill(0)
    plaintext?.fill(0)
  }
}

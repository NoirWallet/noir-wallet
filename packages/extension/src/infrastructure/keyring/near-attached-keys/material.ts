import { bindMultichainVaultPassword } from '@/infrastructure/keyring/multichain/password-binding'
import {
  parseRawCreatedWallet,
  parseRawEd25519Account,
  parseRawEncryptedVault,
  parseRawExportedPrivateKey,
  parseRawNearMlDsaAccessKey,
  parseRawSessionInfo,
  type RawEncryptedVault,
  type RawWalletEngine
} from '@/infrastructure/keyring/multichain/raw-wallet-engine'
import type { NearAttachedKeyScheme } from './slot'

const NEAR_ATTACHED_DERIVATION_PATH = "m/44'/397'/0'"

export interface NearAttachedKeyMaterial {
  readonly words: string
  readonly scheme: NearAttachedKeyScheme
  readonly publicKey: string
  readonly vault: RawEncryptedVault
}

export async function createNearAttachedKeyMaterial(
  engine: RawWalletEngine,
  input: {
    readonly password: string
    readonly scheme: NearAttachedKeyScheme
    readonly chainId: 'near:mainnet' | 'near:testnet'
  }
): Promise<NearAttachedKeyMaterial> {
  if (input.chainId !== 'near:mainnet' && input.chainId !== 'near:testnet') {
    throw new Error('NEAR attached key chain is invalid')
  }
  if (input.scheme !== 'ed25519' && input.scheme !== 'ml-dsa-65') {
    throw new Error('NEAR attached key scheme is invalid')
  }
  const vaultPassword = await bindMultichainVaultPassword(input.password)
  const created = parseRawCreatedWallet(engine.createWallet(24, vaultPassword, ''))
  const words = created.mnemonic.split(' ')
  if (words.length !== 24 || words.some(word => word.length === 0)) {
    throw new Error('NEAR attached key mnemonic is invalid')
  }
  const unlocked = parseRawSessionInfo(engine.unlock(created.vault, vaultPassword))
  let publicKey: string
  let exportedKey = ''
  try {
    if (unlocked.kind !== 'mnemonic')
      throw new Error('NEAR attached key mnemonic session is invalid')
    if (input.scheme === 'ed25519') {
      const account = parseRawEd25519Account(
        engine.deriveNearAccount(unlocked.sessionId, input.chainId, 0),
        'near'
      )
      if (account.derivationPath !== NEAR_ATTACHED_DERIVATION_PATH) {
        throw new Error('NEAR attached key derivation path is invalid')
      }
      publicKey = account.publicKey
      exportedKey = parseRawExportedPrivateKey(
        engine.exportPrivateKey(unlocked.sessionId, created.vault, vaultPassword, {
          chainId: input.chainId,
          accountIndex: 0
        })
      ).privateKey
    } else {
      publicKey = parseRawNearMlDsaAccessKey(
        engine.deriveNearMlDsa65Key(unlocked.sessionId, input.chainId, 0)
      ).publicKey
      exportedKey = parseRawExportedPrivateKey(
        engine.exportPrivateKey(unlocked.sessionId, created.vault, vaultPassword, {
          chainId: input.chainId,
          accountIndex: 0,
          nearKeyType: 'ml-dsa-65'
        })
      ).privateKey
    }
  } finally {
    engine.lock(unlocked.sessionId)
  }
  try {
    const vault = parseRawEncryptedVault(
      engine.importPrivateKey({ privateKey: exportedKey, chainFamily: 'near' }, vaultPassword)
    )
    return Object.freeze({ words: created.mnemonic, scheme: input.scheme, publicKey, vault })
  } finally {
    exportedKey = ''
  }
}

export interface NearImportedMnemonicKey {
  readonly scheme: NearAttachedKeyScheme
  readonly publicKey: string
  readonly publicKeyHash?: string
  readonly vault: RawEncryptedVault
}

export async function importNearAttachedMnemonicMaterial(
  engine: RawWalletEngine,
  input: {
    readonly password: string
    readonly mnemonic: string
    readonly chainId: 'near:mainnet' | 'near:testnet'
  }
): Promise<readonly NearImportedMnemonicKey[]> {
  if (input.chainId !== 'near:mainnet' && input.chainId !== 'near:testnet') {
    throw new Error('NEAR attached key chain is invalid')
  }
  const words = input.mnemonic.trim().split(/\s+/)
  if ((words.length !== 12 && words.length !== 24) || words.some(word => word.length === 0)) {
    throw new Error('NEAR attached key mnemonic is invalid')
  }
  const vaultPassword = await bindMultichainVaultPassword(input.password)
  const imported = parseRawEncryptedVault(engine.importWallet(words.join(' '), vaultPassword, ''))
  const unlocked = parseRawSessionInfo(engine.unlock(imported, vaultPassword))
  const keys: NearImportedMnemonicKey[] = []
  try {
    if (unlocked.kind !== 'mnemonic') {
      throw new Error('NEAR attached key mnemonic session is invalid')
    }
    const account = parseRawEd25519Account(
      engine.deriveNearAccount(unlocked.sessionId, input.chainId, 0),
      'near'
    )
    if (account.derivationPath !== NEAR_ATTACHED_DERIVATION_PATH) {
      throw new Error('NEAR attached key derivation path is invalid')
    }
    keys.push(
      sealExportedKey(
        engine,
        vaultPassword,
        imported,
        'ed25519',
        account.publicKey,
        unlocked.sessionId,
        input.chainId
      )
    )
    if (words.length === 24) {
      const mlDsa = parseRawNearMlDsaAccessKey(
        engine.deriveNearMlDsa65Key(unlocked.sessionId, input.chainId, 0)
      )
      const sealed = sealExportedKey(
        engine,
        vaultPassword,
        imported,
        'ml-dsa-65',
        mlDsa.publicKey,
        unlocked.sessionId,
        input.chainId
      )
      keys.push(Object.freeze({ ...sealed, publicKeyHash: mlDsa.publicKeyHash }))
    }
  } finally {
    engine.lock(unlocked.sessionId)
  }
  if (keys.length === 0) throw new Error('NEAR attached key mnemonic is invalid')
  return Object.freeze(keys)
}

function sealExportedKey(
  engine: RawWalletEngine,
  vaultPassword: string,
  sourceVault: RawEncryptedVault,
  scheme: NearAttachedKeyScheme,
  publicKey: string,
  sessionId: number,
  chainId: 'near:mainnet' | 'near:testnet'
): NearImportedMnemonicKey {
  let exportedKey = parseRawExportedPrivateKey(
    engine.exportPrivateKey(sessionId, sourceVault, vaultPassword, {
      chainId,
      accountIndex: 0,
      ...(scheme === 'ml-dsa-65' ? { nearKeyType: 'ml-dsa-65' } : {})
    })
  ).privateKey
  try {
    const vault = parseRawEncryptedVault(
      engine.importPrivateKey({ privateKey: exportedKey, chainFamily: 'near' }, vaultPassword)
    )
    return Object.freeze({ scheme, publicKey, vault })
  } finally {
    exportedKey = ''
  }
}

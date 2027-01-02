import type { PrivateKeyFamily } from '@/config/multichain-feature-flags'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { parseChainId } from '@/core/chains/registry'
import { parseNearAccountId } from '@/core/chains/near/identifiers'
import {
  detectPrivateKeyImport,
  normalizeImportedNearPrivateKey,
  PRIVATE_KEY_IMPORT_MAX_CHARACTERS
} from '@/core/keyring/application/private-key-import-detection'
import type { NearPrivateKeyType } from '@/core/keyring/application/private-key-near-import'
import { SecureStorage } from '@/infrastructure/keyring/secure-storage'
import { credentialLifecycle } from './credential-lifecycle'
import { credentialSession } from './credential-session'

export interface ImportPrivateKeyWalletInput {
  readonly privateKey: string
  readonly chainFamily: PrivateKeyFamily
  readonly displayName: string
}

interface NearPrivateKeyImportFields {
  readonly nearKeyType?: NearPrivateKeyType
  readonly nearAccountId?: string
}

export type PreviewPrivateKeyWalletInput = Pick<
  ImportPrivateKeyWalletInput,
  'privateKey' | 'chainFamily'
>

export interface ExportPrivateKeyInput {
  readonly walletId: string
  readonly accountId: string
  readonly chainId: string
  readonly password: string
  readonly bitcoinAddressType?: 'p2pkh' | 'p2sh-p2wpkh' | 'p2wpkh' | 'p2tr'
  readonly nearScheme?: 'ed25519' | 'ml-dsa-65'
}

function validateBoundedString(value: string, maximum: number, label: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maximum ||
    value.trim() !== value
  ) {
    throw new Error(`Invalid ${label}`)
  }
  return value
}

function privateKeyForEngine(
  privateKey: string,
  chainFamily: ImportPrivateKeyWalletInput['chainFamily']
): string {
  return normalizeImportedNearPrivateKey(
    validateBoundedString(privateKey, PRIVATE_KEY_IMPORT_MAX_CHARACTERS, 'private key'),
    chainFamily
  )
}

function selectedNearAccountId(displayName: string): string | undefined {
  try {
    return parseNearAccountId(displayName)
  } catch {
    return undefined
  }
}

function nearPrivateKeyImportFields(
  privateKey: string,
  chainFamily: ImportPrivateKeyWalletInput['chainFamily'],
  displayName?: string
): NearPrivateKeyImportFields {
  if (chainFamily !== 'near') return {}
  const detected = detectPrivateKeyImport(privateKey)
  const nearKeyType: NearPrivateKeyType =
    detected?.format === 'near-ml-dsa-65' || privateKey.startsWith('ml-dsa-65:')
      ? 'ml-dsa-65'
      : 'ed25519'
  const nearAccountId = displayName === undefined ? undefined : selectedNearAccountId(displayName)
  return {
    nearKeyType,
    ...(nearAccountId === undefined ? {} : { nearAccountId })
  }
}

function validatePassword(value: string): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    new TextEncoder().encode(value).byteLength > 1024 * 1024
  ) {
    throw new Error('Invalid password')
  }
  return value
}

export async function importPrivateKeyWallet(input: ImportPrivateKeyWalletInput) {
  if (!(await credentialSession.hasUnlockSession())) {
    throw new Error('Wallet is locked. Please unlock and try again.')
  }
  const password = await credentialSession.getProvisioningPassword()
  const privateKey = privateKeyForEngine(input.privateKey, input.chainFamily)
  const displayName = validateBoundedString(input.displayName, 128, 'Wallet name')
  const result = await credentialLifecycle.provisionPrivateKey({
    privateKey,
    chainFamily: input.chainFamily,
    displayName,
    password,
    network: DEFAULT_NETWORK,
    ...nearPrivateKeyImportFields(privateKey, input.chainFamily, displayName)
  })
  const descriptor = await credentialSession.unlock(password)
  if (!descriptor) throw new Error('Imported Wallet could not join the active session')
  await Promise.all([SecureStorage.resetLoginAttempts(), SecureStorage.saveLastActivityTime()])
  return result
}

export async function previewPrivateKeyWallet(input: PreviewPrivateKeyWalletInput) {
  if (!(await credentialSession.hasUnlockSession())) {
    throw new Error('Wallet is locked. Please unlock and try again.')
  }
  const password = await credentialSession.getProvisioningPassword()
  const privateKey = privateKeyForEngine(input.privateKey, input.chainFamily)
  return credentialLifecycle.previewPrivateKey({
    privateKey,
    chainFamily: input.chainFamily,
    password,
    network: DEFAULT_NETWORK,
    ...nearPrivateKeyImportFields(privateKey, input.chainFamily)
  })
}

export async function exportPrivateKey(input: ExportPrivateKeyInput) {
  validateBoundedString(input.walletId, 512, 'Wallet ID')
  validateBoundedString(input.accountId, 512, 'Account ID')
  const chainId = parseChainId(input.chainId).id
  const password = validatePassword(input.password)
  const binding = await credentialSession.getCredentialBinding(input.walletId)
  return credentialLifecycle.exportPrivateKey({
    keyDomainId: input.walletId,
    accountId: input.accountId,
    chainId,
    password,
    binding,
    ...(input.bitcoinAddressType === undefined
      ? {}
      : { bitcoinAddressType: input.bitcoinAddressType }),
    ...(input.nearScheme === undefined ? {} : { nearScheme: input.nearScheme })
  })
}

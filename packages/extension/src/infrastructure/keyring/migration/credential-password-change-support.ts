import { bytesToHex } from '@/lib/bytes'
import type { CredentialRepository } from '@/core/keyring/ports/credential-repository'
import type {
  CredentialSetRecord,
  CredentialTransactionJournal,
  CredentialTransactionPhase,
  EncryptedCredentialEnvelopeRecord
} from '@/core/keyring/ports/credential-repository-types'
import type { StorageV2Repository } from '@/core/storage/storage-v2-repository'
import type { StorageV2Snapshot } from '@/core/storage/storage-v2-types'
import { parseRawEncryptedVault } from '@/core/keyring/protocol/raw-wallet-engine'
import type { rewrapNearAttachedKeySlots } from '../near-attached-keys/slot'
import type { CompatibilityWorkerHost } from './compatibility-worker-host'
import type {
  CompatibilityWorkerRequest,
  CompatibilityWorkerResult
} from './compatibility-worker-protocol'

export type CompatibilityPasswordChangePort = Pick<CompatibilityWorkerHost, 'migrate'>

type PasswordChangeChains = Pick<
  CompatibilityWorkerRequest,
  'zcashNetwork' | 'zcashChainId' | 'evmChainId' | 'bitcoinChainId'
>

export interface CredentialPasswordChangeInput {
  readonly currentPassword: string
  readonly newPassword: string
  readonly chains: PasswordChangeChains
}

export interface CredentialPasswordChangeRecoveryInput {
  readonly password: string
  readonly chains: PasswordChangeChains
}

export interface CredentialPasswordChangeResult {
  readonly status: 'committed' | 'recovered'
  readonly generationId: string
  readonly transactionId: string
  readonly changedKeyDomainIds: readonly string[]
}

type NearAttachedKeyPasswordChangePort = Pick<
  Parameters<typeof rewrapNearAttachedKeySlots>[0],
  'store' | 'rewrapVault'
>

export interface CredentialPasswordChangeCoordinatorOptions {
  readonly credentialRepository: CredentialRepository
  readonly storageRepository: StorageV2Repository
  readonly compatibilityWorker?: CompatibilityPasswordChangePort
  readonly nearAttachedKeys?: NearAttachedKeyPasswordChangePort
  readonly now?: () => number
}

export interface PreparedPasswordChange {
  readonly sourceSet: CredentialSetRecord
  readonly targetSet: CredentialSetRecord
  readonly engineEnvelopes: readonly EncryptedCredentialEnvelopeRecord[]
}

export type SoftwareCredentialSetRecord = CredentialSetRecord & {
  readonly manifest: Extract<CredentialSetRecord['manifest'], { readonly source: 'software' }>
}

const TEXT_ENCODER = new TextEncoder()

export async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(value))
  return bytesToHex(new Uint8Array(digest))
}

export function encodeVault(value: unknown): Uint8Array {
  return TEXT_ENCODER.encode(JSON.stringify(parseRawEncryptedVault(value)))
}

export function decodeVault(value: Uint8Array) {
  try {
    return parseRawEncryptedVault(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(value))
    )
  } catch {
    throw new Error('Invalid staged Multichain credential envelope')
  }
}

export function assertAdvanced(status: string, label: string): void {
  if (status !== 'advanced' && status !== 'already-applied') {
    throw new Error(`${label} failed: ${status}`)
  }
}

export function nextJournal(
  journal: CredentialTransactionJournal,
  phase: CredentialTransactionPhase,
  updatedAt: number
): CredentialTransactionJournal {
  return Object.freeze({
    ...journal,
    phase,
    revision: journal.revision + 1,
    updatedAt: Math.max(journal.updatedAt, updatedAt)
  })
}

export function passwordChangeAccounts(
  snapshot: StorageV2Snapshot,
  keyDomainId: string,
  chains: PasswordChangeChains
) {
  const accounts = snapshot.accounts.filter(account => account.keyDomainId === keyDomainId)
  if (!accounts.length) throw new Error('Password-change software Account is missing')
  return accounts.map(account => {
    const anchor = (chainId: string) => {
      const stored = snapshot.chainAccounts.find(
        item =>
          item.scope.keyDomainId === keyDomainId &&
          item.scope.accountId === account.id &&
          item.scope.chainId === chainId
      )
      if (!stored) throw new Error('Password-change Account anchor is missing')
      return stored
    }
    const zcash = anchor(chains.zcashChainId)
    const addresses = snapshot.addresses.filter(address => address.chainAccountId === zcash.id)
    const transparent = addresses.find(
      address => address.scheme === 'zcash-transparent-p2pkh'
    )?.value
    const shielded = addresses.find(address => address.scheme === 'zcash-shielded-unified')?.value
    if (!transparent || !shielded) throw new Error('Password-change Zcash addresses are missing')
    return {
      request: {
        accountIndex: account.accountIndex,
        expectedZcash: { transparent, shielded, fullUnified: zcash.identity.value }
      },
      zcash,
      evm: anchor(chains.evmChainId),
      bitcoin: anchor(chains.bitcoinChainId)
    }
  })
}

export function assertAccountAnchors(
  accounts: ReturnType<typeof passwordChangeAccounts>,
  result: CompatibilityWorkerResult
): void {
  if (result.accounts.length !== accounts.length) {
    throw new Error('Compatibility Worker returned an incomplete Account set')
  }
  for (const account of accounts) {
    const derived = result.accounts.find(item => item.accountIndex === account.request.accountIndex)
    if (!derived) throw new Error('Password-change Account anchor is missing')
    for (const engine of ['zcash', 'evm', 'bitcoin'] as const) {
      const stored = account[engine]
      const actual = derived[engine]
      if (
        actual.chainId !== stored.scope.chainId ||
        actual.identity !== stored.identity.value ||
        actual.derivationPath !== stored.derivation.path
      ) {
        throw new Error(`Password-change ${engine} verification anchor mismatch`)
      }
    }
  }
}

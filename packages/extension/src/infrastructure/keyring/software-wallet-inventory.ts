import {
  buildChainAccountVerificationAnchorRef,
  commitCredentialBoundStorageV2Pointer
} from '@/core/keyring/application'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import {
  parseAccountId,
  parseAccountIndex,
  parseChainAccountId,
  parseAddressId
} from '@/core/accounts/domain'
import {
  CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION,
  CREDENTIAL_SET_SCHEMA_VERSION,
  parseCredentialGenerationId,
  parseCredentialRef,
  parseEngineCredentialRef,
  parseKeyDomainId
} from '@/core/keyring/domain'
import {
  authenticateSoftwareCredentialEnvelopePair,
  readLegacyOrAuthenticatedSoftwareCredentialEnvelopePair
} from '@/infrastructure/keyring/credential-envelope-authentication'
import {
  parseCredentialArtifactRef,
  parseCredentialTransactionId,
  parseStorageV2GenerationId,
  parseStorageV2Snapshot,
  parseStorageV2SourceFingerprint
} from '@/infrastructure/persistence/schema'
import {
  CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
  type CredentialSetRecord,
  type CredentialTransactionJournal,
  type EncryptedCredentialEnvelopeRecord,
  type CredentialTransactionPhase
} from '@/core/keyring/ports/credential-repository-types'
import { STORAGE_V2_SCHEMA_VERSION, type StorageV2Snapshot } from '@/core/storage/storage-v2-types'
import type { CredentialRepository } from '@/core/keyring/ports/credential-repository'
import type { StorageV2Repository } from '@/core/storage/storage-v2-repository'
import { bytesToHex } from '@/lib/bytes'
import { BITCOIN_ADDRESS_POLICY } from '@/core/chains/bitcoin'
import { parseChainId } from '@/core/chains/registry'
import { CompatibilityWorkerHost } from './migration/compatibility-worker-host'
import type {
  CompatibilityAccountRequest,
  CompatibilityWorkerRequest,
  CompatibilityWorkerResult
} from './migration/compatibility-worker-protocol'
import { parseRawEncryptedVault } from '@/core/keyring/protocol/raw-wallet-engine'
import {
  decodeV1EncryptedCredentialEnvelope,
  encodeV1EncryptedCredentialEnvelope,
  type V1EncryptedCredentialEnvelope
} from './migration/v1-credential-envelope'

export type SoftwareChainProfile = Pick<
  CompatibilityWorkerRequest,
  'zcashNetwork' | 'zcashChainId' | 'evmChainId' | 'bitcoinChainId'
>

export interface SoftwareInventoryOptions {
  readonly credentialRepository: CredentialRepository
  readonly storageRepository: StorageV2Repository
  readonly compatibilityWorker?: Pick<CompatibilityWorkerHost, 'migrate'>
  readonly now?: () => number
}

export interface SoftwareInventoryAccount {
  readonly id: string
  readonly displayName: string
  readonly accountIndex: number
  readonly createdAt: number
  readonly addresses: CompatibilityAccountRequest['expectedZcash']
}

export interface SoftwareInventoryWallet {
  readonly id: string
  readonly displayName: string
  readonly createdAt: number
  readonly accounts: readonly SoftwareInventoryAccount[]
}

export interface PreparedInventoryWallet {
  readonly wallet: SoftwareInventoryWallet
  readonly envelope: V1EncryptedCredentialEnvelope
  readonly result: CompatibilityWorkerResult
  readonly existingCredentialSet?: CredentialSetRecord
  readonly newAccounts: readonly SoftwareInventoryAccount[]
}

export interface SoftwareInventoryResult {
  readonly status: 'synchronized' | 'already-synchronized'
  readonly generationId: string
  readonly transactionId?: string
  readonly provisionedKeyDomainIds: readonly string[]
  readonly addedAccountIds: readonly string[]
}

const TEXT_ENCODER = new TextEncoder()

async function sha256(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', TEXT_ENCODER.encode(value))
  return bytesToHex(new Uint8Array(digest))
}

export function assertChainProfile(input: SoftwareChainProfile): void {
  const zcash = parseChainId(input.zcashChainId)
  const evm = parseChainId(input.evmChainId)
  const bitcoin = parseChainId(input.bitcoinChainId)
  if (
    zcash.namespace !== 'bip122' ||
    evm.namespace !== 'eip155' ||
    bitcoin.namespace !== 'bip122'
  ) {
    throw new Error('Software inventory chain profile has invalid namespaces')
  }
}

function nextJournal(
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

function assertAdvanced(status: string, label: string): void {
  if (status !== 'advanced' && status !== 'already-applied') {
    throw new Error(`${label} failed: ${status}`)
  }
}

function enginePayload(value: unknown): Uint8Array {
  return TEXT_ENCODER.encode(JSON.stringify(value))
}

function decodeEnginePayload(value: Uint8Array) {
  try {
    return parseRawEncryptedVault(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(value))
    )
  } catch {
    throw new Error('Invalid staged Multichain inventory envelope')
  }
}

export function findResultAccount(
  result: CompatibilityWorkerResult,
  account: SoftwareInventoryAccount
) {
  const derived = result.accounts.find(item => item.accountIndex === account.accountIndex)
  if (!derived) throw new Error('Compatibility Worker omitted an Account')
  return derived
}

function appendSoftwareAccounts(
  item: PreparedInventoryWallet,
  keyDomainId: ReturnType<typeof parseKeyDomainId>,
  entityId: (kind: string, index: number, role: string) => string,
  accounts: StorageV2Snapshot['accounts'][number][],
  chainAccounts: StorageV2Snapshot['chainAccounts'][number][],
  addresses: StorageV2Snapshot['addresses'][number][]
) {
  const chainAccountId = (index: number, role: string) =>
    parseChainAccountId(entityId('chain-account', index, role))
  for (const account of item.newAccounts) {
    const result = findResultAccount(item.result, account)
    const scope = { keyDomainId, accountId: parseAccountId(account.id) }
    accounts.push({
      id: scope.accountId,
      keyDomainId,
      accountIndex: parseAccountIndex(account.accountIndex),
      displayName: account.displayName,
      createdAt: account.createdAt
    })
    const zcashChainAccountId = chainAccountId(account.accountIndex, 'zcash')
    const evmChainAccountId = chainAccountId(account.accountIndex, 'evm')
    const bitcoinChainAccountId = chainAccountId(account.accountIndex, 'bitcoin')
    chainAccounts.push(
      {
        id: zcashChainAccountId,
        scope: { ...scope, chainId: parseChainId(result.zcash.chainId).id },
        derivation: { scheme: 'zip32-unified', path: result.zcash.derivationPath },
        identity: { kind: 'account-identifier', value: result.zcash.identity },
        createdAt: account.createdAt
      },
      {
        id: evmChainAccountId,
        scope: { ...scope, chainId: parseChainId(result.evm.chainId).id },
        derivation: { scheme: 'bip44', path: result.evm.derivationPath },
        identity: { kind: 'account-identifier', value: result.evm.identity },
        createdAt: account.createdAt
      },
      {
        id: bitcoinChainAccountId,
        scope: { ...scope, chainId: parseChainId(result.bitcoin.chainId).id },
        derivation: {
          scheme: BITCOIN_ADDRESS_POLICY.defaultCreate.derivationScheme,
          path: result.bitcoin.derivationPath
        },
        identity: { kind: 'account-identifier', value: result.bitcoin.identity },
        createdAt: account.createdAt
      }
    )
    const address = (role: string) =>
      parseAddressId(entityId('address', account.accountIndex, role))
    addresses.push(
      {
        id: address('zcash-full-unified'),
        chainAccountId: zcashChainAccountId,
        value: result.zcash.identity,
        scheme: 'zcash-full-unified',
        purpose: 'identity',
        derivation: { scheme: 'zip32-unified', path: result.zcash.derivationPath },
        rotatable: false,
        preferredForReceive: false,
        privacy: 'mixed',
        walletCompatibility: 'limited'
      },
      {
        id: address('zcash-shielded'),
        chainAccountId: zcashChainAccountId,
        value: account.addresses.shielded,
        scheme: 'zcash-shielded-unified',
        purpose: 'receive',
        rotatable: true,
        preferredForReceive: true,
        privacy: 'shielded',
        walletCompatibility: 'limited'
      },
      {
        id: address('zcash-transparent'),
        chainAccountId: zcashChainAccountId,
        value: account.addresses.transparent,
        scheme: 'zcash-transparent-p2pkh',
        purpose: 'receive',
        rotatable: false,
        preferredForReceive: false,
        privacy: 'transparent',
        walletCompatibility: 'broad'
      },
      {
        id: address('evm'),
        chainAccountId: evmChainAccountId,
        value: result.evm.identity,
        scheme: 'evm',
        purpose: 'identity',
        derivation: { scheme: 'bip44', path: result.evm.derivationPath },
        rotatable: false,
        preferredForReceive: true,
        privacy: 'transparent',
        walletCompatibility: 'broad'
      },
      {
        id: address('bitcoin-receive-0'),
        chainAccountId: bitcoinChainAccountId,
        value: result.bitcoin.identity,
        scheme: BITCOIN_ADDRESS_POLICY.defaultCreate.addressScheme,
        purpose: 'receive',
        derivation: {
          scheme: BITCOIN_ADDRESS_POLICY.defaultCreate.derivationScheme,
          path: result.bitcoin.derivationPath
        },
        rotatable: true,
        preferredForReceive: true,
        privacy: 'transparent',
        walletCompatibility: 'broad'
      }
    )
  }
}

type InventoryOperation = 'create' | 'migrate'

export class SoftwareWalletInventoryWriter {
  private readonly credentialRepository: CredentialRepository
  private readonly storageRepository: StorageV2Repository
  private readonly compatibilityWorker: Pick<CompatibilityWorkerHost, 'migrate'>
  private readonly now: () => number

  constructor(options: SoftwareInventoryOptions) {
    this.credentialRepository = options.credentialRepository
    this.storageRepository = options.storageRepository
    this.compatibilityWorker = options.compatibilityWorker ?? new CompatibilityWorkerHost()
    this.now = options.now ?? Date.now
  }

  async load(operation: InventoryOperation) {
    const source = await readActiveStorageV2Snapshot(this.storageRepository)
    let pending = await this.credentialRepository.findIncompleteJournal(operation)
    if (
      operation === 'create' &&
      pending &&
      !pending.transactionId.startsWith('credential:inventory:')
    ) {
      throw new Error('Another credential creation is incomplete')
    }
    if (pending && pending.targetMetadataGenerationId === source?.manifest.generationId) {
      await this.finish(pending)
      pending = null
    }
    return { source, pending }
  }

  private async finish(pending: CredentialTransactionJournal) {
    if (pending.phase === 'committing') {
      const committed = nextJournal(pending, 'committed-pending-cleanup', this.now())
      assertAdvanced(
        await this.credentialRepository.advanceJournal(committed, pending.revision),
        'Credential inventory commit finalization'
      )
      pending = committed
    }
    if (pending.phase === 'committed-pending-cleanup') {
      const complete = nextJournal(pending, 'complete', this.now())
      assertAdvanced(
        await this.credentialRepository.advanceJournal(complete, pending.revision),
        'Credential inventory completion'
      )
      pending = complete
    }
    if (pending.phase !== 'complete') {
      throw new Error(`Credential inventory stopped in phase: ${pending.phase}`)
    }
  }

  async activeCredential(domain: StorageV2Snapshot['keyDomains'][number]) {
    const activation = await this.credentialRepository.validateForActivation(
      domain.credentialRef,
      domain.id
    )
    if (activation.status !== 'active' || !activation.record) {
      throw new Error(`Existing CredentialSet is not active: ${activation.status}`)
    }
    const manifest = activation.record.manifest
    if (
      domain.source.kind !== 'software' ||
      manifest.source !== 'software' ||
      domain.source.mnemonicWordCount !== manifest.mnemonicWordCount
    ) {
      throw new Error('Software inventory credential metadata mismatch')
    }
    return activation.record
  }

  async boundVault(
    walletId: string,
    envelope: V1EncryptedCredentialEnvelope,
    password: string,
    pending: CredentialTransactionJournal | null,
    existingCredentialSet?: CredentialSetRecord
  ) {
    const transition = pending?.transitions.find(item => item.keyDomainId === walletId)
    if (!transition && !existingCredentialSet) return undefined
    const target =
      existingCredentialSet ??
      (transition && transition.kind !== 'retire'
        ? await this.credentialRepository.getCredentialSet(transition.targetCredentialSetRef)
        : undefined)
    if (
      !target ||
      target.manifest.source !== 'software' ||
      target.manifest.keyDomainId !== walletId
    ) {
      throw new Error('Software inventory CredentialSet is missing')
    }
    const zcash = await this.credentialRepository.getEnvelope(
      target.manifest.engines.zcash.credentialRef
    )
    const multichain = await this.credentialRepository.getEnvelope(
      target.manifest.engines.multichain.credentialRef
    )
    if (!zcash || !multichain) throw new Error('Software inventory engine envelope is missing')
    const payloads = await readLegacyOrAuthenticatedSoftwareCredentialEnvelopePair(
      { zcash, multichain },
      password
    )
    const stored = decodeV1EncryptedCredentialEnvelope(payloads.zcash)
    if (
      stored.salt !== envelope.salt ||
      stored.iv !== envelope.iv ||
      stored.encryptedData !== envelope.encryptedData
    ) {
      throw new Error('Software inventory credential envelope mismatch')
    }
    return {
      vault: decodeEnginePayload(payloads.multichain),
      mnemonicWordCount: target.manifest.mnemonicWordCount
    }
  }

  async derive(input: {
    wallet: SoftwareInventoryWallet
    envelope: V1EncryptedCredentialEnvelope
    password: string
    chains: SoftwareChainProfile
    targetVault?: Pick<CompatibilityWorkerResult, 'vault' | 'mnemonicWordCount'>
  }) {
    const { wallet, envelope, password, chains, targetVault } = input
    const result = await this.compatibilityWorker.migrate({
      operation: 'migrate',
      envelope,
      password,
      ...(targetVault === undefined ? {} : { targetVault: targetVault.vault }),
      ...chains,
      accounts: wallet.accounts.map(account => ({
        accountIndex: account.accountIndex,
        expectedZcash: account.addresses
      }))
    })
    if (result.operation !== 'migrate' || result.accounts.length !== wallet.accounts.length) {
      throw new Error('Compatibility Worker returned an incomplete inventory result')
    }
    if (targetVault && targetVault.mnemonicWordCount !== result.mnemonicWordCount) {
      throw new Error('Software inventory mnemonic metadata mismatch')
    }
    if (
      result.accounts.some(
        account =>
          account.zcash.chainId !== chains.zcashChainId ||
          account.evm.chainId !== chains.evmChainId ||
          account.bitcoin.chainId !== chains.bitcoinChainId
      )
    ) {
      throw new Error('Compatibility Worker returned an unexpected chain')
    }
    return result
  }

  async write(input: {
    source: StorageV2Snapshot | null
    pending: CredentialTransactionJournal | null
    operation: InventoryOperation
    entityNamespace: string
    prepared: readonly PreparedInventoryWallet[]
    password: string
    canonicalSource: string
    createdAt: number
    activeAccount: StorageV2Snapshot['manifest']['activeAccount']
  }): Promise<SoftwareInventoryResult> {
    const { source, operation, entityNamespace, prepared, password, activeAccount } = input
    let { pending } = input
    const fingerprint = parseStorageV2SourceFingerprint(await sha256(input.canonicalSource))
    const generationId = parseStorageV2GenerationId(`storage-v2:inventory:${fingerprint}`)
    const transactionId = parseCredentialTransactionId(`credential:inventory:${fingerprint}`)
    if (
      pending &&
      (pending.targetMetadataGenerationId !== generationId ||
        pending.transactionId !== transactionId)
    ) {
      throw new Error('Another credential inventory transaction is incomplete')
    }
    const createdAt = pending?.createdAt ?? input.createdAt
    const provisioned = prepared.filter(item => item.existingCredentialSet === undefined)
    const keyDomains = [...(source?.keyDomains ?? [])]
    const accounts = [...(source?.accounts ?? [])]
    const chainAccounts = [...(source?.chainAccounts ?? [])]
    const addresses = [...(source?.addresses ?? [])]
    const stagedSets: CredentialSetRecord[] = []
    const stagedEnvelopes: EncryptedCredentialEnvelopeRecord[] = []
    const transitions: CredentialTransactionJournal['transitions'][number][] = []
    for (const item of prepared) {
      if (item.newAccounts.length === 0) continue
      const suffix = (await sha256(`${fingerprint}:${item.wallet.id}`)).slice(0, 32)
      const keyDomainId = parseKeyDomainId(item.wallet.id)
      const entityId = (kind: string, index: number, role: string) =>
        `${kind}:${entityNamespace}:${suffix}:${index}:${role}`
      appendSoftwareAccounts(item, keyDomainId, entityId, accounts, chainAccounts, addresses)
      if (!item.existingCredentialSet) {
        const target = {
          credentialGenerationId: parseCredentialGenerationId(
            `credential-generation:inventory:${suffix}`
          ),
          credentialSetRef: parseCredentialRef(`credential-set:inventory:${suffix}`),
          zcashCredentialRef: parseEngineCredentialRef(`credential:inventory:${suffix}:zcash`),
          multichainCredentialRef: parseEngineCredentialRef(
            `credential:inventory:${suffix}:multichain`
          )
        }
        keyDomains.push({
          id: keyDomainId,
          credentialRef: target.credentialSetRef,
          source: { kind: 'software', mnemonicWordCount: item.result.mnemonicWordCount },
          displayName: item.wallet.displayName,
          createdAt: item.wallet.createdAt
        })
        const firstAccount = item.newAccounts[0]
        const zcashChainAccountId = parseChainAccountId(
          entityId('chain-account', firstAccount.accountIndex, 'zcash')
        )
        const evmChainAccountId = parseChainAccountId(
          entityId('chain-account', firstAccount.accountIndex, 'evm')
        )
        const envelopes = await authenticateSoftwareCredentialEnvelopePair(
          {
            zcash: {
              schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
              transactionId,
              aad: {
                schemaVersion: CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION,
                engine: 'zcash',
                keyDomainId,
                credentialGenerationId: target.credentialGenerationId,
                credentialRef: target.zcashCredentialRef,
                formatVersion: 1
              },
              encryptedPayload: encodeV1EncryptedCredentialEnvelope(item.envelope),
              createdAt
            },
            multichain: {
              schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
              transactionId,
              aad: {
                schemaVersion: CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION,
                engine: 'multichain',
                keyDomainId,
                credentialGenerationId: target.credentialGenerationId,
                credentialRef: target.multichainCredentialRef,
                formatVersion: 1
              },
              encryptedPayload: enginePayload(item.result.vault),
              createdAt
            }
          },
          password
        )
        stagedEnvelopes.push(envelopes.zcash, envelopes.multichain)
        stagedSets.push({
          schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
          transactionId,
          credentialSetRef: target.credentialSetRef,
          manifest: {
            schemaVersion: CREDENTIAL_SET_SCHEMA_VERSION,
            credentialGenerationId: target.credentialGenerationId,
            keyDomainId,
            source: 'software',
            mnemonicWordCount: item.result.mnemonicWordCount,
            zcashSeedPolicy: 'direct-bip39-v1',
            engines: {
              zcash: {
                credentialRef: target.zcashCredentialRef,
                formatVersion: 1,
                verificationAnchorRef: buildChainAccountVerificationAnchorRef(zcashChainAccountId)
              },
              multichain: {
                credentialRef: target.multichainCredentialRef,
                formatVersion: 1,
                verificationAnchorRef: buildChainAccountVerificationAnchorRef(evmChainAccountId)
              }
            },
            createdAt,
            verifiedAt: createdAt
          }
        })
        transitions.push(
          Object.freeze({
            kind: 'provision' as const,
            keyDomainId,
            targetCredentialGenerationId: target.credentialGenerationId,
            targetCredentialSetRef: target.credentialSetRef,
            stagedRefs: Object.freeze([
              parseCredentialArtifactRef(target.zcashCredentialRef),
              parseCredentialArtifactRef(target.multichainCredentialRef)
            ])
          })
        )
      }
    }
    const targetSnapshot = parseStorageV2Snapshot({
      manifest: {
        schemaVersion: STORAGE_V2_SCHEMA_VERSION,
        generationId,
        status: 'verified',
        sourceFingerprint: fingerprint,
        mainKeyDomainId: source?.manifest.mainKeyDomainId ?? keyDomains[0]?.id,
        ...(activeAccount ? { activeAccount } : {}),
        counts: {
          keyDomains: keyDomains.length,
          accounts: accounts.length,
          chainAccounts: chainAccounts.length,
          addresses: addresses.length
        },
        createdAt,
        verifiedAt: createdAt
      },
      keyDomains,
      accounts,
      chainAccounts,
      addresses
    })
    if (transitions.length && (!pending || pending.phase === 'staging')) {
      const journal: CredentialTransactionJournal =
        pending ??
        Object.freeze({
          schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
          transactionId,
          operation,
          targetMetadataGenerationId: generationId,
          transitions: Object.freeze(transitions),
          phase: 'staging',
          revision: 0,
          createdAt,
          updatedAt: createdAt
        })
      const stageStatus = await this.credentialRepository.stageTransaction(
        journal,
        stagedEnvelopes,
        stagedSets
      )
      if (stageStatus !== 'staged' && stageStatus !== 'already-staged') {
        throw new Error(`Credential inventory staging failed: ${stageStatus}`)
      }
      pending = journal
    }

    await this.storageRepository.stage(targetSnapshot)
    if (pending?.phase === 'staging') {
      const verified = nextJournal(pending, 'verified', this.now())
      assertAdvanced(
        await this.credentialRepository.advanceJournal(verified, pending.revision),
        'Credential inventory verification'
      )
      pending = verified
    }
    if (pending?.phase === 'verified') {
      const committing = nextJournal(pending, 'committing', this.now())
      assertAdvanced(
        await this.credentialRepository.advanceJournal(committing, pending.revision),
        'Credential inventory commit preparation'
      )
      pending = committing
    }

    const activePointer = await this.storageRepository.getActivePointer()
    if (activePointer?.generationId !== generationId) {
      if (activePointer?.generationId !== source?.manifest.generationId) {
        throw new Error('Storage V2 active generation changed during inventory synchronization')
      }
      const commitStatus = await commitCredentialBoundStorageV2Pointer(
        this.storageRepository,
        this.credentialRepository,
        {
          schemaVersion: STORAGE_V2_SCHEMA_VERSION,
          generationId,
          sourceFingerprint: fingerprint,
          committedAt: Math.max(createdAt, this.now())
        },
        source?.manifest.generationId ?? null,
        pending?.transactionId
      )
      if (commitStatus !== 'committed') {
        throw new Error(`Credential-bound inventory commit failed: ${commitStatus}`)
      }
    }
    if (pending) await this.finish(pending)
    return Object.freeze({
      status: 'synchronized',
      generationId,
      ...(pending ? { transactionId: pending.transactionId } : {}),
      provisionedKeyDomainIds: Object.freeze(provisioned.map(item => item.wallet.id)),
      addedAccountIds: Object.freeze(
        prepared.flatMap(item => item.newAccounts.map(account => account.id))
      )
    })
  }
}

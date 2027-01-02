import { commitCredentialBoundStorageV2Pointer } from '@/core/keyring/application'
import {
  CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION,
  CREDENTIAL_SET_SCHEMA_VERSION,
  hardwareCredentialMetadataEquals,
  parseCredentialGenerationId,
  parseCredentialRef,
  parseEngineCredentialRef,
  type CredentialGenerationId,
  type CredentialRef,
  type EngineCredentialRef,
  type KeyDomainId,
  type HardwareCredentialMetadata,
  type VerificationAnchorRef
} from '@/core/keyring/domain'
import type { StoredHardwareCredential } from '@/core/wallet/hardware-wallet-data'
import { SecureStorage } from '@/infrastructure/keyring/secure-storage'
import {
  parseCredentialArtifactRef,
  parseCredentialTransactionId,
  parseCredentialTransactionJournal,
  parseStorageV2GenerationId,
  parseStorageV2Snapshot,
  parseStorageV2SourceFingerprint
} from '@/infrastructure/persistence/schema'
import {
  CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
  type CredentialTransactionId,
  type CredentialTransactionJournal
} from '@/core/keyring/ports/credential-repository-types'
import {
  STORAGE_V2_SCHEMA_VERSION,
  type StorageV2Snapshot,
  type StorageV2ActivePointer
} from '@/core/storage/storage-v2-types'
import type { CredentialRepository } from '@/core/keyring/ports/credential-repository'
import type { StorageV2Repository } from '@/core/storage/storage-v2-repository'
import {
  authenticateHardwareCredentialEnvelope,
  unwrapHardwareCredentialEnvelope
} from './credential-envelope-authentication'
import {
  decodeV1EncryptedCredentialEnvelope,
  encodeV1EncryptedCredentialEnvelope
} from './migration/v1-credential-envelope'
import { readHardwareCredentialEnvelope } from './migration/hardware-credential-password-change'
import { assertAdvanced, nextJournal, sha256 } from './migration/credential-password-change-support'

interface CredentialIdentity {
  readonly keyDomainId: KeyDomainId
  readonly credentialGenerationId: CredentialGenerationId
  readonly credentialSetRef: CredentialRef
  readonly engineCredentialRef: EngineCredentialRef
}

export async function commitHardwareAccountBinding(
  repositories: {
    storageRepository: StorageV2Repository
    credentialRepository: CredentialRepository
  },
  context: {
    snapshot: StorageV2Snapshot
    pointer: StorageV2ActivePointer
    domain: StorageV2Snapshot['keyDomains'][number]
    password: string
  },
  credential: StoredHardwareCredential,
  validate: () => Promise<void>
) {
  const { credentialRepository, storageRepository } = repositories
  const { snapshot, pointer, domain, password } = context
  const source = await credentialRepository.getCredentialSet(domain.credentialRef)
  if (
    source?.manifest.source !== 'hardware' ||
    !source.manifest.engines.multichain ||
    source.manifest.engines.zcash
  ) {
    throw new Error('Invalid hardware EVM credential engines')
  }
  const { formatVersion, verificationAnchorRef } = source.manifest.engines.multichain
  const pending = await credentialRepository.findIncompleteJournal('migrate')
  const prefix = 'credential:incognito:'
  const transition = pending?.transitions[0]
  if (
    pending &&
    (!pending.transactionId.startsWith(prefix) ||
      pending.transitions.length !== 1 ||
      transition?.kind !== 'replace' ||
      transition.keyDomainId !== domain.id ||
      transition.sourceCredentialGenerationId !== source.manifest.credentialGenerationId)
  ) {
    throw new Error('Another credential migration is pending')
  }
  const revision =
    pending?.transactionId.slice(prefix.length) ?? (await sha256(crypto.randomUUID()))
  const credentialSetRef = parseCredentialRef(`credential-set:incognito:${revision}`)
  const createdAt = pending?.createdAt ?? Date.now()
  const target = parseStorageV2Snapshot({
    ...snapshot,
    manifest: {
      ...snapshot.manifest,
      generationId: parseStorageV2GenerationId(`storage-v2:incognito:${revision}`),
      sourceFingerprint: parseStorageV2SourceFingerprint(revision),
      createdAt,
      verifiedAt: createdAt
    },
    keyDomains: snapshot.keyDomains.map(item =>
      item.id === domain.id ? { ...item, credentialRef: credentialSetRef } : item
    )
  })
  await commitHardwareCredential({
    storageRepository,
    credentialRepository,
    now: Date.now,
    credential,
    password,
    metadata: source.manifest.hardware,
    transactionId: parseCredentialTransactionId(`${prefix}${revision}`),
    activePointer: pointer,
    existing: domain,
    target,
    verificationAnchorRef,
    formatVersion,
    identity: {
      keyDomainId: domain.id,
      credentialSetRef,
      credentialGenerationId: parseCredentialGenerationId(
        `credential-generation:incognito:${revision}`
      ),
      engineCredentialRef: parseEngineCredentialRef(`credential:incognito:${revision}:multichain`)
    },
    validate
  })
  return target
}

export async function commitHardwareCredential(input: {
  storageRepository: StorageV2Repository
  credentialRepository: CredentialRepository
  now: () => number
  credential: StoredHardwareCredential
  password: string
  metadata: HardwareCredentialMetadata
  identity: CredentialIdentity
  transactionId: CredentialTransactionId
  activePointer: StorageV2ActivePointer | null
  existing?: { credentialRef: CredentialRef }
  target: StorageV2Snapshot
  verificationAnchorRef: VerificationAnchorRef
  formatVersion: number
  validate?: () => Promise<void>
}) {
  const {
    storageRepository,
    credentialRepository,
    now,
    credential,
    identity,
    transactionId,
    activePointer,
    existing,
    target,
    metadata,
    verificationAnchorRef,
    formatVersion
  } = input
  const { keyDomainId } = identity
  const { generationId, sourceFingerprint, createdAt } = target.manifest
  let journal = await credentialRepository.getJournal(transactionId)
  if (journal && !['staging', 'verified', 'committing'].includes(journal.phase)) {
    throw new Error('Hardware credential transaction is no longer pending')
  }
  if (!journal) {
    const encrypted = await SecureStorage.encrypt(JSON.stringify(credential), input.password)
    const envelope = await authenticateHardwareCredentialEnvelope(
      {
        schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
        transactionId,
        aad: {
          schemaVersion: CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION,
          engine: 'multichain',
          keyDomainId,
          credentialGenerationId: identity.credentialGenerationId,
          credentialRef: identity.engineCredentialRef,
          formatVersion
        },
        encryptedPayload: encodeV1EncryptedCredentialEnvelope(encrypted),
        createdAt
      },
      input.password
    )
    const credentialSet = {
      schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
      transactionId,
      credentialSetRef: identity.credentialSetRef,
      manifest: {
        schemaVersion: CREDENTIAL_SET_SCHEMA_VERSION,
        credentialGenerationId: identity.credentialGenerationId,
        keyDomainId,
        source: 'hardware' as const,
        hardware: metadata,
        engines: {
          multichain: {
            credentialRef: identity.engineCredentialRef,
            formatVersion,
            verificationAnchorRef
          }
        },
        createdAt,
        verifiedAt: createdAt
      }
    }
    const sourceSet = existing
      ? await credentialRepository.getCredentialSet(existing.credentialRef)
      : null
    if (existing && !sourceSet) throw new Error('Active Hardware CredentialSet is missing')
    journal = {
      schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
      transactionId,
      operation: existing ? 'migrate' : 'create',
      targetMetadataGenerationId: generationId,
      transitions: [
        existing && sourceSet
          ? {
              kind: 'replace' as const,
              keyDomainId,
              sourceCredentialGenerationId: sourceSet.manifest.credentialGenerationId,
              targetCredentialGenerationId: identity.credentialGenerationId,
              targetCredentialSetRef: identity.credentialSetRef,
              stagedRefs: [parseCredentialArtifactRef(identity.engineCredentialRef)],
              retiredRefs: [
                parseCredentialArtifactRef(existing.credentialRef),
                ...Object.values(sourceSet.manifest.engines)
                  .filter(item => item !== undefined)
                  .map(item => parseCredentialArtifactRef(item.credentialRef))
              ]
            }
          : {
              kind: 'provision' as const,
              keyDomainId,
              targetCredentialGenerationId: identity.credentialGenerationId,
              targetCredentialSetRef: identity.credentialSetRef,
              stagedRefs: [parseCredentialArtifactRef(identity.engineCredentialRef)]
            }
      ],
      phase: 'staging',
      revision: 0,
      createdAt,
      updatedAt: createdAt
    }
    const staged = await credentialRepository.stageTransaction(journal, [envelope], [credentialSet])
    if (staged !== 'staged' && staged !== 'already-staged')
      throw new Error(`Hardware credential staging failed: ${staged}`)
  }
  await storageRepository.stage(target)
  await verifyCredential(
    credentialRepository,
    identity,
    credential,
    metadata,
    input.password,
    transactionId
  )
  if (journal.phase === 'staging') {
    const next = nextJournal(journal, 'verified', now())
    assertAdvanced(
      await credentialRepository.advanceJournal(next, journal.revision),
      'Hardware credential verification'
    )
    journal = next
  }
  if (journal.phase === 'verified') {
    try {
      await input.validate?.()
    } catch (error) {
      const cancelled = parseCredentialTransactionJournal({
        ...nextJournal(journal, 'failed', now()),
        lastErrorCode: 'HARDWARE_SETUP_CANCELLED'
      })
      assertAdvanced(
        await credentialRepository.advanceJournal(cancelled, journal.revision),
        'Hardware setup cancellation'
      )
      await storageRepository.discardUncommittedGeneration(generationId)
      throw error
    }
    const next = nextJournal(journal, 'committing', now())
    assertAdvanced(
      await credentialRepository.advanceJournal(next, journal.revision),
      'Hardware credential commit preparation'
    )
    journal = next
  } else if (journal.phase === 'committing') {
    await input.validate?.()
  }
  if (journal.phase === 'committing') {
    const pointer = await storageRepository.getActivePointer()
    if (pointer?.generationId !== generationId) {
      if ((pointer?.generationId ?? null) !== (activePointer?.generationId ?? null)) {
        throw new Error('Storage V2 generation changed during Hardware provisioning')
      }
      const status = await commitCredentialBoundStorageV2Pointer(
        storageRepository,
        credentialRepository,
        {
          schemaVersion: STORAGE_V2_SCHEMA_VERSION,
          generationId,
          sourceFingerprint,
          committedAt: Math.max(target.manifest.verifiedAt ?? 0, now())
        },
        activePointer?.generationId ?? null,
        transactionId
      )
      if (status !== 'committed') throw new Error(`Hardware provisioning commit failed: ${status}`)
    }
  }
  await finishHardwareCredentialCommit(credentialRepository, journal, now)
}

export async function finishHardwareCredentialCommit(
  credentialRepository: CredentialRepository,
  journal: CredentialTransactionJournal,
  now: () => number
) {
  if (journal.phase === 'committing') {
    const next = nextJournal(journal, 'committed-pending-cleanup', now())
    assertAdvanced(
      await credentialRepository.advanceJournal(next, journal.revision),
      'Hardware commit finalization'
    )
    journal = next
  }
  if (journal.phase === 'committed-pending-cleanup') {
    for (const transition of journal.transitions) {
      if (transition.kind !== 'replace') continue
      const sourceSet = await credentialRepository.getCredentialSetByGeneration(
        transition.sourceCredentialGenerationId
      )
      if (!sourceSet) throw new Error('Retired Hardware CredentialSet is missing')
      const retirement = await credentialRepository.retire({
        schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
        credentialSetRef: sourceSet.credentialSetRef,
        credentialGenerationId: sourceSet.manifest.credentialGenerationId,
        keyDomainId: sourceSet.manifest.keyDomainId,
        reason: 'superseded',
        replacementCredentialSetRef: transition.targetCredentialSetRef,
        transactionId: journal.transactionId,
        retiredAt: journal.updatedAt
      })
      if (retirement !== 'created' && retirement !== 'already-exists') {
        throw new Error(`Hardware credential retirement failed: ${retirement}`)
      }
      const purged = await credentialRepository.purgeRetiredEnvelopes(
        sourceSet.credentialSetRef,
        journal.transactionId
      )
      if (purged !== 'purged' && purged !== 'already-purged') {
        throw new Error(`Hardware credential cleanup failed: ${purged}`)
      }
    }
    const next = nextJournal(journal, 'complete', now())
    assertAdvanced(
      await credentialRepository.advanceJournal(next, journal.revision),
      'Hardware cleanup'
    )
  }
}

async function verifyCredential(
  credentialRepository: CredentialRepository,
  identity: CredentialIdentity,
  expected: StoredHardwareCredential,
  metadata: HardwareCredentialMetadata,
  password: string,
  transactionId: CredentialTransactionId
): Promise<void> {
  const set = await credentialRepository.getCredentialSet(identity.credentialSetRef)
  if (
    !set ||
    set.transactionId !== transactionId ||
    set.manifest.keyDomainId !== identity.keyDomainId ||
    set.manifest.source !== 'hardware' ||
    !hardwareCredentialMetadataEquals(set.manifest.hardware, metadata) ||
    set.manifest.credentialGenerationId !== identity.credentialGenerationId ||
    set.manifest.engines.multichain?.credentialRef !== identity.engineCredentialRef
  ) {
    throw new Error('Staged Hardware CredentialSet does not match')
  }
  const envelope = await credentialRepository.getEnvelope(identity.engineCredentialRef)
  if (
    !envelope ||
    envelope.transactionId !== transactionId ||
    envelope.aad.keyDomainId !== identity.keyDomainId ||
    envelope.aad.credentialGenerationId !== identity.credentialGenerationId ||
    envelope.aad.credentialRef !== identity.engineCredentialRef
  ) {
    throw new Error('Staged Hardware credential envelope is missing')
  }
  const legacy = decodeV1EncryptedCredentialEnvelope(
    await unwrapHardwareCredentialEnvelope(envelope, password)
  )
  const actual = await readHardwareCredentialEnvelope(legacy, password)
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error('Staged Hardware credential payload changed')
  }
}

import { commitCredentialBoundStorageV2Pointer } from '@/core/keyring/application'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import {
  CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION,
  CREDENTIAL_SET_SCHEMA_VERSION,
  parseCredentialGenerationId,
  parseCredentialRef,
  parseEngineCredentialRef,
  type CredentialEngine,
  type CredentialEngineMetadata,
  type CredentialSetManifest
} from '@/core/keyring/domain'
import {
  parseCredentialArtifactRef,
  parseCredentialTransactionId,
  parseStorageV2GenerationId,
  parseStorageV2SourceFingerprint
} from '@/infrastructure/persistence/schema'
import {
  CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
  type CredentialTransactionJournal
} from '@/core/keyring/ports/credential-repository-types'
import { STORAGE_V2_SCHEMA_VERSION, type StorageV2Snapshot } from '@/core/storage/storage-v2-types'
import type { CredentialRepository } from '@/core/keyring/ports/credential-repository'
import type { StorageV2Repository } from '@/core/storage/storage-v2-repository'
import {
  authenticateHardwareCredentialEnvelope,
  authenticatePrivateKeyCredentialEnvelope,
  authenticateSoftwareCredentialEnvelopePair,
  readLegacyOrAuthenticatedSoftwareCredentialEnvelopePair,
  unwrapPrivateKeyCredentialEnvelope
} from '@/infrastructure/keyring/credential-envelope-authentication'
import { rewrapPrivateKeyVault } from '@/infrastructure/keyring/private-key-vault-rewrap'
import { recoverActiveIncognitoCommit } from '../active-hardware-credential-inventory'
import {
  nearAttachedKeySlotId,
  openNearAttachedKeySlot,
  openNearAttachedRecoveryPhrase,
  rewrapNearAttachedKeySlots
} from '../near-attached-keys/slot'
import { CompatibilityWorkerHost } from './compatibility-worker-host'
import { buildPasswordChangeSnapshot } from './password-change-snapshot'
import { encodeV1EncryptedCredentialEnvelope } from './v1-credential-envelope'

import {
  assertAccountAnchors,
  assertAdvanced,
  decodeVault,
  encodeVault,
  nextJournal,
  sha256,
  type CompatibilityPasswordChangePort,
  type CredentialPasswordChangeCoordinatorOptions,
  type CredentialPasswordChangeInput,
  type CredentialPasswordChangeRecoveryInput,
  type CredentialPasswordChangeResult,
  type PreparedPasswordChange,
  type SoftwareCredentialSetRecord
} from './credential-password-change-support'
import { CredentialPasswordChangeRecovery } from './credential-password-change-recovery'
import {
  hardwareCredentialMatchesMetadata,
  rewrapHardwareCredentialEnvelope
} from './hardware-credential-password-change'

export type {
  CredentialPasswordChangeCoordinatorOptions,
  CredentialPasswordChangeInput,
  CredentialPasswordChangeRecoveryInput,
  CredentialPasswordChangeResult
} from './credential-password-change-support'

async function passwordChangeTransactionId(manifest: StorageV2Snapshot['manifest']) {
  const fingerprint = await sha256(
    JSON.stringify({
      schema: 'credential-password-change-v1',
      generationId: manifest.generationId,
      sourceFingerprint: manifest.sourceFingerprint
    })
  )
  return parseCredentialTransactionId(`credential:change-password:${fingerprint}`)
}

export class CredentialPasswordChangeCoordinator {
  private readonly credentialRepository: CredentialRepository
  private readonly storageRepository: StorageV2Repository
  private readonly compatibilityWorker: CompatibilityPasswordChangePort
  private readonly nearAttachedKeys?: CredentialPasswordChangeCoordinatorOptions['nearAttachedKeys']
  private readonly now: () => number
  private readonly recovery: CredentialPasswordChangeRecovery
  private inFlight = false

  constructor(options: CredentialPasswordChangeCoordinatorOptions) {
    this.credentialRepository = options.credentialRepository
    this.storageRepository = options.storageRepository
    this.compatibilityWorker = options.compatibilityWorker ?? new CompatibilityWorkerHost()
    this.nearAttachedKeys = options.nearAttachedKeys
    this.now = options.now ?? Date.now
    this.recovery = new CredentialPasswordChangeRecovery(
      this.credentialRepository,
      this.compatibilityWorker
    )
  }

  changePassword(input: CredentialPasswordChangeInput): Promise<CredentialPasswordChangeResult> {
    return this.exclusive(async () => {
      if (await this.credentialRepository.findIncompleteJournal('change-password')) {
        throw new Error('Credential password change requires recovery')
      }
      return this.run(input)
    })
  }

  recoverPasswordChange(
    input: CredentialPasswordChangeRecoveryInput
  ): Promise<CredentialPasswordChangeResult | null> {
    return this.exclusive(async () => {
      const journal = await this.credentialRepository.findIncompleteJournal('change-password')
      return journal ? this.run({ ...input, journal }) : null
    })
  }

  private async exclusive<Result>(operation: () => Promise<Result>): Promise<Result> {
    if (this.inFlight) throw new Error('Credential password change is already in progress')
    this.inFlight = true
    try {
      return await operation()
    } finally {
      this.inFlight = false
    }
  }

  private async run(
    input:
      | CredentialPasswordChangeInput
      | (CredentialPasswordChangeRecoveryInput & { journal: CredentialTransactionJournal })
  ): Promise<CredentialPasswordChangeResult> {
    const activeSnapshot = await readActiveStorageV2Snapshot(this.storageRepository)
    if (!activeSnapshot) throw new Error('Storage V2 is not active')

    let journal: CredentialTransactionJournal
    if ('journal' in input) {
      journal = input.journal
    } else {
      await recoverActiveIncognitoCommit(
        this.credentialRepository,
        activeSnapshot,
        input.currentPassword
      )
      const transactionId = await passwordChangeTransactionId(activeSnapshot.manifest)
      const fingerprint = await sha256(`password-change:${transactionId}`)
      const generationId = parseStorageV2GenerationId(`storage-v2:change-password:${fingerprint}`)
      const createdAt = this.now()
      const prepared: PreparedPasswordChange[] = []

      for (const keyDomain of activeSnapshot.keyDomains) {
        const activation = await this.credentialRepository.validateForActivation(
          keyDomain.credentialRef,
          keyDomain.id
        )
        if (activation.status !== 'active' || !activation.record) {
          throw new Error(`Source CredentialSet is not active: ${activation.status}`)
        }
        const sourceSet = activation.record
        if (sourceSet.manifest.source !== keyDomain.source.kind) {
          throw new Error('Password-change CredentialSet source mismatch')
        }
        const suffix = (await sha256(`${transactionId}:${keyDomain.id}`)).slice(0, 32)
        const targetGenerationId = parseCredentialGenerationId(
          `credential-generation:password-change:${suffix}`
        )
        const targetCredentialSetRef = parseCredentialRef(
          `credential-set:password-change:${suffix}`
        )

        if (sourceSet.manifest.source === 'hardware') {
          const sourceEnvelope = await this.recovery.readHardwareEnvelope(
            sourceSet.manifest,
            input.currentPassword
          )
          const rewrapped = await rewrapHardwareCredentialEnvelope(
            sourceEnvelope,
            input.currentPassword,
            input.newPassword
          )
          if (
            !hardwareCredentialMatchesMetadata(rewrapped.credential, sourceSet.manifest.hardware)
          ) {
            throw new Error('Password-change hardware credential metadata mismatch')
          }
          const zcashMetadata = sourceSet.manifest.engines.zcash
          const multichainMetadata = sourceSet.manifest.engines.multichain
          const zcashCredentialRef = zcashMetadata
            ? parseEngineCredentialRef(`credential:password-change:${suffix}:zcash`)
            : undefined
          const multichainCredentialRef = multichainMetadata
            ? parseEngineCredentialRef(`credential:password-change:${suffix}:multichain`)
            : undefined
          let engines: Extract<CredentialSetManifest, { readonly source: 'hardware' }>['engines']
          const engineEntries: [CredentialEngine, CredentialEngineMetadata][] = []
          if (zcashMetadata) {
            if (!zcashCredentialRef) throw new Error('Zcash credential ref is missing')
            const zcash = {
              credentialRef: zcashCredentialRef,
              formatVersion: zcashMetadata.formatVersion,
              verificationAnchorRef: zcashMetadata.verificationAnchorRef
            }
            engineEntries.push(['zcash', zcash])
            if (multichainMetadata) {
              if (!multichainCredentialRef) {
                throw new Error('Multichain credential ref is missing')
              }
              const multichain = {
                credentialRef: multichainCredentialRef,
                formatVersion: multichainMetadata.formatVersion,
                verificationAnchorRef: multichainMetadata.verificationAnchorRef
              }
              engineEntries.push(['multichain', multichain])
              engines = { zcash, multichain }
            } else {
              engines = { zcash }
            }
          } else if (multichainMetadata) {
            if (!multichainCredentialRef) throw new Error('Multichain credential ref is missing')
            const multichain = {
              credentialRef: multichainCredentialRef,
              formatVersion: multichainMetadata.formatVersion,
              verificationAnchorRef: multichainMetadata.verificationAnchorRef
            }
            engineEntries.push(['multichain', multichain])
            engines = { multichain }
          } else {
            throw new Error('Hardware CredentialSet has no engine')
          }
          const targetSet = Object.freeze({
            schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
            transactionId,
            credentialSetRef: targetCredentialSetRef,
            manifest: {
              schemaVersion: CREDENTIAL_SET_SCHEMA_VERSION,
              credentialGenerationId: targetGenerationId,
              keyDomainId: keyDomain.id,
              source: 'hardware' as const,
              hardware: sourceSet.manifest.hardware,
              engines,
              createdAt,
              verifiedAt: createdAt
            }
          }) satisfies PreparedPasswordChange['targetSet']
          const engineEnvelopes = await Promise.all(
            engineEntries.map(async ([engine, metadata]) =>
              authenticateHardwareCredentialEnvelope(
                {
                  schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
                  transactionId,
                  aad: {
                    schemaVersion: CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION,
                    engine,
                    keyDomainId: keyDomain.id,
                    credentialGenerationId: targetGenerationId,
                    credentialRef: metadata.credentialRef,
                    formatVersion: metadata.formatVersion
                  },
                  encryptedPayload: encodeV1EncryptedCredentialEnvelope(rewrapped.targetEnvelope),
                  createdAt
                },
                input.newPassword
              )
            )
          )
          prepared.push({ sourceSet, targetSet, engineEnvelopes })
          continue
        }

        if (sourceSet.manifest.source === 'private-key') {
          const sourceMetadata = sourceSet.manifest.engines.multichain
          const sourceEnvelope = await this.credentialRepository.getEnvelope(
            sourceMetadata.credentialRef
          )
          if (!sourceEnvelope) throw new Error('Private-key source credential is missing')
          const sourcePayload = await unwrapPrivateKeyCredentialEnvelope(
            sourceEnvelope,
            input.currentPassword
          )
          let sourceVault
          try {
            sourceVault = decodeVault(sourcePayload)
          } finally {
            sourcePayload.fill(0)
          }
          const targetVault = await rewrapPrivateKeyVault({
            vault: sourceVault,
            currentPassword: input.currentPassword,
            newPassword: input.newPassword,
            scope: sourceSet.manifest.privateKey
          })
          const multichainCredentialRef = parseEngineCredentialRef(
            `credential:password-change:${suffix}:multichain`
          )
          const targetSet = Object.freeze({
            schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
            transactionId,
            credentialSetRef: targetCredentialSetRef,
            manifest: {
              schemaVersion: CREDENTIAL_SET_SCHEMA_VERSION,
              credentialGenerationId: targetGenerationId,
              keyDomainId: keyDomain.id,
              source: 'private-key' as const,
              privateKey: sourceSet.manifest.privateKey,
              engines: {
                multichain: {
                  credentialRef: multichainCredentialRef,
                  formatVersion: sourceMetadata.formatVersion,
                  verificationAnchorRef: sourceMetadata.verificationAnchorRef
                }
              },
              createdAt,
              verifiedAt: createdAt
            }
          }) satisfies PreparedPasswordChange['targetSet']
          const targetEnvelope = await authenticatePrivateKeyCredentialEnvelope(
            {
              schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
              transactionId,
              aad: {
                schemaVersion: CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION,
                engine: 'multichain',
                keyDomainId: keyDomain.id,
                credentialGenerationId: targetGenerationId,
                credentialRef: multichainCredentialRef,
                formatVersion: sourceMetadata.formatVersion
              },
              encryptedPayload: encodeVault(targetVault),
              createdAt
            },
            input.newPassword
          )
          prepared.push({
            sourceSet,
            targetSet,
            engineEnvelopes: Object.freeze([targetEnvelope])
          })
          continue
        }

        const { request, accounts } = await this.recovery.verifySoftwareCredentials(
          sourceSet.manifest,
          activeSnapshot,
          { password: input.currentPassword, chains: input.chains },
          readLegacyOrAuthenticatedSoftwareCredentialEnvelopePair
        )
        const result = await this.compatibilityWorker.migrate({
          ...request,
          targetPassword: input.newPassword
        })
        if (result.operation !== 'change-password') {
          throw new Error('Compatibility Worker returned the wrong operation result')
        }
        assertAccountAnchors(accounts, result)
        if (sourceSet.manifest.mnemonicWordCount !== result.mnemonicWordCount) {
          throw new Error('Password-change mnemonic metadata mismatch')
        }

        const zcashCredentialRef = parseEngineCredentialRef(
          `credential:password-change:${suffix}:zcash`
        )
        const multichainCredentialRef = parseEngineCredentialRef(
          `credential:password-change:${suffix}:multichain`
        )
        const targetSet = Object.freeze({
          schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
          transactionId,
          credentialSetRef: targetCredentialSetRef,
          manifest: {
            schemaVersion: CREDENTIAL_SET_SCHEMA_VERSION,
            credentialGenerationId: targetGenerationId,
            keyDomainId: keyDomain.id,
            source: 'software' as const,
            mnemonicWordCount: result.mnemonicWordCount,
            zcashSeedPolicy: sourceSet.manifest.zcashSeedPolicy,
            engines: {
              zcash: {
                credentialRef: zcashCredentialRef,
                formatVersion: sourceSet.manifest.engines.zcash.formatVersion,
                verificationAnchorRef: sourceSet.manifest.engines.zcash.verificationAnchorRef
              },
              multichain: {
                credentialRef: multichainCredentialRef,
                formatVersion: sourceSet.manifest.engines.multichain.formatVersion,
                verificationAnchorRef: sourceSet.manifest.engines.multichain.verificationAnchorRef
              }
            },
            createdAt,
            verifiedAt: createdAt
          }
        }) satisfies SoftwareCredentialSetRecord
        const envelopes = await authenticateSoftwareCredentialEnvelopePair(
          {
            zcash: {
              schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
              transactionId,
              aad: {
                schemaVersion: CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION,
                engine: 'zcash',
                keyDomainId: keyDomain.id,
                credentialGenerationId: targetGenerationId,
                credentialRef: zcashCredentialRef,
                formatVersion: sourceSet.manifest.engines.zcash.formatVersion
              },
              encryptedPayload: encodeV1EncryptedCredentialEnvelope(result.retainedV1Envelope),
              createdAt
            },
            multichain: {
              schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
              transactionId,
              aad: {
                schemaVersion: CREDENTIAL_ENVELOPE_AAD_SCHEMA_VERSION,
                engine: 'multichain',
                keyDomainId: keyDomain.id,
                credentialGenerationId: targetGenerationId,
                credentialRef: multichainCredentialRef,
                formatVersion: sourceSet.manifest.engines.multichain.formatVersion
              },
              encryptedPayload: encodeVault(result.vault),
              createdAt
            }
          },
          input.newPassword
        )
        prepared.push({
          sourceSet,
          targetSet,
          engineEnvelopes: Object.freeze([envelopes.zcash, envelopes.multichain])
        })
      }

      journal = Object.freeze({
        schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
        transactionId,
        operation: 'change-password',
        targetMetadataGenerationId: generationId,
        transitions: Object.freeze(
          prepared.map(item => ({
            kind: 'replace' as const,
            keyDomainId: item.targetSet.manifest.keyDomainId,
            sourceCredentialGenerationId: item.sourceSet.manifest.credentialGenerationId,
            targetCredentialGenerationId: item.targetSet.manifest.credentialGenerationId,
            targetCredentialSetRef: item.targetSet.credentialSetRef,
            stagedRefs: Object.freeze(
              item.engineEnvelopes.map(envelope =>
                parseCredentialArtifactRef(envelope.aad.credentialRef)
              )
            ),
            retiredRefs: Object.freeze(
              Object.values(item.sourceSet.manifest.engines)
                .filter(metadata => metadata !== undefined)
                .map(metadata => parseCredentialArtifactRef(metadata.credentialRef))
            )
          }))
        ),
        phase: 'staging',
        revision: 0,
        createdAt,
        updatedAt: createdAt
      })
      await this.prepareNearAttachedKeys(journal, input)
      const stageStatus = await this.credentialRepository.stageTransaction(
        journal,
        prepared.flatMap(item => item.engineEnvelopes),
        prepared.map(item => item.targetSet)
      )
      if (stageStatus !== 'staged' && stageStatus !== 'already-staged') {
        throw new Error(`Credential password-change staging failed: ${stageStatus}`)
      }
    }

    const targetActive = activeSnapshot.manifest.generationId === journal.targetMetadataGenerationId
    if (
      'journal' in input &&
      !targetActive &&
      (journal.phase === 'committed-pending-cleanup' ||
        (await passwordChangeTransactionId(activeSnapshot.manifest)) !== journal.transactionId)
    ) {
      throw new Error('Storage V2 active generation changed during password change')
    }
    const storedTarget = targetActive
      ? activeSnapshot
      : await this.storageRepository.getSnapshot(journal.targetMetadataGenerationId)
    const targetSnapshot =
      storedTarget ??
      buildPasswordChangeSnapshot(
        activeSnapshot,
        journal.targetMetadataGenerationId,
        parseStorageV2SourceFingerprint(await sha256(`password-change:${journal.transactionId}`)),
        new Map(
          journal.transitions.map(transition => {
            if (transition.kind !== 'replace') throw new Error('Invalid password-change transition')
            return [transition.keyDomainId, transition.targetCredentialSetRef]
          })
        ),
        journal.createdAt
      )
    const password = 'journal' in input ? input.password : input.newPassword
    await this.recovery.verifyStagedCredentials(journal, targetSnapshot, {
      password,
      chains: input.chains
    })
    const replacedSlots = await this.verifyNearAttachedKeys(journal, password)
    if (!storedTarget) await this.storageRepository.stage(targetSnapshot)

    if (journal.phase === 'staging') {
      const verified = nextJournal(journal, 'verified', this.now())
      assertAdvanced(
        await this.credentialRepository.advanceJournal(verified, journal.revision),
        'Credential password-change verification'
      )
      journal = verified
    }
    if (journal.phase === 'verified') {
      const committing = nextJournal(journal, 'committing', this.now())
      assertAdvanced(
        await this.credentialRepository.advanceJournal(committing, journal.revision),
        'Credential password-change commit preparation'
      )
      journal = committing
    }

    if (journal.phase === 'committing') {
      const pointer = await this.storageRepository.getActivePointer()
      if (!pointer) throw new Error('Storage V2 active pointer disappeared')
      if (pointer.generationId !== journal.targetMetadataGenerationId) {
        if (pointer.generationId !== activeSnapshot.manifest.generationId) {
          throw new Error('Storage V2 active generation changed during password change')
        }
        const commitStatus = await commitCredentialBoundStorageV2Pointer(
          this.storageRepository,
          this.credentialRepository,
          {
            schemaVersion: STORAGE_V2_SCHEMA_VERSION,
            generationId: targetSnapshot.manifest.generationId,
            sourceFingerprint: targetSnapshot.manifest.sourceFingerprint,
            committedAt: Math.max(targetSnapshot.manifest.verifiedAt ?? 0, this.now())
          },
          pointer.generationId,
          journal.transactionId
        )
        if (commitStatus !== 'committed') {
          throw new Error(`Credential-bound password-change commit failed: ${commitStatus}`)
        }
      }
      const committed = nextJournal(journal, 'committed-pending-cleanup', this.now())
      assertAdvanced(
        await this.credentialRepository.advanceJournal(committed, journal.revision),
        'Credential password-change commit finalization'
      )
      journal = committed
    }

    if (journal.phase === 'committed-pending-cleanup') {
      for (const slotId of replacedSlots) await this.nearAttachedKeys?.store.delete(slotId)
      for (const transition of journal.transitions) {
        if (transition.kind !== 'replace') throw new Error('Invalid password-change transition')
        const sourceSet = await this.credentialRepository.getCredentialSetByGeneration(
          transition.sourceCredentialGenerationId
        )
        if (!sourceSet) throw new Error('Password-change source CredentialSet is missing')
        const previousRetirement = await this.credentialRepository.getRetirement(
          sourceSet.credentialSetRef
        )
        const retirementStatus = await this.credentialRepository.retire({
          schemaVersion: CREDENTIAL_REPOSITORY_SCHEMA_VERSION,
          credentialSetRef: sourceSet.credentialSetRef,
          credentialGenerationId: sourceSet.manifest.credentialGenerationId,
          keyDomainId: sourceSet.manifest.keyDomainId,
          reason: 'superseded',
          replacementCredentialSetRef: transition.targetCredentialSetRef,
          transactionId: journal.transactionId,
          retiredAt: previousRetirement?.retiredAt ?? journal.updatedAt
        })
        if (retirementStatus !== 'created' && retirementStatus !== 'already-exists') {
          throw new Error(`Credential retirement failed: ${retirementStatus}`)
        }
        const purgeStatus = await this.credentialRepository.purgeRetiredEnvelopes(
          sourceSet.credentialSetRef,
          journal.transactionId
        )
        if (purgeStatus !== 'purged' && purgeStatus !== 'already-purged') {
          throw new Error(`Retired credential cleanup failed: ${purgeStatus}`)
        }
      }
      const complete = nextJournal(journal, 'complete', this.now())
      assertAdvanced(
        await this.credentialRepository.advanceJournal(complete, journal.revision),
        'Credential password-change completion'
      )
      journal = complete
    }
    if (journal.phase !== 'complete') {
      throw new Error(`Credential password change stopped in phase: ${journal.phase}`)
    }
    return Object.freeze({
      status: 'journal' in input ? 'recovered' : 'committed',
      generationId: journal.targetMetadataGenerationId,
      transactionId: journal.transactionId,
      changedKeyDomainIds: Object.freeze(journal.transitions.map(item => item.keyDomainId))
    })
  }

  private async prepareNearAttachedKeys(
    journal: CredentialTransactionJournal,
    input: CredentialPasswordChangeInput
  ): Promise<void> {
    if (!this.nearAttachedKeys) return
    const { store, rewrapVault } = this.nearAttachedKeys
    const changes = journal.transitions.filter(transition => transition.kind === 'replace')
    const sources = new Map(
      changes.map(item => [item.keyDomainId, item.sourceCredentialGenerationId])
    )
    await rewrapNearAttachedKeySlots({
      store: {
        get: id => store.get(id),
        put: record => store.put(record),
        delete: id => store.delete(id),
        deleteByScope: scope => store.deleteByScope(scope),
        listAll: () => store.listAll(),
        async listByKeyDomain(keyDomainId) {
          const slots = await store.listByKeyDomain(keyDomainId)
          return slots.filter(slot => slot.credentialGenerationId === sources.get(slot.keyDomainId))
        }
      },
      rewrapVault,
      currentPassword: input.currentPassword,
      newPassword: input.newPassword,
      changes,
      committed: false
    })
  }

  private async verifyNearAttachedKeys(journal: CredentialTransactionJournal, password: string) {
    const replaced: string[] = []
    if (!this.nearAttachedKeys) return replaced
    const { store } = this.nearAttachedKeys
    for (const change of journal.transitions) {
      if (change.kind !== 'replace') throw new Error('Invalid password-change transition')
      const slots = await store.listByKeyDomain(change.keyDomainId)
      for (const source of slots) {
        if (source.credentialGenerationId !== change.sourceCredentialGenerationId) continue
        const target = await store.get(
          nearAttachedKeySlotId({
            ...source,
            credentialGenerationId: change.targetCredentialGenerationId
          })
        )
        if (
          !target ||
          target.publicKey !== source.publicKey ||
          target.scheme !== source.scheme ||
          target.origin !== source.origin ||
          (target.recoveryPhrase === null) !== (source.recoveryPhrase === null)
        ) {
          throw new Error('Password-change NEAR attached key mismatch')
        }
        await openNearAttachedKeySlot(target, password)
        await openNearAttachedRecoveryPhrase(target, password)
        replaced.push(source.slotId)
      }
    }
    return replaced
  }
}

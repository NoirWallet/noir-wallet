import type { CredentialSetManifest } from '@/core/keyring/domain'
import type { CredentialRepository } from '@/core/keyring/ports/credential-repository'
import type { CredentialTransactionJournal } from '@/core/keyring/ports/credential-repository-types'
import type { StorageV2Snapshot } from '@/core/storage/storage-v2-types'
import {
  unwrapHardwareCredentialEnvelope,
  unwrapPrivateKeyCredentialEnvelope,
  unwrapSoftwareCredentialEnvelopePair
} from '@/infrastructure/keyring/credential-envelope-authentication'
import { rewrapPrivateKeyVault } from '@/infrastructure/keyring/private-key-vault-rewrap'
import { decodeV1EncryptedCredentialEnvelope } from './v1-credential-envelope'
import {
  hardwareCredentialEnvelopeEquals,
  hardwareCredentialMatchesMetadata,
  readHardwareCredentialEnvelope
} from './hardware-credential-password-change'
import {
  assertAccountAnchors,
  decodeVault,
  passwordChangeAccounts,
  type CompatibilityPasswordChangePort,
  type CredentialPasswordChangeRecoveryInput
} from './credential-password-change-support'

export class CredentialPasswordChangeRecovery {
  constructor(
    private readonly credentialRepository: CredentialRepository,
    private readonly compatibilityWorker: CompatibilityPasswordChangePort
  ) {}

  async readHardwareEnvelope(
    manifest: Extract<CredentialSetManifest, { source: 'hardware' }>,
    password: string
  ) {
    const envelopes = await Promise.all(
      Object.values(manifest.engines)
        .filter(metadata => metadata !== undefined)
        .map(async metadata => {
          const record = await this.credentialRepository.getEnvelope(metadata.credentialRef)
          if (!record) throw new Error('Password-change hardware credential is missing')
          const payload = await unwrapHardwareCredentialEnvelope(record, password)
          try {
            return decodeV1EncryptedCredentialEnvelope(payload)
          } finally {
            payload.fill(0)
          }
        })
    )
    if (
      !envelopes.length ||
      envelopes.some(envelope => !hardwareCredentialEnvelopeEquals(envelope, envelopes[0]))
    ) {
      throw new Error('Hardware engine credentials do not match')
    }
    return envelopes[0]
  }

  async verifySoftwareCredentials(
    manifest: Extract<CredentialSetManifest, { source: 'software' }>,
    snapshot: StorageV2Snapshot,
    { password, chains }: CredentialPasswordChangeRecoveryInput,
    readPair = unwrapSoftwareCredentialEnvelopePair
  ) {
    const accounts = passwordChangeAccounts(snapshot, manifest.keyDomainId, chains)
    const zcash = await this.credentialRepository.getEnvelope(manifest.engines.zcash.credentialRef)
    const multichain = await this.credentialRepository.getEnvelope(
      manifest.engines.multichain.credentialRef
    )
    if (!zcash || !multichain) throw new Error('Password-change engine credential is missing')
    const payloads = await readPair({ zcash, multichain }, password)
    try {
      const request = {
        ...chains,
        operation: 'change-password' as const,
        envelope: decodeV1EncryptedCredentialEnvelope(payloads.zcash),
        password,
        accounts: accounts.map(account => account.request)
      }
      const result = await this.compatibilityWorker.migrate({
        ...request,
        targetPassword: password,
        targetVault: decodeVault(payloads.multichain)
      })
      if (
        result.operation !== 'change-password' ||
        result.mnemonicWordCount !== manifest.mnemonicWordCount
      ) {
        throw new Error('Password-change software credential metadata mismatch')
      }
      assertAccountAnchors(accounts, result)
      return { request, accounts }
    } finally {
      payloads.zcash.fill(0)
      payloads.multichain.fill(0)
    }
  }

  async verifyStagedCredentials(
    journal: CredentialTransactionJournal,
    snapshot: StorageV2Snapshot,
    input: CredentialPasswordChangeRecoveryInput
  ): Promise<void> {
    if (snapshot.keyDomains.length !== journal.transitions.length) {
      throw new Error('Password-change Wallet inventory mismatch')
    }
    for (const domain of snapshot.keyDomains) {
      const transition = journal.transitions.find(item => item.keyDomainId === domain.id)
      if (
        transition?.kind !== 'replace' ||
        transition.targetCredentialSetRef !== domain.credentialRef
      ) {
        throw new Error('Password-change Wallet transition is missing')
      }
      const target = await this.credentialRepository.getCredentialSet(domain.credentialRef)
      if (
        !target ||
        target.transactionId !== journal.transactionId ||
        target.manifest.keyDomainId !== domain.id ||
        target.manifest.source !== domain.source.kind ||
        target.manifest.credentialGenerationId !== transition.targetCredentialGenerationId
      ) {
        throw new Error('Password-change target CredentialSet mismatch')
      }
      const { manifest } = target
      const { password } = input
      if (manifest.source === 'hardware') {
        const envelope = await this.readHardwareEnvelope(manifest, password)
        const credential = await readHardwareCredentialEnvelope(envelope, password)
        if (!hardwareCredentialMatchesMetadata(credential, manifest.hardware)) {
          throw new Error('Hardware credential metadata mismatch')
        }
      } else if (manifest.source === 'private-key') {
        const envelope = await this.credentialRepository.getEnvelope(
          manifest.engines.multichain.credentialRef
        )
        if (!envelope) throw new Error('Password-change target private-key credential is missing')
        const payload = await unwrapPrivateKeyCredentialEnvelope(envelope, password)
        try {
          await rewrapPrivateKeyVault({
            vault: decodeVault(payload),
            currentPassword: password,
            newPassword: password,
            scope: manifest.privateKey
          })
        } finally {
          payload.fill(0)
        }
      } else {
        await this.verifySoftwareCredentials(manifest, snapshot, input)
      }
    }
  }
}

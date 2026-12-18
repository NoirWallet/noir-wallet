import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { expect } from '@playwright/test'
import * as utils from 'near-api-js/lib/utils/index.js'

import { getZcashChainId } from '../../../../src/core/chains/registry/index.ts'
import { CREDENTIAL_SET_SCHEMA_VERSION } from '../../../../src/core/keyring/domain/index.ts'
import { CredentialPasswordChangeCoordinator } from '../../../../src/infrastructure/keyring/migration/credential-password-change-coordinator.ts'
import {
  deleteNearAttachedKeySlots,
  MemoryNearAttachedKeySlotStore,
  NearAttachedKeySlotError,
  openNearAttachedKeySlot,
  parseNearAttachedKeySlotRecord,
  readNearAttachedKeyPublicIndex,
  rewrapNearAttachedKeySlots,
  saveNearAttachedKeySlot
} from '../../../../src/infrastructure/keyring/near-attached-keys/index.ts'
import { bindMultichainVaultPassword } from '../../../../src/infrastructure/keyring/multichain/password-binding.ts'
import {
  parseRawEncryptedVault,
  parseRawExportedPrivateKey,
  parseRawSessionInfo
} from '../../../../src/infrastructure/keyring/multichain/raw-wallet-engine.ts'
import { MultichainWorkerRuntime } from '../../../../src/infrastructure/keyring/multichain/worker-runtime.ts'
import { InMemoryCredentialRepository } from '../../../../src/infrastructure/persistence/repositories/in-memory-credential-repository.ts'
import { parseStorageV2Snapshot } from '../../../../src/infrastructure/persistence/schema/index.ts'
import init, {
  WalletEngine
} from '../../../../src/infrastructure/generated/wasm/multichain/wallet_wasm.js'

const CHAIN_ID = 'near:testnet'
const KEY_DOMAIN_ID = 'wallet:attached'
const ACCOUNT_ID = 'account:attached'
const OTHER_ACCOUNT_ID = 'account:other'
const SOURCE_GENERATION_ID = 'generation:source'
const TARGET_GENERATION_ID = 'generation:target'
const PASSWORD = 'attached-key-password'
const NEXT_PASSWORD = 'attached-key-next-password'
const BINDING = Object.freeze({
  kind: 'credential',
  keyDomainId: KEY_DOMAIN_ID,
  globalUnlockEpoch: 'global-unlock:attached'
})

let commandSequence = 0

function command(operation, payload, generationId = SOURCE_GENERATION_ID) {
  commandSequence += 1
  return {
    protocolVersion: 2,
    commandId: `keyring-command:near-attached:${commandSequence}`,
    engine: 'multichain',
    operation,
    binding: { ...BINDING, credentialGenerationId: generationId },
    deadlineAt: Date.now() + 120_000,
    payload
  }
}

function requireValue(result, label) {
  if (!result.ok) throw new Error(`${label} failed: ${result.error?.code ?? 'unknown'}`)
  return result.value
}

function blockHash() {
  return utils.serialize.base_encode(new Uint8Array(32).fill(7))
}

function transaction(accountIndex = 0) {
  return {
    chainId: CHAIN_ID,
    accountIndex,
    signerId: 'alice.near',
    receiverId: 'alice.near',
    nonce: '1',
    blockHash: blockHash(),
    actions: [{ type: 'transfer', depositYocto: '1' }]
  }
}

function attachedPayload(record, password, accountIndex = 0) {
  const body = transaction(accountIndex)
  return {
    kind: 'near-transaction',
    chainId: CHAIN_ID,
    accountIndex,
    transaction: body,
    ...(record.scheme === 'ml-dsa-65'
      ? { scheme: 'ml-dsa-65', signingPublicKey: record.publicKey }
      : {}),
    attachedKey: {
      password,
      authenticatedVault: record.authenticatedVault,
      keyDomainId: record.keyDomainId,
      accountId: record.accountId,
      attachmentId: record.attachmentId
    }
  }
}

async function signSlot(runtime, record, password) {
  const prepared = requireValue(
    await runtime.execute(
      command('signing.prepare', attachedPayload(record, password), record.credentialGenerationId)
    ),
    'prepare'
  )
  const signed = requireValue(
    await runtime.execute(
      command(
        'signing.confirm',
        { signingCommandId: prepared.commandId },
        record.credentialGenerationId
      )
    ),
    'confirm'
  )
  const state = requireValue(
    await runtime.execute(command('credential.get-state', {}, record.credentialGenerationId)),
    'state'
  )
  return { prepared, signed, state }
}

async function rewrapVault(engine, vault, currentPassword, newPassword) {
  const currentVaultPassword = await bindMultichainVaultPassword(currentPassword)
  const nextVaultPassword = await bindMultichainVaultPassword(newPassword)
  const session = parseRawSessionInfo(engine.unlock(vault, currentVaultPassword))
  try {
    const exported = parseRawExportedPrivateKey(
      engine.exportPrivateKey(session.sessionId, vault, currentVaultPassword, {
        chainId: CHAIN_ID,
        accountIndex: 0,
        ...(vaultNearKeyType(session) === 'ml-dsa-65' ? { nearKeyType: 'ml-dsa-65' } : {})
      })
    )
    return parseRawEncryptedVault(
      engine.importPrivateKey(
        { privateKey: exported.privateKey, chainFamily: 'near' },
        nextVaultPassword
      )
    )
  } finally {
    engine.lock(session.sessionId)
  }
}

function vaultNearKeyType(session) {
  return session.nearKeyType
}

function engineRef(keyDomainId, generationId, engine) {
  return `credential:${keyDomainId}:${generationId}:${engine}`
}

function anchorRef(keyDomainId, engine) {
  return `chain-account:${encodeURIComponent(`${keyDomainId}:${engine}`)}`
}

function replaceTransition(
  keyDomainId,
  sourceGenerationId,
  targetGenerationId,
  targetCredentialSetRef
) {
  return {
    kind: 'replace',
    keyDomainId,
    sourceCredentialGenerationId: sourceGenerationId,
    targetCredentialGenerationId: targetGenerationId,
    targetCredentialSetRef,
    stagedRefs: [
      engineRef(keyDomainId, targetGenerationId, 'zcash'),
      engineRef(keyDomainId, targetGenerationId, 'multichain')
    ],
    retiredRefs: [
      engineRef(keyDomainId, sourceGenerationId, 'zcash'),
      engineRef(keyDomainId, sourceGenerationId, 'multichain')
    ]
  }
}

function journal({ transactionId, operation, transitions, phase = 'staging' }) {
  return {
    schemaVersion: 1,
    transactionId,
    operation,
    targetMetadataGenerationId: `metadata:${transactionId}`,
    transitions,
    phase,
    revision: 0,
    createdAt: 1_000,
    updatedAt: 1_000
  }
}

function envelope(transactionId, keyDomainId, generationId, engineName) {
  return {
    schemaVersion: 1,
    transactionId,
    aad: {
      schemaVersion: 1,
      engine: engineName,
      keyDomainId,
      credentialGenerationId: generationId,
      credentialRef: engineRef(keyDomainId, generationId, engineName),
      formatVersion: 1
    },
    encryptedPayload: new Uint8Array([1, 2, 3]),
    createdAt: 1_001
  }
}

function credentialSet(transactionId, keyDomainId, generationId, credentialSetRef) {
  return {
    schemaVersion: 1,
    transactionId,
    credentialSetRef,
    manifest: {
      schemaVersion: CREDENTIAL_SET_SCHEMA_VERSION,
      credentialGenerationId: generationId,
      keyDomainId,
      source: 'software',
      mnemonicWordCount: 24,
      zcashSeedPolicy: 'direct-bip39-v1',
      engines: {
        zcash: {
          credentialRef: engineRef(keyDomainId, generationId, 'zcash'),
          formatVersion: 1,
          verificationAnchorRef: anchorRef(keyDomainId, 'zcash')
        },
        multichain: {
          credentialRef: engineRef(keyDomainId, generationId, 'multichain'),
          formatVersion: 1,
          verificationAnchorRef: anchorRef(keyDomainId, 'multichain')
        }
      },
      createdAt: 1_001,
      verifiedAt: 1_002
    }
  }
}

async function stageSoftwareCredentialSet(repository, input) {
  const firstJournal = journal({
    transactionId: input.transactionId,
    operation: input.operation,
    transitions: [input.transition]
  })
  await expect(repository.createJournal(firstJournal)).resolves.toBe('created')
  await expect(
    repository.putEnvelope(
      envelope(input.transactionId, input.keyDomainId, input.generationId, 'zcash')
    )
  ).resolves.toBe('created')
  await expect(
    repository.putEnvelope(
      envelope(input.transactionId, input.keyDomainId, input.generationId, 'multichain')
    )
  ).resolves.toBe('created')
  await expect(
    repository.putCredentialSet(
      credentialSet(
        input.transactionId,
        input.keyDomainId,
        input.generationId,
        input.credentialSetRef
      )
    )
  ).resolves.toBe('created')
  return firstJournal
}

async function advanceJournal(repository, current, phase) {
  const next = {
    ...current,
    phase,
    revision: current.revision + 1,
    updatedAt: current.updatedAt + 1
  }
  await expect(repository.advanceJournal(next, current.revision)).resolves.toBe('advanced')
  return next
}

async function provisionCommittedCredentialSet(repository, input) {
  let current = await stageSoftwareCredentialSet(repository, {
    ...input,
    operation: 'create',
    transition: {
      kind: 'provision',
      keyDomainId: input.keyDomainId,
      targetCredentialGenerationId: input.generationId,
      targetCredentialSetRef: input.credentialSetRef,
      stagedRefs: [
        engineRef(input.keyDomainId, input.generationId, 'zcash'),
        engineRef(input.keyDomainId, input.generationId, 'multichain')
      ]
    }
  })
  current = await advanceJournal(repository, current, 'verified')
  current = await advanceJournal(repository, current, 'committing')
  current = await advanceJournal(repository, current, 'committed-pending-cleanup')
  return advanceJournal(repository, current, 'complete')
}

function emptySnapshot(generationId) {
  return parseStorageV2Snapshot({
    manifest: {
      schemaVersion: 2,
      generationId,
      status: 'verified',
      sourceFingerprint: 'a'.repeat(64),
      counts: { keyDomains: 0, accounts: 0, chainAccounts: 0, addresses: 0 },
      createdAt: 2_000,
      verifiedAt: 2_001
    },
    keyDomains: [],
    accounts: [],
    chainAccounts: [],
    addresses: []
  })
}

function passwordChangeStorage() {
  let reads = 0
  let failCommitRead = true
  return {
    failAfterCommitRead(value) {
      failCommitRead = value
    },
    async getActivePointer() {
      return {
        schemaVersion: 2,
        generationId: 'metadata:active',
        sourceFingerprint: 'a'.repeat(64),
        committedAt: 2_000
      }
    },
    async getSnapshot(generationId) {
      reads += 1
      if (failCommitRead && reads % 3 === 0) return null
      return emptySnapshot(generationId)
    },
    async stage() {
      throw new Error('password change staged metadata in the resume fixture')
    },
    async commit() {
      throw new Error('password change committed the pointer in the resume fixture')
    }
  }
}

function passwordChangeInput() {
  return {
    discovery: { status: 'empty', wallets: [] },
    credentialEnvelopes: {},
    currentPassword: PASSWORD,
    newPassword: NEXT_PASSWORD,
    chains: {
      zcashNetwork: 'mainnet',
      zcashChainId: getZcashChainId('mainnet'),
      evmChainId: 'eip155:1',
      bitcoinChainId: 'bip122:000000000019d6689c085ae165831e93'
    }
  }
}

test('a bad attached-key record fails only that slot', async () => {
  const store = new MemoryNearAttachedKeySlotStore()
  store.seed({
    version: 2,
    slotId: 'bad-version',
    keyDomainId: KEY_DOMAIN_ID,
    accountId: ACCOUNT_ID
  })
  store.seed({
    version: 1,
    slotId: 'bad-wrapper',
    keyDomainId: KEY_DOMAIN_ID,
    accountId: ACCOUNT_ID,
    attachmentId: 'bad',
    credentialGenerationId: SOURCE_GENERATION_ID,
    scheme: 'ed25519',
    origin: 'generated',
    publicKey: 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25',
    authenticatedVault: new Uint8Array([1, 2, 3])
  })
  await expect(store.get('bad-version')).rejects.toBeInstanceOf(NearAttachedKeySlotError)
  await expect(store.get('bad-wrapper')).rejects.toBeInstanceOf(NearAttachedKeySlotError)
  expect(await store.listByKeyDomain(KEY_DOMAIN_ID)).toEqual([])
  expect(() => parseNearAttachedKeySlotRecord({ version: 2, slotId: 'bad-version' })).toThrow(
    NearAttachedKeySlotError
  )
  await deleteNearAttachedKeySlots(store, { walletId: KEY_DOMAIN_ID, accountId: ACCOUNT_ID })
  await deleteNearAttachedKeySlots(store, { walletId: KEY_DOMAIN_ID, accountId: ACCOUNT_ID })
  expect(await store.get('bad-version')).toBeNull()
  expect(await store.get('bad-wrapper')).toBeNull()
})

test(
  'saves, signs, rewraps, and deletes an encrypted NEAR attached key',
  { timeout: 300_000 },
  async () => {
    const wasmBytes = await readFile(
      fileURLToPath(
        new URL(
          '../../../../src/infrastructure/generated/wasm/multichain/wallet_wasm_bg.wasm',
          import.meta.url
        )
      )
    )
    await init({ module_or_path: wasmBytes })
    const engine = new WalletEngine()
    const runtime = new MultichainWorkerRuntime(engine, {
      abiVersion: 'test',
      sourceCommit: 'test',
      capabilities: []
    })
    const store = new MemoryNearAttachedKeySlotStore()
    let rewrapCalls = 0
    const countingRewrap = async (vault, currentPassword, newPassword) => {
      rewrapCalls += 1
      return rewrapVault(engine, vault, currentPassword, newPassword)
    }
    try {
      const material = await runtime.createNearAttachedKeyMaterial({
        password: PASSWORD,
        scheme: 'ed25519',
        chainId: CHAIN_ID
      })
      expect(material.words.split(' ')).toHaveLength(24)
      expect(material.publicKey.startsWith('ed25519:')).toBe(true)

      const source = await saveNearAttachedKeySlot({
        store,
        password: PASSWORD,
        keyDomainId: KEY_DOMAIN_ID,
        accountId: ACCOUNT_ID,
        attachmentId: 'generated-key',
        credentialGenerationId: SOURCE_GENERATION_ID,
        scheme: 'ed25519',
        origin: 'generated',
        publicKey: material.publicKey,
        vault: material.vault
      })
      const publicIndex = readNearAttachedKeyPublicIndex(source)
      expect(publicIndex.signer).toEqual({
        kind: 'attached-key',
        attachmentId: 'generated-key',
        origin: 'generated'
      })
      expect(Object.hasOwn(publicIndex, 'authenticatedVault')).toBe(false)
      expect(Object.hasOwn(source, 'words')).toBe(false)

      const signed = await signSlot(runtime, source, PASSWORD)
      expect(signed.state.state).toBe('locked')
      expect(signed.prepared.summary.fields.publicKey).toBe(material.publicKey)
      const signedBytes = Buffer.from(signed.signed.payload.value, 'base64')
      expect(signedBytes[signedBytes.length - 65]).toBe(0)
      expect(signedBytes.length > 65).toBe(true)

      const sibling = await saveNearAttachedKeySlot({
        store,
        password: PASSWORD,
        keyDomainId: KEY_DOMAIN_ID,
        accountId: OTHER_ACCOUNT_ID,
        attachmentId: 'imported-key',
        credentialGenerationId: SOURCE_GENERATION_ID,
        scheme: 'ed25519',
        origin: 'imported',
        publicKey: material.publicKey,
        vault: material.vault
      })
      await rewrapNearAttachedKeySlots({
        store,
        currentPassword: PASSWORD,
        newPassword: NEXT_PASSWORD,
        committed: false,
        changes: [
          {
            keyDomainId: KEY_DOMAIN_ID,
            sourceCredentialGenerationId: SOURCE_GENERATION_ID,
            targetCredentialGenerationId: TARGET_GENERATION_ID
          }
        ],
        rewrapVault: countingRewrap
      })
      expect(rewrapCalls).toBe(2)
      const missing = await saveNearAttachedKeySlot({
        store,
        password: PASSWORD,
        keyDomainId: KEY_DOMAIN_ID,
        accountId: ACCOUNT_ID,
        attachmentId: 'second-key',
        credentialGenerationId: SOURCE_GENERATION_ID,
        scheme: 'ed25519',
        origin: 'generated',
        publicKey: material.publicKey,
        vault: material.vault
      })

      const repository = new InMemoryCredentialRepository()
      await provisionCommittedCredentialSet(repository, {
        transactionId: 'transaction:provision-attached',
        keyDomainId: KEY_DOMAIN_ID,
        generationId: SOURCE_GENERATION_ID,
        credentialSetRef: 'set:source'
      })
      await stageSoftwareCredentialSet(repository, {
        transactionId: 'transaction:change-attached',
        operation: 'change-password',
        keyDomainId: KEY_DOMAIN_ID,
        generationId: TARGET_GENERATION_ID,
        credentialSetRef: 'set:target',
        transition: replaceTransition(
          KEY_DOMAIN_ID,
          SOURCE_GENERATION_ID,
          TARGET_GENERATION_ID,
          'set:target'
        )
      })
      const storage = passwordChangeStorage()
      const coordinator = new CredentialPasswordChangeCoordinator({
        credentialRepository: repository,
        storageRepository: storage,
        now: () => 10_000,
        nearAttachedKeys: {
          rewrap: input =>
            rewrapNearAttachedKeySlots({
              store,
              currentPassword: input.currentPassword,
              newPassword: input.newPassword,
              changes: input.changes,
              committed: input.committed,
              rewrapVault: countingRewrap
            })
        }
      })
      await expect(coordinator.changePassword(passwordChangeInput())).rejects.toThrow(
        /active generation changed/
      )
      expect(rewrapCalls).toBe(3)
      await expect(coordinator.changePassword(passwordChangeInput())).rejects.toThrow(
        /active generation changed/
      )
      expect(rewrapCalls).toBe(3)

      const pending = await repository.findIncompleteJournal('change-password')
      await advanceJournal(repository, pending, 'committed-pending-cleanup')
      storage.failAfterCommitRead(false)
      const recovered = await coordinator.changePassword(passwordChangeInput())
      expect(recovered.status).toBe('recovered')
      expect(await store.get(source.slotId)).toBeNull()
      expect(await store.get(sibling.slotId)).toBeNull()
      expect(await store.get(missing.slotId)).toBeNull()

      const targets = await store.listByKeyDomain(KEY_DOMAIN_ID)
      expect(targets.map(record => record.credentialGenerationId)).toEqual([
        TARGET_GENERATION_ID,
        TARGET_GENERATION_ID,
        TARGET_GENERATION_ID
      ])
      const resigned = targets.find(record => record.attachmentId === 'generated-key')
      await expect(openNearAttachedKeySlot(resigned, PASSWORD)).rejects.toThrow(
        /authentication failed/
      )
      const opened = await openNearAttachedKeySlot(resigned, NEXT_PASSWORD)
      expect(opened.kdf).toBe('argon2id')
      const nextSigned = await signSlot(runtime, resigned, NEXT_PASSWORD)
      expect(nextSigned.state.state).toBe('locked')
      expect(nextSigned.prepared.summary.fields.publicKey).toBe(material.publicKey)
      const failed = await runtime.execute(
        command(
          'signing.prepare',
          attachedPayload(resigned, PASSWORD),
          resigned.credentialGenerationId
        )
      )
      expect(failed.ok).toBe(false)
      expect(failed.error.code).toBe('INVALID_CREDENTIAL')

      await deleteNearAttachedKeySlots(store, { walletId: KEY_DOMAIN_ID, accountId: ACCOUNT_ID })
      expect((await store.listByKeyDomain(KEY_DOMAIN_ID)).map(record => record.accountId)).toEqual([
        OTHER_ACCOUNT_ID
      ])
      await deleteNearAttachedKeySlots(store, { walletId: KEY_DOMAIN_ID, accountId: ACCOUNT_ID })
      await deleteNearAttachedKeySlots(store, { walletId: KEY_DOMAIN_ID })
      await deleteNearAttachedKeySlots(store, { walletId: KEY_DOMAIN_ID })
      expect(await store.listByKeyDomain(KEY_DOMAIN_ID)).toEqual([])
    } finally {
      runtime.dispose()
    }
  }
)

test('signs a generated ML-DSA attached key at index 0', { timeout: 240_000 }, async () => {
  const wasmBytes = await readFile(
    fileURLToPath(
      new URL(
        '../../../../src/infrastructure/generated/wasm/multichain/wallet_wasm_bg.wasm',
        import.meta.url
      )
    )
  )
  await init({ module_or_path: wasmBytes })
  const runtime = new MultichainWorkerRuntime(new WalletEngine(), {
    abiVersion: 'test',
    sourceCommit: 'test',
    capabilities: []
  })
  try {
    const material = await runtime.createNearAttachedKeyMaterial({
      password: PASSWORD,
      scheme: 'ml-dsa-65',
      chainId: CHAIN_ID
    })
    expect(material.words.split(' ')).toHaveLength(24)
    expect(material.publicKey.startsWith('ml-dsa-65:')).toBe(true)
    const store = new MemoryNearAttachedKeySlotStore()
    const record = await saveNearAttachedKeySlot({
      store,
      password: PASSWORD,
      keyDomainId: KEY_DOMAIN_ID,
      accountId: ACCOUNT_ID,
      attachmentId: 'ml-dsa-key',
      credentialGenerationId: SOURCE_GENERATION_ID,
      scheme: 'ml-dsa-65',
      origin: 'generated',
      publicKey: material.publicKey,
      vault: material.vault
    })
    const signed = await signSlot(runtime, record, PASSWORD)
    expect(signed.state.state).toBe('locked')
    expect(signed.prepared.summary.fields.publicKey).toBe(material.publicKey)
    const bytes = Buffer.from(signed.signed.payload.value, 'base64')
    expect(bytes[bytes.length - 3309 - 1]).toBe(2)
    expect(bytes.length > 3309).toBe(true)
  } finally {
    runtime.dispose()
  }
})

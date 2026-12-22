import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { expect } from '@playwright/test'
import * as utils from 'near-api-js/lib/utils/index.js'

import { getZcashChainId } from '../../../../src/core/chains/registry/index.ts'
import { createLedgerMultichainHardwareCredential } from '../../../../src/core/wallet/ledger-hardware-credential.ts'
import { LedgerHardwareProvisioningCoordinator } from '../../../../src/infrastructure/keyring/ledger-hardware-provisioning-coordinator.ts'
import { CredentialPasswordChangeCoordinator } from '../../../../src/infrastructure/keyring/migration/credential-password-change-coordinator.ts'
import {
  deleteNearAttachedKeySlots,
  MemoryNearAttachedKeySlotStore,
  NearAttachedKeySlotError,
  openNearAttachedKeySlot,
  openNearAttachedRecoveryPhrase,
  parseNearAttachedKeySlotRecord,
  readNearAttachedKeyPublicIndex,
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
import init, {
  WalletEngine
} from '../../../../src/infrastructure/generated/wasm/multichain/wallet_wasm.js'

const CHAIN_ID = 'near:testnet'
const KEY_DOMAIN_ID = 'wallet:attached'
const ACCOUNT_ID = 'account:attached'
const OTHER_ACCOUNT_ID = 'account:other'
const SOURCE_GENERATION_ID = 'generation:source'
const PASSWORD = 'attached-key-password'
const NEXT_PASSWORD = 'attached-key-next-password'
const BINDING = Object.freeze({
  kind: 'credential',
  globalUnlockEpoch: 'global-unlock:attached'
})

let commandSequence = 0

function command(operation, payload, { keyDomainId, credentialGenerationId }) {
  commandSequence += 1
  return {
    protocolVersion: 2,
    commandId: `keyring-command:near-attached:${commandSequence}`,
    engine: 'multichain',
    operation,
    binding: { ...BINDING, keyDomainId, credentialGenerationId },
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
    await runtime.execute(command('signing.prepare', attachedPayload(record, password), record)),
    'prepare'
  )
  const signed = requireValue(
    await runtime.execute(
      command('signing.confirm', { signingCommandId: prepared.commandId }, record)
    ),
    'confirm'
  )
  const state = requireValue(
    await runtime.execute(command('credential.get-state', {}, record)),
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

async function passwordChangeWallet(publicKey) {
  const credentialRepository = new InMemoryCredentialRepository()
  const snapshots = new Map()
  let active = null
  const storageRepository = {
    async getActivePointer() {
      return active
    },
    async getSnapshot(generationId) {
      return snapshots.get(generationId) ?? null
    },
    async stage(snapshot) {
      snapshots.set(snapshot.manifest.generationId, snapshot)
    },
    async commit(pointer, expected) {
      if ((active?.generationId ?? null) !== expected) return 'active-generation-changed'
      if (this.interrupted) throw new Error('interrupted before commit')
      active = pointer
      return 'committed'
    }
  }
  const options = { storageRepository, credentialRepository }
  const wallet = await new LedgerHardwareProvisioningCoordinator(options).provision({
    displayName: 'Ledger',
    network: 'mainnet',
    password: PASSWORD,
    credential: createLedgerMultichainHardwareCredential({
      accounts: [
        {
          family: 'near',
          accountIndex: 0,
          derivationPath: "m/44'/397'/0'/0'/1'",
          publicKey,
          address: Buffer.from(utils.serialize.base_decode(publicKey.split(':')[1])).toString('hex')
        }
      ],
      deviceModel: 'nanoX',
      deviceName: 'Ledger Nano X'
    })
  })
  const snapshot = await storageRepository.getSnapshot(wallet.generationId)
  const source = await credentialRepository.getCredentialSet(snapshot.keyDomains[0].credentialRef)
  return {
    options,
    keyDomainId: wallet.keyDomainId,
    accountId: wallet.accountIds[0],
    credentialGenerationId: source.manifest.credentialGenerationId
  }
}

function passwordChangeInput() {
  return {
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
      if (rewrapCalls === 1 && newPassword !== NEXT_PASSWORD) {
        throw new Error('interrupted during rewrap')
      }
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

      const { options, keyDomainId, accountId, credentialGenerationId } =
        await passwordChangeWallet(material.publicKey)
      const source = await saveNearAttachedKeySlot({
        store,
        password: PASSWORD,
        keyDomainId,
        accountId,
        attachmentId: 'generated-key',
        credentialGenerationId,
        recoveryPhrase: material.words,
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
        keyDomainId,
        accountId: OTHER_ACCOUNT_ID,
        attachmentId: 'imported-key',
        credentialGenerationId,
        scheme: 'ed25519',
        origin: 'imported',
        publicKey: material.publicKey,
        vault: material.vault
      })
      const coordinator = new CredentialPasswordChangeCoordinator({
        ...options,
        nearAttachedKeys: { store, rewrapVault: countingRewrap }
      })
      const input = passwordChangeInput()
      const recover = () =>
        coordinator.recoverPasswordChange({ password: NEXT_PASSWORD, chains: input.chains })
      await expect(
        coordinator.changePassword({ ...input, newPassword: 'abandoned-test-password' })
      ).rejects.toThrow(/interrupted during rewrap/)
      expect(await options.credentialRepository.findIncompleteJournal('change-password')).toBeNull()
      expect(rewrapCalls).toBe(1)
      const storage = options.storageRepository
      const original = await storage.getActivePointer()
      storage.interrupted = true
      await expect(coordinator.changePassword(input)).rejects.toThrow(/interrupted before commit/)
      expect(rewrapCalls).toBe(3)
      await expect(coordinator.changePassword(input)).rejects.toThrow(/requires recovery/)
      storage.interrupted = false
      const snapshot = await storage.getSnapshot(original.generationId)
      const changed = { ...original, generationId: 'metadata:changed' }
      await storage.stage({
        ...snapshot,
        manifest: { ...snapshot.manifest, generationId: changed.generationId }
      })
      await storage.commit(changed, original.generationId)
      await expect(recover()).rejects.toThrow(/active generation changed/)
      expect(await storage.getActivePointer()).toEqual(changed)
      await storage.commit(original, changed.generationId)
      const pending = await options.credentialRepository.findIncompleteJournal('change-password')
      const targetGeneration = pending.transitions[0].targetCredentialGenerationId
      const staged = (await store.listByKeyDomain(keyDomainId)).find(
        slot => slot.credentialGenerationId === targetGeneration && slot.accountId === accountId
      )
      await store.delete(staged.slotId)
      await expect(recover()).rejects.toThrow(/NEAR attached key mismatch/)
      expect(await storage.getActivePointer()).toEqual(original)
      expect(await store.get(source.slotId)).not.toBeNull()
      expect(await store.get(sibling.slotId)).not.toBeNull()
      await store.put(staged)
      const recovered = await recover()
      expect(recovered.status).toBe('recovered')
      expect(rewrapCalls).toBe(3)
      expect(await store.get(source.slotId)).toBeNull()
      expect(await store.get(sibling.slotId)).toBeNull()

      const targets = await store.listByKeyDomain(keyDomainId)
      expect(targets.map(record => record.credentialGenerationId)).toEqual([
        targetGeneration,
        targetGeneration
      ])
      const resigned = targets.find(record => record.attachmentId === 'generated-key')
      await expect(openNearAttachedKeySlot(resigned, PASSWORD)).rejects.toThrow(
        /authentication failed/
      )
      const opened = await openNearAttachedKeySlot(resigned, NEXT_PASSWORD)
      expect(opened.kdf).toBe('argon2id')
      expect(
        (await openNearAttachedRecoveryPhrase(resigned, NEXT_PASSWORD)) === material.words
      ).toBe(true)
      const nextSigned = await signSlot(runtime, resigned, NEXT_PASSWORD)
      expect(nextSigned.state.state).toBe('locked')
      expect(nextSigned.prepared.summary.fields.publicKey).toBe(material.publicKey)
      const failed = await runtime.execute(
        command('signing.prepare', attachedPayload(resigned, PASSWORD), resigned)
      )
      expect(failed.ok).toBe(false)
      expect(failed.error.code).toBe('INVALID_CREDENTIAL')

      await deleteNearAttachedKeySlots(store, { walletId: keyDomainId, accountId })
      expect((await store.listByKeyDomain(keyDomainId)).map(record => record.accountId)).toEqual([
        OTHER_ACCOUNT_ID
      ])
      await deleteNearAttachedKeySlots(store, { walletId: keyDomainId, accountId })
      await deleteNearAttachedKeySlots(store, { walletId: keyDomainId })
      await deleteNearAttachedKeySlots(store, { walletId: keyDomainId })
      expect(await store.listByKeyDomain(keyDomainId)).toEqual([])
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

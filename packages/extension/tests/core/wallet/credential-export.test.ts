import { after, before, mock, test } from 'node:test'
import { expect } from '@playwright/test'
import { secp256k1 } from '@noble/curves/secp256k1'
import { bytesToHex } from '@noble/hashes/utils'
import { HDKey } from '@scure/bip32'
import { mnemonicToSeedSync } from '@scure/bip39'
import { privateKeyToAddress, publicKeyToAddress } from 'viem/accounts'
import { openTaskKeysFile } from '@noir-wallet/bsc-trade'
import {
  CredentialLifecycleCoordinator,
  type ExportTaskKeysInput,
  type ExportWalletPrivateKeyInput
} from '../../../src/background/wallet/credential-lifecycle'
import { KeyringError } from '../../../src/core/keyring/protocol/errors'
import { createLedgerMultichainHardwareCredential } from '../../../src/core/wallet/ledger-hardware-credential'
import { CredentialAuthenticationError } from '../../../src/infrastructure/keyring/credential-envelope-authentication'
import { LedgerHardwareProvisioningCoordinator } from '../../../src/infrastructure/keyring/ledger-hardware-provisioning-coordinator'
import { RetainedV1MigrationCoordinator } from '../../../src/infrastructure/keyring/migration/retained-v1-migration-coordinator'
import { BackgroundMultichainTransport } from '../../../src/infrastructure/keyring/multichain/background-transport'
import { decodeChromeRuntimeCommand } from '../../../src/infrastructure/keyring/multichain/chrome-runtime-codec'
import { MultichainCommandClient } from '../../../src/infrastructure/keyring/multichain/command-client'
import { MultichainWorkerRuntime } from '../../../src/infrastructure/keyring/multichain/worker-runtime'
import { PrivateKeyProvisioningCoordinator } from '../../../src/infrastructure/keyring/private-key-provisioning-coordinator'
import { discoverV1Metadata } from '../../../src/infrastructure/persistence/migrations/v1-metadata-discovery'
import { InMemoryCredentialRepository } from '../../helpers/in-memory-credential-repository.ts'
import {
  IndexedDbCredentialRepository,
  IndexedDbStorageV2Repository
} from '../../../src/infrastructure/persistence/repositories'
import { V1_MIGRATION_FIXTURES } from '../../fixtures/v1-migration-fixtures.mjs'
import { loadPinnedMultichainEngine } from '../../helpers/pinned-multichain-engine'

// The two exports that open an Account's vault with the password the user typed: credential
// records as the wallet's coordinators write them, through the Background's Worker RPC, to the
// pinned Worker. task-key-export.test.ts owns the Worker's own export rules.

// Public, permanently unfunded vectors from docs/mutil-chain/operations/test-wallet-registry.md.
const PUBLIC_ABANDON_12 =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const PUBLIC_ABANDON_12_EVM_ACCOUNT_0 = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94'
const PUBLIC_PRIVATE_KEY_1 = `0x${'00'.repeat(31)}01`
// public-ledger-signing-vectors: the secp256k1 scalar filled with 03.
const LEDGER_PUBLIC_KEY = `0x${bytesToHex(secp256k1.getPublicKey(new Uint8Array(32).fill(3), false))}`
const PASSWORD = 'credential-export-test-password'
const WRONG_PASSWORD = `${PASSWORD}-wrong`
const FILE_PASSWORD = 'credential-export-file-password'
const BITCOIN = 'bip122:000000000019d6689c085ae165831e93'
const TASK_SEQUENCE = 7

type Binding = ExportWalletPrivateKeyInput['binding']
type Account = Readonly<{ keyDomainId: string; accountId: string; binding: Binding }>
type Leg = Readonly<{ appId: string; address: string }>

// The Storage V2 port the provisioning coordinators write through.
class MemoryStorage {
  pointer: { generationId: string } | null = null
  readonly snapshots = new Map<string, any>()
  async getActivePointer() {
    return this.pointer
  }
  async getSnapshot(id: string) {
    return this.snapshots.get(id) ?? null
  }
  async stage(snapshot: any) {
    this.snapshots.set(snapshot.manifest.generationId, snapshot)
  }
  async commit(pointer: { generationId: string }, expected: string | null) {
    if ((this.pointer?.generationId ?? null) !== expected) return 'active-generation-changed'
    this.pointer = pointer
    return 'committed'
  }
  async discardUncommittedGeneration(id: string) {
    this.snapshots.delete(id)
  }
}

const coordinator = new CredentialLifecycleCoordinator()
// Every operation the Worker received, in order.
const operations: string[] = []
const restoreGlobals: (() => void)[] = []
let runtime: MultichainWorkerRuntime
let mnemonicAccount0: Account
let mnemonicAccount2: Account
let importedKey: Account
let ledger: Account
let legs: readonly Leg[]

function setGlobal(name: string, value: unknown) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name)
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  restoreGlobals.push(() =>
    previous
      ? Object.defineProperty(globalThis, name, previous)
      : Reflect.deleteProperty(globalThis, name)
  )
}

// The Account's EVM key at m/44'/60'/0'/0/index, derived apart from the wallet's engine.
function bip44EvmKey(accountIndex: number): `0x${string}` {
  const key = HDKey.fromMasterSeed(mnemonicToSeedSync(PUBLIC_ABANDON_12)).derive(
    `m/44'/60'/0'/0/${accountIndex}`
  )
  return `0x${bytesToHex(key.privateKey!)}`
}

function workerClient() {
  return new MultichainCommandClient(new BackgroundMultichainTransport())
}

function binding(keyDomainId: string, credentialGenerationId: string): Binding {
  return {
    kind: 'credential',
    keyDomainId,
    credentialGenerationId,
    globalUnlockEpoch: 'global-unlock:credential-export'
  } as Binding
}

function keyExport(
  account: Account,
  overrides: Partial<ExportWalletPrivateKeyInput> = {}
): ExportWalletPrivateKeyInput {
  return {
    keyDomainId: account.keyDomainId,
    accountId: account.accountId,
    binding: account.binding,
    chainId: 'eip155:1',
    password: PASSWORD,
    ...overrides
  }
}

function taskKeyExport(
  account: Account,
  overrides: Partial<ExportTaskKeysInput> = {}
): ExportTaskKeysInput {
  return {
    keyDomainId: account.keyDomainId,
    accountId: account.accountId,
    binding: account.binding,
    password: PASSWORD,
    network: 'mainnet',
    taskSequence: TASK_SEQUENCE,
    accounts: legs,
    filePassword: FILE_PASSWORD,
    ...overrides
  }
}

// How one export settles, and the export commands it sent the Worker.
async function settle(call: () => Promise<unknown>) {
  const start = operations.length
  const outcome = await call().then(
    value => ({ value, error: undefined }),
    (error: unknown) => ({ value: undefined, error })
  )
  return {
    ...outcome,
    exports: operations.slice(start).filter(operation => operation.startsWith('credential.export'))
  }
}

before(async () => {
  const { engine, capabilities } = await loadPinnedMultichainEngine()
  runtime = new MultichainWorkerRuntime(engine, {
    abiVersion: 'test-abi',
    sourceCommit: 'test-commit',
    capabilities
  })
  // The offscreen document's end of the Background's Worker RPC; chrome.runtime carries JSON.
  setGlobal('chrome', {
    offscreen: { hasDocument: async () => true, createDocument: async () => {} },
    runtime: {
      sendMessage(
        message: { method: string; payload: { command: unknown } },
        respond: (response: unknown) => void
      ) {
        if (message.method !== 'multichain.execute') return respond({ error: 'Unsupported' })
        const command = decodeChromeRuntimeCommand(message.payload.command) as { operation: string }
        operations.push(command.operation)
        void runtime
          .execute(command)
          .then(result => respond(JSON.parse(JSON.stringify({ result }))))
      }
    }
  })

  // The coordinator opens IndexedDB itself; Node has none, so its repositories read what the
  // wallet's provisioning coordinators write here.
  const credentials = new InMemoryCredentialRepository()
  const storage = new MemoryStorage()
  mock.method(IndexedDbStorageV2Repository.prototype, 'getActivePointer', () =>
    storage.getActivePointer()
  )
  mock.method(IndexedDbStorageV2Repository.prototype, 'getSnapshot', (id: string) =>
    storage.getSnapshot(id)
  )
  mock.method(IndexedDbCredentialRepository.prototype, 'readInventory', async read =>
    read(credentials['state'])
  )

  let clock = 1_700_000_000_000
  const now = () => ++clock
  // public-abandon-12 upgraded from a retained V1 wallet with Accounts 0 and 2. In place of the
  // compatibility Worker, the pinned engine vaults the phrase with the password; the Zcash and
  // Bitcoin identities are the fixture's placeholders.
  const vault = await workerClient().execute(
    {
      operation: 'credential.import',
      binding: binding('key-domain:credential-export', 'credential-generation:credential-export'),
      payload: { mnemonic: PUBLIC_ABANDON_12, password: PASSWORD }
    },
    value => value
  )
  const local = V1_MIGRATION_FIXTURES.find(
    (fixture: { id: string }) => fixture.id === 'software-multi-account'
  ).local
  await new RetainedV1MigrationCoordinator({
    credentialRepository: credentials,
    storageRepository: storage as any,
    compatibilityWorker: {
      migrate: async (input: any) =>
        ({
          operation: 'migrate',
          vault,
          mnemonicWordCount: 12,
          accounts: input.accounts.map(({ accountIndex, expectedZcash }: any) => ({
            accountIndex,
            zcash: {
              chainId: input.zcashChainId,
              derivationPath: `m/32'/133'/${accountIndex}'`,
              identity: expectedZcash.fullUnified
            },
            evm: {
              chainId: input.evmChainId,
              derivationPath: `m/44'/60'/0'/0/${accountIndex}`,
              identity: privateKeyToAddress(bip44EvmKey(accountIndex))
            },
            bitcoin: {
              chainId: input.bitcoinChainId,
              derivationPath: `m/84'/0'/${accountIndex}'/0/0`,
              identity: `bc1qfixture${accountIndex}`
            }
          }))
        }) as any
    },
    now
  }).migrate({
    discovery: discoverV1Metadata(local),
    credentialEnvelopes: local,
    password: PASSWORD,
    chains: {
      zcashNetwork: 'mainnet',
      zcashChainId: 'bip122:00040fe8ec8471911baa1db1266ea15d',
      evmChainId: 'eip155:1',
      bitcoinChainId: BITCOIN
    }
  })
  await new PrivateKeyProvisioningCoordinator({
    credentialRepository: credentials,
    storageRepository: storage as any,
    now
  }).provision({
    privateKey: PUBLIC_PRIVATE_KEY_1,
    chainFamily: 'eip155',
    displayName: 'Imported key',
    password: PASSWORD,
    network: 'mainnet'
  })
  await new LedgerHardwareProvisioningCoordinator({
    credentialRepository: credentials,
    storageRepository: storage as any,
    now
  }).provision({
    credential: createLedgerMultichainHardwareCredential({
      accounts: [
        {
          family: 'evm',
          accountIndex: 0,
          derivationPath: "m/44'/60'/0'/0/0",
          publicKey: LEDGER_PUBLIC_KEY,
          address: publicKeyToAddress(LEDGER_PUBLIC_KEY as `0x${string}`)
        }
      ],
      deviceModel: 'nanoX',
      deviceName: 'Ledger Nano X'
    }),
    displayName: 'Ledger',
    password: PASSWORD,
    network: 'mainnet'
  })

  // Unlocked as the wallet unlocks: each software credential's vault, read with the password.
  const bindings = new Map<string, Binding>()
  for (const credential of await coordinator.getActiveSoftwareCredentialInventory(PASSWORD)) {
    const session = binding(credential.keyDomainId, credential.credentialGenerationId)
    await workerClient().execute(
      {
        operation: 'credential.unlock',
        binding: session,
        payload: { vault: credential.multichainVault, password: PASSWORD }
      },
      value => value
    )
    bindings.set(credential.keyDomainId, session)
  }
  const snapshot = await storage.getSnapshot(storage.pointer!.generationId)
  const account = (kind: string, accountIndex = 0): Account => {
    const keyDomain = snapshot.keyDomains.find((item: any) => item.source.kind === kind)
    const { id } = snapshot.accounts.find(
      (item: any) => item.keyDomainId === keyDomain.id && item.accountIndex === accountIndex
    )
    return {
      keyDomainId: keyDomain.id,
      accountId: id,
      // A Ledger has no vault to unlock; it is asked with a binding that names it.
      binding: bindings.get(keyDomain.id) ?? binding(keyDomain.id, 'credential-generation:ledger')
    }
  }
  mnemonicAccount0 = account('software')
  mnemonicAccount2 = account('software', 2)
  importedKey = account('private-key')
  ledger = account('hardware')

  // Three legs of a task on Account 2, at the addresses the wallet records when it opens a task.
  legs = await workerClient().execute(
    {
      operation: 'account.derive-public',
      binding: mnemonicAccount2.binding,
      payload: {
        family: 'task-pea',
        addressIndex: 2,
        appIds: [2, 5, 19].map(leg => `noir:task:v1:${TASK_SEQUENCE}:${leg}`)
      }
    },
    value => (value as Leg[]).map(({ appId, address }) => ({ appId, address }))
  )
})

after(() => {
  runtime?.dispose()
  mock.restoreAll()
  restoreGlobals.reverse().forEach(restore => restore())
})

test('session inventory returns only the active software bindings and hardware count', async () => {
  const inventory = await coordinator.getActiveCredentialSessionDescriptorInventory()
  expect(inventory).toEqual({
    hardwareCredentialCount: 1,
    softwareCredentials: [mnemonicAccount0, importedKey].map(({ binding }) => ({
      keyDomainId: binding.keyDomainId,
      credentialGenerationId: binding.credentialGenerationId
    }))
  })
})

test('a private-key export returns the key of the Account it names', async () => {
  // The derivation the expected keys come from agrees with the registry.
  expect(privateKeyToAddress(bip44EvmKey(0))).toBe(PUBLIC_ABANDON_12_EVM_ACCOUNT_0)
  for (const [account, key] of [
    [mnemonicAccount0, bip44EvmKey(0)],
    [mnemonicAccount2, bip44EvmKey(2)],
    [importedKey, PUBLIC_PRIVATE_KEY_1]
  ] as const) {
    await expect(coordinator.exportPrivateKey(keyExport(account))).resolves.toEqual({
      chainId: 'eip155:1',
      format: 'hex',
      privateKey: key,
      hex: key
    })
  }
})

test('a wrong password exports nothing, and reads as a wrong password', async () => {
  for (const call of [
    () => coordinator.exportPrivateKey(keyExport(mnemonicAccount0, { password: WRONG_PASSWORD })),
    () => coordinator.exportPrivateKey(keyExport(importedKey, { password: WRONG_PASSWORD })),
    () => coordinator.exportTaskKeys(taskKeyExport(mnemonicAccount2, { password: WRONG_PASSWORD }))
  ]) {
    const { error, exports } = await settle(call)
    // The windows tell the user the password is wrong from this error.
    expect(error).toBeInstanceOf(CredentialAuthenticationError)
    expect(exports).toEqual([])
  }
})

test('neither export reaches the Worker for a Ledger, a chain outside a key, or a replaced credential', async () => {
  const replaced = binding(mnemonicAccount0.keyDomainId, 'credential-generation:replaced')
  for (const call of [
    () => coordinator.exportPrivateKey(keyExport(ledger)),
    () => coordinator.exportTaskKeys(taskKeyExport(ledger)),
    () => coordinator.exportPrivateKey(keyExport(importedKey, { chainId: BITCOIN })),
    () => coordinator.exportPrivateKey(keyExport(mnemonicAccount0, { binding: replaced })),
    () => coordinator.exportTaskKeys(taskKeyExport(mnemonicAccount2, { binding: replaced }))
  ]) {
    const { error, exports } = await settle(call)
    expect(error).toBeInstanceOf(Error)
    expect(exports).toEqual([])
  }
})

test('a task key export opens with the file password to exactly the legs asked for', async () => {
  const file = await coordinator.exportTaskKeys(taskKeyExport(mnemonicAccount2))

  const opened = openTaskKeysFile(JSON.parse(file), FILE_PASSWORD)
  expect(opened).toMatchObject({ network: 'mainnet', taskSequence: TASK_SEQUENCE, accounts: legs })
  expect(opened.privateKeys.map(key => privateKeyToAddress(`0x${bytesToHex(key)}`))).toEqual(
    legs.map(leg => leg.address)
  )
})

test('a leg recorded at an address that is not its own exports nothing', async () => {
  const misrecorded = legs.map((leg, index) =>
    index === 1 ? { ...leg, address: PUBLIC_ABANDON_12_EVM_ACCOUNT_0 } : leg
  )

  const { error } = await settle(() =>
    coordinator.exportTaskKeys(taskKeyExport(mnemonicAccount2, { accounts: misrecorded }))
  )

  expect(error).toBeInstanceOf(KeyringError)
  expect(error).toMatchObject({ code: 'SIGNER_MISMATCH' })
})

import { test } from 'node:test'
import { expect } from '@playwright/test'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils'
import { privateKeyToAddress } from 'viem/accounts'
import { openTaskKeysFile, parseTaskKeysAccounts } from '@noir-wallet/bsc-trade'
import { MultichainWorkerRuntime } from '../../../src/infrastructure/keyring/multichain/worker-runtime'
import {
  MAX_BIP32_INDEX,
  MAX_TASK_PEA_LEGS,
  taskPeaAppId,
  type RawWalletEngine
} from '../../../src/infrastructure/keyring/multichain/raw-wallet-engine'
import { loadPinnedMultichainEngine } from '../../helpers/pinned-multichain-engine'

// public-abandon-12 from docs/mutil-chain/operations/test-wallet-registry.md: public, never funded.
const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const PASSWORD = 'task-key-export-test-password'
const FILE_PASSWORD = 'task-key-file-password'
const BINDING = Object.freeze({
  kind: 'credential',
  keyDomainId: 'key-domain:task-keys',
  credentialGenerationId: 'credential-generation:task-keys',
  globalUnlockEpoch: 'global-unlock:task-keys'
})
const TASK_SEQUENCE = 3
const LEGS = [0, 1, 4, 19]
// An EVM private key imported on its own: synthetic, never funded.
const IMPORTED_EVM_KEY = `0x${'11'.repeat(32)}`
const MNEMONIC_IMPORT = ['credential.import', { mnemonic: MNEMONIC }] as const

type ExecuteResult = Awaited<ReturnType<MultichainWorkerRuntime['execute']>>

let sequence = 0

function command(operation: string, payload: Record<string, unknown>) {
  sequence += 1
  return {
    protocolVersion: 2,
    commandId: `keyring-command:task-keys:${sequence}`,
    engine: 'multichain',
    operation,
    binding: BINDING,
    deadlineAt: Date.now() + 60_000,
    payload
  }
}

function expectSuccess(result: ExecuteResult): any {
  if (!result.ok) throw new Error(`Expected success, got ${result.error.code}`)
  return result.value
}

function expectFailure(result: ExecuteResult, code: string) {
  expect(result).toMatchObject({ ok: false, error: { code } })
}

function appId(leg: number, taskSequence = TASK_SEQUENCE): string {
  return `noir:task:v1:${taskSequence}:${leg}`
}

/**
 * A Worker runtime on the pinned engine with a credential unlocked, public-abandon-12 unless
 * `credential` names another import. The engine port records each account key export and can
 * answer another leg's address for a requested leg.
 */
async function unlockedRuntime(
  engineAnswersLeg: (leg: number) => number = leg => leg,
  credential: readonly [string, Record<string, unknown>] = MNEMONIC_IMPORT
) {
  const { engine, capabilities } = await loadPinnedMultichainEngine()
  const keyExports: unknown[] = []
  const port = new Proxy(engine, {
    get(target, property) {
      if (property === 'exportPrivateKey') {
        return (...args: Parameters<RawWalletEngine['exportPrivateKey']>) => {
          keyExports.push(args[3])
          return target.exportPrivateKey(...args)
        }
      }
      if (property === 'derivePeaAccount') {
        return (sessionId: number, requestJson: string) => {
          const request = JSON.parse(requestJson)
          const [, , , taskSequence, leg] = request.appId.split(':')
          const answered = appId(engineAnswersLeg(Number(leg)), Number(taskSequence))
          const account = target.derivePeaAccount(
            sessionId,
            JSON.stringify({ ...request, appId: answered })
          )
          return { ...account, appId: request.appId }
        }
      }
      const value = Reflect.get(target, property, target)
      return typeof value === 'function' ? value.bind(target) : value
    }
  }) as unknown as RawWalletEngine
  const runtime = new MultichainWorkerRuntime(port, {
    abiVersion: 'test-abi',
    sourceCommit: 'test-commit',
    capabilities
  })
  const [operation, secret] = credential
  const vault = expectSuccess(
    await runtime.execute(command(operation, { ...secret, password: PASSWORD }))
  )
  expectSuccess(await runtime.execute(command('credential.unlock', { vault, password: PASSWORD })))
  const addresses: string[] = expectSuccess(
    await runtime.execute(
      command('account.derive-public', {
        family: 'task-pea',
        addressIndex: 0,
        appIds: LEGS.map(leg => appId(leg))
      })
    )
  ).map((account: { address: string }) => account.address)
  return { runtime, vault, addresses, keyExports }
}

function exportPayload(
  vault: unknown,
  addresses: readonly string[],
  overrides: Record<string, unknown> = {}
) {
  return {
    vault,
    password: PASSWORD,
    addressIndex: 0,
    network: 'mainnet',
    taskSequence: TASK_SEQUENCE,
    accounts: LEGS.map((leg, index) => ({ appId: appId(leg), address: addresses[index] })),
    filePassword: FILE_PASSWORD,
    ...overrides
  }
}

function keyAddresses(privateKeys: readonly Uint8Array[]): string[] {
  return privateKeys.map(key => privateKeyToAddress(`0x${bytesToHex(key)}`))
}

function secretForms(key: Uint8Array): string[] {
  const hex = bytesToHex(key)
  return [hex, hex.toUpperCase(), Buffer.from(key).toString('base64')]
}

test("the Worker exports a task's keys encrypted under the file password, and shows none", async () => {
  const { runtime, vault, addresses, keyExports } = await unlockedRuntime()
  const consoleCalls: unknown[][] = []
  const methods = ['log', 'info', 'warn', 'error', 'debug'] as const
  const originals = methods.map(method => console[method])
  methods.forEach(method => {
    console[method] = (...args: unknown[]) => consoleCalls.push(args)
  })
  let result: ExecuteResult
  try {
    result = await runtime.execute(
      command('credential.export-task-keys', exportPayload(vault, addresses))
    )
  } finally {
    methods.forEach((method, index) => {
      console[method] = originals[index]
    })
  }

  const value = expectSuccess(result)
  expect(Object.keys(value)).toEqual(['file'])
  expect(consoleCalls).toEqual([])
  expect(keyExports).toEqual([{ chainId: 'eip155:56', addressIndex: 0 }])
  const opened = openTaskKeysFile(JSON.parse(value.file), FILE_PASSWORD)
  expect(opened).toMatchObject({
    network: 'mainnet',
    taskSequence: TASK_SEQUENCE,
    accounts: LEGS.map((leg, index) => ({ appId: appId(leg), address: addresses[index] }))
  })
  // The opened keys are the keys of the engine's own task addresses.
  expect(keyAddresses(opened.privateKeys)).toEqual(addresses)

  // Neither a task key nor the account key they come from appears in what the Worker returned.
  const accountKey = expectSuccess(
    await runtime.execute(
      command('credential.export-private-key', {
        vault,
        password: PASSWORD,
        chainId: 'eip155:56',
        addressIndex: 0
      })
    )
  ).hex as string
  const serialized = JSON.stringify(result)
  for (const key of [...opened.privateKeys, hexToBytes(accountKey.slice(2))]) {
    for (const form of secretForms(key)) expect(serialized).not.toContain(form)
  }
})

test('the keys leave the Worker readable only when no file password is given', async () => {
  const { runtime, vault, addresses } = await unlockedRuntime()

  const { file } = expectSuccess(
    await runtime.execute(
      command(
        'credential.export-task-keys',
        exportPayload(vault, addresses, { filePassword: null })
      )
    )
  )

  expect(keyAddresses(openTaskKeysFile(JSON.parse(file)).privateKeys)).toEqual(addresses)
  // Leaving the choice out, or an empty password, is refused instead of written readable.
  const { filePassword: _omitted, ...unsaid } = exportPayload(vault, addresses)
  for (const [payload, code] of [
    [unsaid, 'INVALID_COMMAND'],
    [exportPayload(vault, addresses, { filePassword: '' }), 'INVALID_CREDENTIAL']
  ] as const) {
    expectFailure(await runtime.execute(command('credential.export-task-keys', payload)), code)
  }
})

test("the exported keys are the engine's task keys for other accounts and an imported key", async () => {
  // The Worker derives each leg key itself from the account's key, so it must match the engine
  // for every account index and task number, and for a key imported without a recovery phrase.
  for (const { credential, addressIndex, taskSequence, legs } of [
    { credential: MNEMONIC_IMPORT, addressIndex: 1, taskSequence: TASK_SEQUENCE, legs: LEGS },
    { credential: MNEMONIC_IMPORT, addressIndex: 7, taskSequence: TASK_SEQUENCE, legs: LEGS },
    {
      credential: MNEMONIC_IMPORT,
      addressIndex: 3,
      taskSequence: MAX_BIP32_INDEX,
      legs: Array.from({ length: MAX_TASK_PEA_LEGS }, (_, leg) => leg)
    },
    {
      credential: [
        'credential.import-private-key',
        { privateKey: IMPORTED_EVM_KEY, chainFamily: 'eip155' }
      ] as const,
      addressIndex: 0,
      taskSequence: TASK_SEQUENCE,
      legs: LEGS
    }
  ]) {
    const { runtime, vault } = await unlockedRuntime(undefined, credential)
    const accounts = expectSuccess(
      await runtime.execute(
        command('account.derive-public', {
          family: 'task-pea',
          addressIndex,
          appIds: legs.map(leg => appId(leg, taskSequence))
        })
      )
    ).map((account: { appId: string; address: string }) => ({
      appId: account.appId,
      address: account.address
    }))

    const { file } = expectSuccess(
      await runtime.execute(
        command(
          'credential.export-task-keys',
          exportPayload(vault, [], { addressIndex, taskSequence, accounts, filePassword: null })
        )
      )
    )

    expect(keyAddresses(openTaskKeysFile(JSON.parse(file)).privateKeys)).toEqual(
      accounts.map((account: { address: string }) => account.address)
    )
  }
})

test("an address that is not the engine's task address refuses before the key is exported", async () => {
  const { runtime, vault, addresses, keyExports } = await unlockedRuntime()
  const swapped = [addresses[0], addresses[2], addresses[1], addresses[3]]

  const result = await runtime.execute(
    command('credential.export-task-keys', exportPayload(vault, swapped))
  )

  expectFailure(result, 'SIGNER_MISMATCH')
  expect(keyExports).toEqual([])
})

test("a derived key whose address is not the engine's refuses the whole export", async () => {
  // The engine answers leg 5's address for leg 1, and the request names that address.
  const { runtime, vault, addresses } = await unlockedRuntime(leg => (leg === 1 ? 5 : leg))

  const result = await runtime.execute(
    command('credential.export-task-keys', exportPayload(vault, addresses))
  )

  expectFailure(result, 'INTEGRITY_FAILURE')
  expect(JSON.stringify(result)).not.toContain('file')
})

test('legs of another task and malformed exports are refused', async () => {
  const { runtime, vault, addresses, keyExports } = await unlockedRuntime()
  const accounts = LEGS.map((leg, index) => ({ appId: appId(leg), address: addresses[index] }))

  for (const overrides of [
    { accounts: [accounts[0], { ...accounts[1], appId: appId(1, TASK_SEQUENCE + 1) }] },
    { taskSequence: TASK_SEQUENCE + 1 },
    { accounts: [accounts[1], accounts[0]] },
    { accounts: [accounts[0], accounts[0]] },
    { accounts: [] },
    { accounts: Array.from({ length: 21 }, (_, leg) => accounts[leg % 4]) },
    { network: 'devnet' }
  ]) {
    const result = await runtime.execute(
      command('credential.export-task-keys', exportPayload(vault, addresses, overrides))
    )
    expectFailure(result, 'INVALID_COMMAND')
  }
  expect(keyExports).toEqual([])
})

test('a wrong password or a locked wallet refuses the export', async () => {
  const { runtime, vault, addresses } = await unlockedRuntime()

  expectFailure(
    await runtime.execute(
      command(
        'credential.export-task-keys',
        exportPayload(vault, addresses, { password: `${PASSWORD}-wrong` })
      )
    ),
    'INVALID_CREDENTIAL'
  )

  expectSuccess(await runtime.execute(command('credential.lock', {})))
  expectFailure(
    await runtime.execute(command('credential.export-task-keys', exportPayload(vault, addresses))),
    'CREDENTIAL_LOCKED'
  )
})

test('every leg the wallet makes can be exported', () => {
  for (const taskSequence of [0, MAX_BIP32_INDEX]) {
    const accounts = Array.from({ length: MAX_TASK_PEA_LEGS }, (_, leg) => ({
      appId: taskPeaAppId(taskSequence, leg),
      address: privateKeyToAddress(`0x${(leg + 1).toString(16).padStart(64, '0')}`)
    }))
    expect(parseTaskKeysAccounts(accounts, taskSequence)).toEqual(accounts)
  }
})

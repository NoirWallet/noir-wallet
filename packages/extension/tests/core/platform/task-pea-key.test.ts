import { test } from 'node:test'
import { expect } from '@playwright/test'
import { bytesToHex, hexToBytes } from '@noble/hashes/utils'
import { privateKeyToAddress } from 'viem/accounts'
import { deriveTaskPeaPrivateKey } from '../../../src/infrastructure/keyring/multichain/task-pea-key'
import { loadPinnedMultichainEngine } from '../../helpers/pinned-multichain-engine'

// Public, permanently unfunded vectors from docs/mutil-chain/operations/test-wallet-registry.md.
const PUBLIC_ABANDON_12 =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'
const PUBLIC_HARDHAT_12 = 'test test test test test test test test test test test junk'
const PUBLIC_PRIVATE_KEY_1 = `0x${'00'.repeat(31)}01`
const PASSWORD = 'task-pea-key-test'

const TASK_SEQUENCES = [0, 1, 7, 4096, 0x7fffffff]
const LEGS = [0, 1, 9, 19]

// The pinned package's derivePeaAccount output, recorded once, so the live comparison below
// cannot drift with the engine it runs against.
const RECORDED = [
  ['public-abandon-12', 0, 'noir:task:v1:0:0', '0x60d4E919c5e28c66C42B730F19D198ECC7b071d6'],
  ['public-abandon-12', 0, 'noir:task:v1:7:19', '0x8401994858F766Cb3764a707C899f3772Af7d701'],
  ['public-abandon-12', 1, 'noir:task:v1:3:2', '0x4AfE36981e09C61c17463672275179E78b8e0250'],
  [
    'public-hardhat-12',
    0,
    'noir:task:v1:2147483647:0',
    '0x38c17DB06c3c4f5816A6c810C277846671526975'
  ],
  ['public-private-key-1', 0, 'noir:task:v1:0:1', '0x8B77D2b5E0978bfCE2a719dca674eAdB0ec50361']
] as const

function taskPeaRequest(addressIndex: number, appId: string): string {
  return JSON.stringify({ version: 1, parent: { addressIndex }, appId })
}

test('a task PEA key derived in TypeScript has the address the engine derives for its leg', async () => {
  const { engine } = await loadPinnedMultichainEngine()
  const vaults = {
    'public-abandon-12': engine.importWallet(PUBLIC_ABANDON_12, PASSWORD, ''),
    'public-hardhat-12': engine.importWallet(PUBLIC_HARDHAT_12, PASSWORD, ''),
    'public-private-key-1': engine.importPrivateKey(
      { privateKey: PUBLIC_PRIVATE_KEY_1, chainFamily: 'eip155' },
      PASSWORD
    )
  }
  const parents = [
    ['public-abandon-12', 0],
    ['public-abandon-12', 1],
    ['public-hardhat-12', 0],
    ['public-private-key-1', 0]
  ] as const
  const sessions = Object.fromEntries(
    Object.entries(vaults).map(([name, vault]) => [name, engine.unlock(vault, PASSWORD).sessionId])
  ) as Record<keyof typeof vaults, number>

  for (const [name, addressIndex, appId, address] of RECORDED) {
    expect(
      engine.derivePeaAccount(sessions[name], taskPeaRequest(addressIndex, appId)).address
    ).toBe(address)
  }

  let compared = 0
  for (const [name, addressIndex] of parents) {
    // The engine exports the account's EVM key after checking the vault and password again.
    const exported = engine.exportPrivateKey(sessions[name], vaults[name], PASSWORD, {
      chainId: 'eip155:56',
      addressIndex
    })
    const parent = hexToBytes(exported.hex.slice(2))
    for (const taskSequence of TASK_SEQUENCES) {
      for (const leg of LEGS) {
        const appId = `noir:task:v1:${taskSequence}:${leg}`
        const engineAccount = engine.derivePeaAccount(
          sessions[name],
          taskPeaRequest(addressIndex, appId)
        )
        const key = deriveTaskPeaPrivateKey(parent, appId)
        expect(privateKeyToAddress(`0x${bytesToHex(key)}`)).toBe(engineAccount.address)
        compared += 1
      }
    }
  }
  expect(compared).toBe(parents.length * TASK_SEQUENCES.length * LEGS.length)
})

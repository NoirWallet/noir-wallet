import assert from 'node:assert/strict'
import { it } from 'node:test'
import { getEvmNetworkConfigs } from '../../../src/config/networks.ts'
import { nearImplicitAccountIdFromPublicKey } from '../../../src/core/chains/near/identifiers.ts'
import {
  ledgerAccountPreviewLabel,
  listLedgerEvmPreviewChains,
  previewLedgerNearImplicitAccount,
  resolveLedgerEvmPreviewConfig
} from '../../../src/services/hardware/ledger-account-preview.ts'

const PUBLIC_KEY = 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'
const IMPLICIT = nearImplicitAccountIdFromPublicKey(PUBLIC_KEY)
const NAMED = 'alice.near'

function nearRpc(implicit) {
  const accountIds = []
  const accessKeys = []
  return {
    accountIds,
    accessKeys,
    async getAccount(accountId) {
      accountIds.push(accountId)
      if (accountId === IMPLICIT) return implicit
      if (accountId === NAMED) {
        return {
          accountId: NAMED,
          amountRaw: '99',
          lockedRaw: '0',
          storageUsage: 0,
          codeHash: '1'.repeat(64),
          blockHash: 'block',
          blockHeight: 1
        }
      }
      throw new Error('Unexpected NEAR account lookup')
    },
    async getAccessKey(accountId, publicKey) {
      accessKeys.push([accountId, publicKey])
      if (accountId !== NAMED || publicKey !== PUBLIC_KEY) {
        throw new Error('Unexpected NEAR access key lookup')
      }
      return {
        accountId: NAMED,
        publicKey,
        nonce: '1',
        permission: { kind: 'full-access' },
        blockHash: 'block',
        blockHeight: 1
      }
    }
  }
}

function namedAccountFetch() {
  return async () =>
    new Response(
      JSON.stringify({
        public_key: PUBLIC_KEY,
        account_ids: [NAMED, IMPLICIT]
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
}

async function preview(implicit) {
  const rpc = nearRpc(implicit)
  const result = await previewLedgerNearImplicitAccount({
    address: IMPLICIT,
    networkName: 'NEAR',
    network: 'mainnet',
    publicKey: PUBLIC_KEY,
    rpc,
    signal: new AbortController().signal,
    fetchImpl: namedAccountFetch()
  })
  return { result, rpc }
}

it('reads only the implicit NEAR balance and leaves a missing account at zero', async () => {
  const missing = await preview(null)
  assert.deepEqual(missing.result, {
    status: 'available',
    balanceRaw: '0',
    decimals: 24,
    symbol: 'NEAR',
    networkName: 'NEAR',
    used: false
  })
  assert.equal('accountName' in missing.result, false)
  assert.deepEqual(missing.rpc.accountIds, [IMPLICIT])
  assert.deepEqual(missing.rpc.accessKeys, [])

  const present = await preview({
    accountId: IMPLICIT,
    amountRaw: '7',
    lockedRaw: '0',
    storageUsage: 0,
    codeHash: '1'.repeat(64),
    blockHash: 'block',
    blockHeight: 1
  })
  assert.deepEqual(present.result, {
    status: 'available',
    balanceRaw: '7',
    decimals: 24,
    symbol: 'NEAR',
    networkName: 'NEAR',
    used: true
  })
  assert.equal('accountName' in present.result, false)
  assert.deepEqual(present.rpc.accountIds, [IMPLICIT])
  assert.deepEqual(present.rpc.accessKeys, [])
})

const BSC_RPC_OVERRIDE = {
  schemaVersion: 1,
  activeEvmChainId: 'eip155:56',
  customEvmNetworks: [],
  overrides: [
    {
      chainId: 'eip155:56',
      rpc: {
        protocol: 'evm-json-rpc',
        label: 'Custom BSC RPC',
        url: 'https://bsc-rpc.example'
      },
      explorer: { label: 'BSC explorer', baseUrl: 'https://bsc-explorer.example' }
    }
  ]
}

const CUSTOM_EVM_CHAIN = {
  schemaVersion: 1,
  activeEvmChainId: 'eip155:31337',
  customEvmNetworks: [
    {
      chainId: 'eip155:31337',
      numericChainId: 31337,
      displayName: 'Local EVM',
      nativeCurrency: { name: 'Local Ether', symbol: 'LETH', decimals: 18 },
      rpc: {
        protocol: 'evm-json-rpc',
        label: 'Local RPC',
        url: 'http://localhost:8545'
      }
    }
  ],
  overrides: []
}

function previewChain(network, chainId) {
  return listLedgerEvmPreviewChains(network).find(chain => chain.chainId === chainId)
}

it('lists builtin Ledger EVM preview chains in catalog order with native units', () => {
  assert.deepEqual(
    listLedgerEvmPreviewChains('mainnet').map(chain => chain.chainId),
    getEvmNetworkConfigs('mainnet').map(config => config.chainId)
  )
  assert.equal(previewChain('mainnet', 'eip155:1').symbol, 'ETH')
  assert.equal(previewChain('mainnet', 'eip155:56').symbol, 'BNB')
  assert.equal(previewChain('mainnet', 'eip155:137').symbol, 'POL')
  assert.equal(previewChain('testnet', 'eip155:97').symbol, 'tBNB')
  assert.equal(previewChain('testnet', 'eip155:80002').symbol, 'POL')
})

it('resolves a requested builtin Ledger preview chain and keeps its RPC override', () => {
  const polygon = resolveLedgerEvmPreviewConfig(
    'mainnet',
    { schemaVersion: 1, activeEvmChainId: 'eip155:1', customEvmNetworks: [], overrides: [] },
    'eip155:137'
  )
  assert.equal(polygon.chainId, 'eip155:137')
  assert.equal(polygon.nativeCurrency.symbol, 'POL')

  const bsc = resolveLedgerEvmPreviewConfig('mainnet', BSC_RPC_OVERRIDE, 'eip155:56')
  assert.equal(bsc.chainId, 'eip155:56')
  assert.equal(bsc.rpcUrl, 'https://bsc-rpc.example/')
})

it('falls back to the active builtin chain for an unknown Ledger preview chain', () => {
  const config = resolveLedgerEvmPreviewConfig(
    'mainnet',
    { schemaVersion: 1, activeEvmChainId: 'eip155:137', customEvmNetworks: [], overrides: [] },
    'eip155:999999'
  )
  assert.equal(config.chainId, 'eip155:137')
  assert.equal(config.nativeCurrency.symbol, 'POL')
})

it('falls back to the first builtin chain when the active Ledger preview chain is custom', () => {
  const mainnetMissing = resolveLedgerEvmPreviewConfig('mainnet', CUSTOM_EVM_CHAIN)
  const mainnetCustom = resolveLedgerEvmPreviewConfig('mainnet', CUSTOM_EVM_CHAIN, 'eip155:31337')
  const testnetMissing = resolveLedgerEvmPreviewConfig('testnet', CUSTOM_EVM_CHAIN)
  const testnetCustom = resolveLedgerEvmPreviewConfig('testnet', CUSTOM_EVM_CHAIN, 'eip155:31337')

  assert.equal(mainnetMissing.chainId, 'eip155:1')
  assert.equal(mainnetCustom.chainId, 'eip155:1')
  assert.equal(testnetMissing.chainId, 'eip155:11155111')
  assert.equal(testnetCustom.chainId, 'eip155:11155111')
  for (const config of [mainnetMissing, mainnetCustom, testnetMissing, testnetCustom]) {
    assert.notEqual(config.chainId, 'eip155:31337')
    assert.equal(config.source, 'builtin')
  }
})

it('labels a POL Ledger preview without using ETH', () => {
  const label = ledgerAccountPreviewLabel({
    status: 'available',
    balanceRaw: '1000000000000000000',
    decimals: 18,
    symbol: 'POL',
    networkName: 'Polygon',
    used: true
  })
  assert.equal(label.includes('POL'), true)
  assert.equal(label.includes('ETH'), false)
  assert.notEqual(label, '0 POL')
})

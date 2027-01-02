import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  evmDAppNetworkActorAuthorized,
  resolveCurrentDAppEvmNetworkState
} from '../../../src/background/dapp/wallet-dapp-evm-networks.ts'

const origin = 'https://app.aave.com'
const eth = 'eip155:1'
const polygon = 'eip155:137'
const ledgerWalletId = 'wallet:ledger-v3:evm-only'
const ledgerAccountId = 'ledger-account-1'
const hotWalletId = 'wallet-hot'
const hotAccountId = 'hot-account-1'

const catalog = [
  { chainId: eth, displayName: 'Ethereum', iconChain: 'ethereum' },
  { chainId: polygon, displayName: 'Polygon', iconChain: 'polygon' }
]

function actor(walletId, accountId, chainIds = [eth, polygon]) {
  return { walletId, accountId, chainIds }
}

function readInput(overrides = {}) {
  const selected = actor(ledgerWalletId, ledgerAccountId)
  const account = { walletId: ledgerWalletId, accountId: ledgerAccountId }
  return {
    connection: {
      origin,
      evmAuthorization: { accounts: [account], binding: account },
      evmNetworkState: { activeChainId: eth, approvedChainIds: [eth] }
    },
    sourceChainId: eth,
    actor: selected,
    executionMode: 'main',
    networkMode: 'mainnet',
    networkModeMatches: true,
    authorizationRevision: 4,
    unlockEpoch: 'epoch-1',
    runtimeKey: 'runtime-1',
    catalog,
    ...overrides
  }
}

test('an authorized EVM-only account can list site networks without a legacy wallet pointer', () => {
  const state = resolveCurrentDAppEvmNetworkState(readInput())
  assert.ok(state)
  assert.equal(state.origin, origin)
  assert.equal(state.activeChainId, eth)
  assert.deepEqual(
    state.options.map(option => option.chainId),
    [eth, polygon]
  )
  assert.equal(state.selectionContext.walletId, ledgerWalletId)
  assert.equal(state.selectionContext.accountId, ledgerAccountId)
  assert.equal(state.selectionContext.unlockEpoch, 'epoch-1')
  assert.equal(state.options[0].requiresApproval, false)
  assert.equal(state.options[1].requiresApproval, true)
})

test('site network listing stays on the authorized account when another account is active', () => {
  assert.equal(
    resolveCurrentDAppEvmNetworkState(readInput({ actor: actor(hotWalletId, hotAccountId) })),
    null
  )
  assert.equal(
    resolveCurrentDAppEvmNetworkState(
      readInput({
        actor: actor(ledgerWalletId, ledgerAccountId, [polygon])
      })
    ),
    null
  )
  assert.equal(resolveCurrentDAppEvmNetworkState(readInput({ unlockEpoch: null })), null)
  assert.equal(resolveCurrentDAppEvmNetworkState(readInput({ networkModeMatches: false })), null)
  assert.equal(resolveCurrentDAppEvmNetworkState(readInput({ actor: null })), null)
})

test('a CAIP-25 site can add an unscoped network but not use another account’s scope', () => {
  const input = readInput()
  const scope = {
    chainId: eth,
    methods: ['eth_accounts'],
    notifications: [],
    accounts: input.connection.evmAuthorization.accounts
  }
  input.connection.caip25Session = { scopes: [scope] }
  assert.equal(resolveCurrentDAppEvmNetworkState(input).options[1].requiresApproval, true)
  input.connection.caip25Session.scopes.push({
    ...scope,
    chainId: polygon,
    accounts: [{ walletId: hotWalletId, accountId: hotAccountId }]
  })
  const state = resolveCurrentDAppEvmNetworkState(input)
  assert.deepEqual(
    state?.options.map(option => option.chainId),
    [eth]
  )
})

test('network switch permission follows the storage account, not an empty legacy pointer', () => {
  const ledger = actor(ledgerWalletId, ledgerAccountId)
  assert.equal(
    evmDAppNetworkActorAuthorized(ledger, [
      { walletId: ledgerWalletId, accountId: ledgerAccountId }
    ]),
    true
  )
  assert.equal(
    evmDAppNetworkActorAuthorized(ledger, [{ walletId: hotWalletId, accountId: hotAccountId }]),
    false
  )
  assert.equal(
    evmDAppNetworkActorAuthorized(null, [{ walletId: ledgerWalletId, accountId: ledgerAccountId }]),
    false
  )
})

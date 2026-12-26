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
  return {
    origin,
    sourceChainId: eth,
    actor: selected,
    networkMode: 'mainnet',
    networkModeMatches: true,
    authorizedAccounts: [{ walletId: ledgerWalletId, accountId: ledgerAccountId }],
    authorizationRevision: 4,
    authorizationSnapshot: 'ledger-grant',
    unlockEpoch: 'epoch-1',
    runtimeKey: 'runtime-1',
    catalog,
    caip25Scopes: null,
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
  assert.equal(state.selectionContext.authorizationSnapshot, 'ledger-grant')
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
  assert.equal(
    resolveCurrentDAppEvmNetworkState(readInput({ actor: null, authorizedAccounts: null })),
    null
  )
})

test('a CAIP-25 scope limits site networks to the active account', () => {
  const state = resolveCurrentDAppEvmNetworkState(
    readInput({
      caip25Scopes: [
        {
          chainId: eth,
          methods: [],
          notifications: [],
          accounts: [{ walletId: ledgerWalletId, accountId: ledgerAccountId }]
        },
        {
          chainId: polygon,
          methods: [],
          notifications: [],
          accounts: [{ walletId: hotWalletId, accountId: hotAccountId }]
        }
      ]
    })
  )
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
    evmDAppNetworkActorAuthorized(null, [
      { walletId: ledgerWalletId, accountId: ledgerAccountId }
    ]),
    false
  )
})

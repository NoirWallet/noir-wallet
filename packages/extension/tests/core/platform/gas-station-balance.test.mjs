import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import {
  gasStationBalanceScope,
  gasStationNetworkScope,
  selectGasStationBalance,
  useGasStationBalanceStore,
  useGasStationBindingStore
} from '../../../src/store/gas-station-store.ts'
import {
  hasMergeableGasStationBalance,
  isGasStationMergeSourceWallet
} from '../../../src/core/gas-station/merge-eligibility.ts'
import {
  canWithdrawGasStationAmount,
  gasStationWithdrawalIntentAmountRaw
} from '../../../src/core/gas-station/withdrawal-amount.ts'

test('Gas Station verified refund bindings are scoped to network, wallet, account and family', () => {
  const first = gasStationBalanceScope('mainnet', 'wallet-1', 'account-1')
  const otherAccount = gasStationBalanceScope('mainnet', 'wallet-1', 'account-2')
  const otherNetwork = gasStationBalanceScope('testnet', 'wallet-1', 'account-1')
  const store = useGasStationBindingStore.getState()
  try {
    store.setVerifiedBinding(first, 'evm', '0xABCD')
    assert.equal(store.hasVerifiedBinding(first, 'evm', '0xabcd'), true)
    assert.equal(store.hasVerifiedBinding(first, 'near', '0xabcd'), false)
    assert.equal(store.hasVerifiedBinding(otherAccount, 'evm', '0xabcd'), false)
    assert.equal(store.hasVerifiedBinding(otherNetwork, 'evm', '0xabcd'), false)
    assert.equal(store.hasVerifiedBinding(first, 'solana', 'AbCd'), false)
  } finally {
    useGasStationBindingStore.getState().clearVerifiedBindings()
  }
})

test('Gas Station balance is in-memory and shared by wallets on the same network', () => {
  const first = gasStationNetworkScope('mainnet')
  const sameNetwork = gasStationNetworkScope('mainnet')
  const otherNetwork = gasStationNetworkScope('testnet')
  const balance = { balance: '1.000000', frozen: '0', available: '1.000000', debt: '0' }
  try {
    useGasStationBalanceStore.getState().setBalance(first, balance)
    assert.deepEqual(selectGasStationBalance(useGasStationBalanceStore.getState(), first), balance)
    assert.deepEqual(
      selectGasStationBalance(useGasStationBalanceStore.getState(), sameNetwork),
      balance
    )
    assert.equal(selectGasStationBalance(useGasStationBalanceStore.getState(), otherNetwork), null)
    useGasStationBalanceStore.getState().clear(otherNetwork)
    assert.deepEqual(selectGasStationBalance(useGasStationBalanceStore.getState(), first), balance)
    useGasStationBalanceStore.getState().clear(first)
    assert.equal(selectGasStationBalance(useGasStationBalanceStore.getState(), first), null)
  } finally {
    useGasStationBalanceStore.getState().clear(first)
  }
})

test('Gas Station withdrawal authorization requires exact amounts and balances', () => {
  const longestWhole = '9'.repeat(73)
  assert.equal(
    gasStationWithdrawalIntentAmountRaw(`${longestWhole}.999999`),
    `${longestWhole}999999`
  )
  for (const invalid of [1, '9'.repeat(74), '1.0000001', '1.', '-1', '0.000000']) {
    assert.equal(gasStationWithdrawalIntentAmountRaw(invalid), null)
  }

  const amountRaw = gasStationWithdrawalIntentAmountRaw('9007199254740992.000001')
  assert.equal(
    canWithdrawGasStationAmount(
      amountRaw,
      { debt: '-0.000000', available: '9007199254740992.000001' },
      'exact'
    ),
    true
  )
  assert.equal(
    canWithdrawGasStationAmount(
      amountRaw,
      { debt: '0', available: '9007199254740992.000000' },
      'exact'
    ),
    false
  )
  assert.throws(
    () =>
      canWithdrawGasStationAmount(
        amountRaw,
        { debt: '0.0000001', available: longestWhole },
        'exact'
      ),
    { message: 'Invalid withdrawal amount' }
  )
})

test('Gas Station merge is limited to signing wallets outside the main walletId', () => {
  const importedEvm = { kind: 'private-key', chainFamily: 'eip155' }
  assert.equal(
    isGasStationMergeSourceWallet({
      mainWalletId: 'wallet-main',
      walletId: 'wallet-main',
      walletSource: { kind: 'software' }
    }),
    false
  )
  assert.equal(
    isGasStationMergeSourceWallet({
      mainWalletId: 'wallet-main',
      walletId: 'wallet-2',
      walletSource: { kind: 'software' }
    }),
    true
  )
  assert.equal(
    isGasStationMergeSourceWallet({
      mainWalletId: 'wallet-main',
      walletId: 'wallet-imported',
      walletSource: importedEvm
    }),
    true
  )
  assert.equal(
    isGasStationMergeSourceWallet({
      mainWalletId: null,
      walletId: 'wallet-imported',
      walletSource: importedEvm
    }),
    false
  )
  assert.equal(
    isGasStationMergeSourceWallet({
      mainWalletId: 'wallet-main',
      walletId: 'wallet-sol',
      walletSource: { kind: 'private-key', chainFamily: 'solana' }
    }),
    true
  )
  assert.equal(
    isGasStationMergeSourceWallet({
      mainWalletId: 'wallet-sol',
      walletId: 'wallet-sol',
      walletSource: { kind: 'private-key', chainFamily: 'solana' }
    }),
    false
  )
  assert.equal(
    isGasStationMergeSourceWallet({
      mainWalletId: 'wallet-main',
      walletId: 'wallet-btc',
      walletSource: { kind: 'private-key', chainFamily: 'bip122' }
    }),
    false
  )
  assert.equal(
    isGasStationMergeSourceWallet({
      mainWalletId: 'wallet-main',
      walletId: 'wallet-hardware',
      walletSource: { kind: 'hardware' }
    }),
    false
  )
  assert.equal(hasMergeableGasStationBalance('0'), false)
  assert.equal(hasMergeableGasStationBalance('0.000000'), false)
  assert.equal(hasMergeableGasStationBalance('1.5'), true)
  assert.equal(hasMergeableGasStationBalance('-0.2'), true)
})

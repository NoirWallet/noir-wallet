import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import {
  gasStationBalanceScope,
  gasStationWalletScope,
  selectGasStationBalance,
  useGasStationBalanceStore,
  useGasStationBindingStore
} from '../../../src/store/gas-station-store.ts'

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

test('Gas Station balance is in-memory and shared by accounts in the same wallet', () => {
  const first = gasStationWalletScope('mainnet', 'wallet-1')
  const sameWallet = gasStationWalletScope('mainnet', 'wallet-1')
  const otherWallet = gasStationWalletScope('mainnet', 'wallet-2')
  const otherNetwork = gasStationWalletScope('testnet', 'wallet-1')
  const balance = { balance: '1.000000', frozen: '0', available: '1.000000', debt: '0' }
  try {
    useGasStationBalanceStore.getState().setBalance(first, balance)
    assert.deepEqual(selectGasStationBalance(useGasStationBalanceStore.getState(), first), balance)
    assert.deepEqual(
      selectGasStationBalance(useGasStationBalanceStore.getState(), sameWallet),
      balance
    )
    assert.equal(selectGasStationBalance(useGasStationBalanceStore.getState(), otherWallet), null)
    assert.equal(selectGasStationBalance(useGasStationBalanceStore.getState(), otherNetwork), null)
    useGasStationBalanceStore.getState().clear(otherWallet)
    assert.deepEqual(selectGasStationBalance(useGasStationBalanceStore.getState(), first), balance)
    useGasStationBalanceStore.getState().clear(first)
    assert.equal(selectGasStationBalance(useGasStationBalanceStore.getState(), first), null)
  } finally {
    useGasStationBalanceStore.getState().clear(first)
  }
})

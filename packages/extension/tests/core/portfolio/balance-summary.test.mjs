import test from 'node:test'
import assert from 'node:assert/strict'

import {
  mapWasmAccountBalanceToZcashBalance,
  toZcashProviderBalance
} from '../../../src/core/wallet/balance-summary.ts'
import {
  applyPendingBonsaiSpends,
  discoverBonsaiAccount,
  getBonsaiReceiverIndex,
  projectBonsaiHistory
} from '../../../src/core/zcash/bonsai.ts'
import { applyLocalZcashActivityWrite } from '../../../src/core/wallet/local-zcash-activity.ts'

test('maps non-spendable matured gap into displayed balance without pending', () => {
  const balance = mapWasmAccountBalanceToZcashBalance({
    sapling_balance: 0,
    orchard_balance: 9_092_214,
    unshielded_balance: 52_113_500,
    sapling_pending_balance: 0,
    orchard_pending_balance: 0,
    unshielded_pending_balance: 0,
    sapling_total_balance: 0,
    orchard_total_balance: 10_000_000,
    unshielded_total_balance: 52_113_500,
    spendable_balance: 9_092_214,
    pending_balance: 0,
    total_balance: 62_113_500
  })

  assert.equal(balance.shielded, '0.1')
  assert.equal(balance.transparent, '0.521135')
  assert.equal(balance.total, '0.621135')
  assert.equal(balance.spendable, '0.09092214')
  assert.equal(balance.available, '0.09052214')
  assert.deepEqual(balance.pending, {
    shielded: '0',
    transparent: '0',
    bonsai: '0',
    total: '0'
  })
})

test('counts confirmed and pending Bonsai funds once alongside Legacy and Shield', () => {
  const balance = mapWasmAccountBalanceToZcashBalance(
    {
      sapling_balance: 0,
      orchard_balance: 0,
      unshielded_balance: 0,
      sapling_pending_balance: 3_000_000,
      orchard_pending_balance: 2_000_000,
      unshielded_pending_balance: 1_000_000,
      sapling_total_balance: 3_000_000,
      orchard_total_balance: 2_000_000,
      unshielded_total_balance: 1_000_000,
      spendable_balance: 0,
      pending_balance: 6_000_000,
      total_balance: 6_000_000
    },
    {
      confirmedZats: 25_000_000n,
      pendingZats: 1n
    }
  )

  assert.equal(balance.shielded, '0.05')
  assert.equal(balance.transparent, '0.01')
  assert.equal(balance.bonsai, '0.25000001')
  assert.equal(balance.total, '0.31000001')
  assert.deepEqual(
    toZcashProviderBalance({ ...balance, bonsaiAccount: { defaultAddress: 'private' } }),
    {
      transparent: '0.01',
      shielded: '0.05',
      bonsai: '0.25000001',
      total: '0.31000001',
      spendable: '0',
      available: '0.00000000'
    }
  )
  assert.deepEqual(balance.confirmed, { shielded: '0', transparent: '0', bonsai: '0.25' })
  assert.equal(balance.spendable, '0')
  assert.equal(balance.available, '0.00000000')
  assert.deepEqual(balance.pending, {
    shielded: '0.05',
    transparent: '0.01',
    bonsai: '0.00000001',
    total: '0.06000001'
  })
})

test('provider balances default missing Bonsai funds to zero without changing cached amounts', () => {
  const cached = {
    transparent: '1',
    shielded: '2',
    total: '3',
    spendable: '1.5',
    available: '1.49960000'
  }
  assert.deepEqual(toZcashProviderBalance(cached), { ...cached, bonsai: '0' })
  assert.equal(toZcashProviderBalance(null).bonsai, '0')
})

test('includes Ironwood funds in shielded balances when provided by newer WASM', () => {
  const balance = mapWasmAccountBalanceToZcashBalance({
    sapling_balance: 1_000_000,
    orchard_balance: 2_000_000,
    ironwood_balance: 3_000_000,
    unshielded_balance: 4_000_000,
    sapling_pending_balance: 100_000,
    orchard_pending_balance: 200_000,
    ironwood_pending_balance: 300_000,
    unshielded_pending_balance: 400_000,
    sapling_total_balance: 1_100_000,
    orchard_total_balance: 2_200_000,
    ironwood_total_balance: 3_300_000,
    unshielded_total_balance: 4_400_000,
    spendable_balance: 10_000_000,
    pending_balance: 1_000_000,
    total_balance: 11_000_000
  })

  assert.equal(balance.shielded, '0.066')
  assert.equal(balance.transparent, '0.044')
  assert.equal(balance.total, '0.11')
  assert.equal(balance.spendable, '0.1')
  assert.deepEqual(balance.pending, {
    shielded: '0.006',
    transparent: '0.004',
    bonsai: '0',
    total: '0.01'
  })
})

test('Bonsai discovery deduplicates balances and reconciles cross-receiver change in Activity', async () => {
  const checkpoint = { height: 100, blockHash: 'block-100' }
  const confirmed = { txid: 'payment', outputIndex: 0, valueZats: '12', minedHeight: 98 }
  const pending = { txid: 'payment', outputIndex: 1, valueZats: '5', minedHeight: 99 }
  const change = { txid: 'spend', outputIndex: 0, valueZats: '30000', minedHeight: 100 }
  const spent = { txid: 'deposit', outputIndex: 0, valueZats: '150000', minedHeight: 90 }
  const firstPage = [
    { index: 0, address: 'default', utxos: [confirmed, pending, confirmed], history: [] },
    {
      index: 1,
      address: 'spent',
      utxos: [],
      history: [
        { txid: spent.txid, minedHeight: spent.minedHeight, received: [spent], spent: [] },
        {
          txid: change.txid,
          minedHeight: change.minedHeight,
          received: [],
          spent: [spent],
          feeZats: '20000'
        }
      ]
    }
  ]
  const secondPage = [
    {
      index: 2,
      address: 'later',
      utxos: [confirmed, change],
      history: [
        { txid: change.txid, minedHeight: change.minedHeight, received: [change], spent: [] }
      ]
    },
    { index: 3, address: 'unused', utxos: [], history: [] }
  ]

  const projection = await discoverBonsaiAccount(
    async (startIndex, previousCheckpoint) => {
      if (startIndex === 0) {
        assert.equal(previousCheckpoint, undefined)
        return { ...checkpoint, nextReceiverIndex: 2, receivers: firstPage }
      }
      assert.equal(startIndex, 2)
      assert.deepEqual(previousCheckpoint, checkpoint)
      return { ...checkpoint, receivers: secondPage }
    },
    () => true,
    3
  )

  assert.deepEqual(projection, {
    defaultAddress: 'default',
    receivers: [
      { index: 0, address: 'default', confirmedZats: '12', pendingZats: '5' },
      { index: 1, address: 'spent', confirmedZats: '0', pendingZats: '0' },
      { index: 2, address: 'later', confirmedZats: '0', pendingZats: '30000' }
    ],
    confirmedZats: '12',
    pendingZats: '30005'
  })
  assert.equal(getBonsaiReceiverIndex(projection, 'later'), 2)
  assert.equal(getBonsaiReceiverIndex(projection, 'default'), 0)
  assert.throws(() => getBonsaiReceiverIndex(projection, 'other'))

  const rows = await projectBonsaiHistory(
    [...firstPage, ...secondPage],
    checkpoint.height,
    'testnet',
    async height => height,
    []
  )
  assert.deepEqual(
    rows.map(row => [row.type, row.amount, row.fee]),
    [
      ['receive', '0.0015', ''],
      ['send', '0.001', '0.0002']
    ]
  )
  const [deposit, spend] = rows
  const local = { ...spend, id: 'reviewed-payment' }
  const merge = (current, transactions) =>
    applyLocalZcashActivityWrite(current, { kind: 'discovered-history', transactions }).transactions
  assert.deepEqual(merge([local], rows), [local, deposit])
  assert.deepEqual(merge([local, deposit], []), [local])

  const send = {
    ...deposit,
    id: 'wasm_deposit',
    type: 'send',
    fromType: 'shielded',
    to: '',
    requiredConfirmations: spend.requiredConfirmations
  }
  const refresh = current =>
    applyLocalZcashActivityWrite(current, { kind: 'history', wasm: [send], receipts: [] })
      .transactions
  assert.deepEqual(refresh(merge([], [deposit])), [send, deposit])
  assert.deepEqual(merge(refresh([]), [deposit]), [send, deposit])
  const reviewed = { ...send, id: 'reviewed-send' }
  assert.deepEqual(refresh(merge([reviewed], [deposit])), [reviewed, deposit])
  const other = { ...firstPage[1].history[0], received: [{ ...spent, outputIndex: 1 }] }
  const split = await projectBonsaiHistory(
    [firstPage[1], { address: 'other', history: [other] }],
    checkpoint.height,
    'testnet',
    async height => height,
    []
  )
  assert.deepEqual(
    merge(merge([], split), split)
      .filter(row => row.type === 'receive')
      .map(row => row.to),
    ['spent', 'other']
  )
})

test('reserves a broadcast payment and fee only until the source scan includes the spend', () => {
  const source = { index: 0, address: 'source', confirmedZats: '572000', pendingZats: '50' }
  const other = { index: 1, address: 'other', confirmedZats: '100000', pendingZats: '0' }
  const account = {
    defaultAddress: 'source',
    receivers: [source, other],
    confirmedZats: '672000',
    pendingZats: '50'
  }
  const send = {
    fromType: 'bonsai',
    from: 'source',
    amount: '0.00517',
    nu8: { feeZats: '55000' },
    txHash: 'payment',
    status: 'pending'
  }
  const partial = { ...send, amount: '0.001' }
  assert.equal(applyPendingBonsaiSpends(account, [partial, partial]).confirmedZats, '517000')
  const reserved = applyPendingBonsaiSpends(account, [send])
  assert.deepEqual(reserved.receivers, [{ ...source, confirmedZats: '0' }, other])
  assert.equal(mapWasmAccountBalanceToZcashBalance({}, reserved).total, '0.0010005')
  const mined = [{ history: [{ txid: 'payment' }] }]
  assert.deepEqual(applyPendingBonsaiSpends(account, [send], mined), account)
  assert.deepEqual(applyPendingBonsaiSpends(account, [{ ...send, status: 'failed' }]), account)
})

test('discards interrupted Bonsai pagination and starts the next refresh at receiver zero', async () => {
  const checkpoint = { height: 100, blockHash: 'old-block' }
  const firstPage = {
    ...checkpoint,
    nextReceiverIndex: 1,
    receivers: [
      {
        index: 0,
        address: 'default',
        utxos: [{ txid: 'old-payment', outputIndex: 0, valueZats: '12', minedHeight: 98 }],
        history: []
      }
    ]
  }
  const replacement = {
    height: 100,
    blockHash: 'new-block',
    receivers: [{ index: 0, address: 'default', utxos: [], history: [] }]
  }

  for (const interruption of ['cancelled', 'failed', 'reorg', 'changed checkpoint']) {
    let active = true
    const failure = new Error('Discovery interrupted')
    if (interruption === 'reorg') failure.name = 'BonsaiDiscoveryReorg'
    const scan = discoverBonsaiAccount(
      async (startIndex, previousCheckpoint) => {
        if (startIndex === 0) return firstPage
        assert.equal(startIndex, 1)
        assert.deepEqual(previousCheckpoint, checkpoint)
        if (interruption === 'cancelled') active = false
        if (interruption === 'failed' || interruption === 'reorg') throw failure
        return replacement
      },
      () => active,
      3
    )

    if (interruption === 'cancelled') {
      assert.equal(await scan, undefined)
    } else if (interruption === 'changed checkpoint') {
      await assert.rejects(scan, { name: 'BonsaiDiscoveryReorg' })
    } else {
      await assert.rejects(scan, error => error === failure)
    }

    const restarted = await discoverBonsaiAccount(
      async (startIndex, previousCheckpoint) => {
        assert.equal(startIndex, 0)
        assert.equal(previousCheckpoint, undefined)
        return replacement
      },
      () => true,
      3
    )
    assert.deepEqual(restarted, {
      defaultAddress: 'default',
      receivers: [],
      confirmedZats: '0',
      pendingZats: '0'
    })
  }
})

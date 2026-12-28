import assert from 'node:assert/strict'
import test from 'node:test'
import { mapZcashV1TransactionToActivityItem } from '../../../src/infrastructure/activity/zcash-v1-activity-source.ts'
import { buildActivityTransactionView } from '../../../src/services/activity/activity-transaction-model.ts'

const send = {
  id: 'restored-send',
  type: 'send',
  status: 'success',
  amount: '0.01',
  fee: '0.00015',
  from: '',
  to: '',
  fromType: 'shielded',
  timestamp: 1,
  network: 'mainnet',
  txHash: 'ab'.repeat(32)
}
const scope = { keyDomainId: 'wallet:history', accountId: 'account:history' }

function view(transaction) {
  return buildActivityTransactionView({
    item: mapZcashV1TransactionToActivityItem(transaction, scope),
    network: 'mainnet',
    assetMetadata: new Map(),
    chainMetadata: new Map()
  })
}

test('missing send recipients stay unknown regardless of the funding pool', () => {
  for (const fromType of ['shielded', 'transparent']) {
    assert.equal(view({ ...send, fromType }).recipient, undefined)
  }
  assert.equal(view(send).fromLabel, 'Shielded Pool')
})

test('a recovered transparent destination reaches Activity without revealing the shielded sender', () => {
  const transaction = { ...send, from: 'u1SenderAddress', to: 't1RecipientPublicAddress' }
  const detail = view(transaction)
  assert.equal(detail.recipient, transaction.to)
  assert.equal(detail.senderAddress, undefined)
})

test('incoming shielded history stays incoming without inventing a recipient address', () => {
  const detail = view({ ...send, type: 'receive' })
  assert.equal(detail.isIncoming, true)
  assert.equal(detail.recipient, undefined)
})

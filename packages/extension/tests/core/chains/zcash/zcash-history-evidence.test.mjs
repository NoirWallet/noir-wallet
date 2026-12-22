import assert from 'node:assert/strict'
import test from 'node:test'
import { WALLET_CONFIG } from '../../../../src/config/wallet.ts'
import {
  extendAccountHistoryBatch,
  parseAccountHistoryBatch
} from '../../../../src/core/worker/account-history.ts'
import { createAccountHistoryEvidenceLoader } from '../../../../src/core/worker/account-history-evidence.ts'

const range = { startHeight: 419200, endExclusive: 419202 }
const retained = {
  birthdayHeight: range.endExclusive,
  compatibility: 'compatible',
  ranges: [{ startHeight: range.endExclusive, endHeightExclusive: 419300 }]
}
const refused = { ...retained, compatibility: 'unverifiedTransparentHistory' }
const genesis = '00040fe8ec8471911baa1db1266ea15d' + '0'.repeat(32)

test('returns incompatible for transparent refusal before or after evidence, only applies proven coverage', async () => {
  const load = async () => Uint8Array.of(42)
  const apply = (before, scan) =>
    extendAccountHistoryBatch(
      { get_account_history_coverage: async () => before, extend_account_history_batch: scan },
      3,
      range,
      load
    )
  assert.equal(await apply(refused, assert.fail), 'incompatible')
  assert.equal(await apply(retained, async () => refused), 'incompatible')
  const extended = {
    ...retained,
    birthdayHeight: range.startHeight,
    ranges: [{ startHeight: range.startHeight, endHeightExclusive: 419300 }]
  }
  for (const after of [
    { ...refused, birthdayHeight: range.startHeight },
    retained,
    { ...extended, ranges: [{ startHeight: range.startHeight, endHeightExclusive: 419201 }] }
  ]) {
    await assert.rejects(
      apply(retained, async () => after),
      /did not cover/
    )
  }
  assert.equal(
    await apply(retained, async (account, start, end, loadEvidence) => {
      assert.deepEqual([account, start, end], [3, range.startHeight, range.endExclusive])
      assert.equal(loadEvidence, load)
      return extended
    }),
    'applied'
  )
})

test('attests once per batch and sends only public selectors for bounded raw data', async context => {
  const requests = []
  let data = '0aFe'
  let nodeGenesis = genesis
  context.mock.method(globalThis, 'fetch', async (_url, init) => {
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.equal(init.referrerPolicy, 'no-referrer')
    const request = JSON.parse(init.body)
    requests.push(request)
    return Response.json({ id: 1, result: request.method === 'getblockhash' ? nodeGenesis : data })
  })
  const controller = new AbortController()
  const load = createAccountHistoryEvidenceLoader('mainnet', range, controller.signal)
  const txId = 'a'.repeat(64)
  const block = { kind: 'block', height: range.startHeight, walletId: 'must never leave worker' }
  await assert.rejects(load({ ...block, height: range.endExclusive }))
  await assert.rejects(load({ kind: 'transaction', txId: 'invalid' }))
  assert.equal(requests.length, 0)
  const results = await Promise.all([load(block), load({ kind: 'transaction', txId })])
  assert.deepEqual(results, [Uint8Array.of(10, 254), Uint8Array.of(10, 254)])
  assert.deepEqual(
    requests,
    [
      ['getblockhash', [0]],
      ['getblock', [String(range.startHeight), 0]],
      ['getrawtransaction', [txId, 0]]
    ].map(([method, params]) => ({ jsonrpc: '2.0', id: 1, method, params }))
  )
  for (data of ['', 'a', 'zz', 'af'.repeat(2_000_001)]) {
    await assert.rejects(load(block), /Invalid raw Zcash evidence/)
  }
  data = 'a'.repeat(4_002_000)
  await assert.rejects(load(block), { name: 'FetchResponseTooLargeError' })
  controller.abort()
  await assert.rejects(load(block), { name: 'AbortError' })
  const callsBefore = requests.length
  nodeGenesis = '0'.repeat(64)
  await assert.rejects(
    createAccountHistoryEvidenceLoader('mainnet', range, new AbortController().signal)(block),
    /network mismatch/
  )
  assert.equal(requests.length, callsBefore + 1)
  await assert.rejects(
    createAccountHistoryEvidenceLoader('testnet', range, new AbortController().signal)(block),
    /node is unavailable/
  )
  assert.equal(requests.length, callsBefore + 1)
})

test('history batches require exact range fields, network floor, target and shared size limit', () => {
  const { startHeight } = range
  const endExclusive = startHeight + WALLET_CONFIG.SYNC.BATCH_MAX_BLOCKS
  const maximum = { startHeight, endExclusive }
  assert.deepEqual(parseAccountHistoryBatch('mainnet', maximum, startHeight), {
    range: maximum,
    targetHeight: startHeight
  })
  for (const [batch, target] of [
    [{ ...range, walletId: 'unexpected' }, startHeight],
    [range, startHeight - 1],
    [range, startHeight + 1],
    [{ startHeight, endExclusive: startHeight }, startHeight],
    [{ startHeight, endExclusive: endExclusive + 1 }, startHeight]
  ]) {
    assert.throws(() => parseAccountHistoryBatch('mainnet', batch, target), /Invalid Zcash history/)
  }
})

import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  deleteFourMemeStatus,
  readFourMemeStatus,
  writeFourMemeStatus
} from '../../../src/background/dapp/four-meme/store.ts'
import { reportFourMemeOmniTrade } from '../../../src/services/dapp/four-meme/order-status.ts'

const account = { network: 'mainnet', keyDomainId: 'wallet-1', accountId: 'account-1' }

function withChromeStorage(run) {
  const originalChrome = globalThis.chrome
  const stored = new Map()
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          if (key === null) {
            return Object.fromEntries(stored)
          }
          if (Array.isArray(key)) {
            return Object.fromEntries(key.map(item => [item, stored.get(item)]))
          }
          return { [key]: stored.get(key) }
        },
        async set(values) {
          for (const [key, value] of Object.entries(values)) stored.set(key, value)
        },
        async remove(keys) {
          for (const key of Array.isArray(keys) ? keys : [keys]) stored.delete(key)
        }
      }
    }
  }
  return Promise.resolve()
    .then(() => run(stored))
    .finally(() => {
      globalThis.chrome = originalChrome
    })
}

test('deleting a Gas Station wait clears the Shield request record', async () => {
  await withChromeStorage(async () => {
    await writeFourMemeStatus(account, 'shield', {
      status: 'awaiting-gas',
      referenceId: 'order-1',
      requestId: 'shield-1'
    })
    assert.equal(
      (
        await readFourMemeStatus(
          'mainnet',
          'wallet-1',
          'account-1',
          'shield',
          'order-1',
          'shield-1'
        )
      )?.status,
      'awaiting-gas'
    )
    assert.equal(
      (await readFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', 'order-1'))?.status,
      'awaiting-gas'
    )

    await deleteFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', 'order-1', 'shield-1')

    assert.equal(
      await readFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', 'order-1', 'shield-1'),
      null
    )
    assert.equal(
      await readFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', 'order-1'),
      null
    )
  })
})

test('deleting one Shield request leaves a later request record in place', async () => {
  await withChromeStorage(async () => {
    await writeFourMemeStatus(account, 'shield', {
      status: 'awaiting-gas',
      referenceId: 'order-1',
      requestId: 'shield-1'
    })
    await writeFourMemeStatus(account, 'shield', {
      status: 'bridging',
      referenceId: 'order-1',
      requestId: 'shield-2'
    })

    await deleteFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', 'order-1', 'shield-1')

    assert.equal(
      await readFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', 'order-1', 'shield-1'),
      null
    )
    assert.equal(
      (
        await readFourMemeStatus(
          'mainnet',
          'wallet-1',
          'account-1',
          'shield',
          'order-1',
          'shield-2'
        )
      )?.status,
      'bridging'
    )
    assert.equal(
      (await readFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', 'order-1'))
        ?.requestId,
      'shield-2'
    )
  })
})

test('late order observations preserve the latest request and terminal delivery', async () => {
  await withChromeStorage(async () => {
    const scope = ['mainnet', 'wallet-1', 'account-1', 'shield']
    const first = { referenceId: 'order-1', requestId: 'shield-1', transactionHash: 'source-1' }
    await writeFourMemeStatus(account, 'shield', { ...first, status: 'confirming' })
    await writeFourMemeStatus(account, 'shield', {
      referenceId: 'order-1',
      requestId: 'shield-2',
      status: 'bridging'
    })
    await writeFourMemeStatus(account, 'shield', { ...first, status: 'completed' }, true)
    await writeFourMemeStatus(account, 'shield', { ...first, status: 'confirming' }, true)
    assert.equal((await readFourMemeStatus(...scope, 'order-1')).requestId, 'shield-2')
    assert.equal((await readFourMemeStatus(...scope, 'order-1', 'shield-1')).status, 'completed')
  })
})

test('status records keep the Omni Trade report id', async () => {
  await withChromeStorage(async () => {
    await writeFourMemeStatus(account, 'unshield', {
      status: 'confirming',
      referenceId: 'order-1',
      requestId: 'unshield-1',
      transactionHash: 'e644e243bed4790cdcf69aa022ab8b29513f5487fa9f66f8cc9be555e4764f2f',
      reportRecordId: '1739785',
      depositAddress: 't1fc2ms67Pzw4V5eVdTQbrX1DfnZdTXJ8s6',
      amount: '0.002',
      estimatedOut: '1800000000000000'
    })
    const stored = await readFourMemeStatus(
      'mainnet',
      'wallet-1',
      'account-1',
      'unshield',
      'order-1',
      'unshield-1'
    )
    assert.equal(stored?.reportRecordId, '1739785')
    assert.equal(stored?.depositAddress, 't1fc2ms67Pzw4V5eVdTQbrX1DfnZdTXJ8s6')
    assert.equal(stored?.amount, '0.002')
    assert.equal(stored?.estimatedOut, '1800000000000000')
  })
})

test('recovery finds a lost Omni Trade response or reports the original quote', async context => {
  globalThis.__RHEA_SEND_ACCESS_TOKEN__ = ''
  globalThis.__RHEA_SWAP_ACCESS_TOKEN__ = 'test-token'
  const reports = []
  let stalled = false
  context.mock.method(globalThis, 'fetch', async (url, init) => {
    const path = new URL(url).pathname
    if (path === '/api/swap/history') {
      if (stalled || new URL(url).searchParams.get('page_number') === '1') {
        const records = Array.from({ length: 20 }, (_, index) => ({
          from_hash: `other${index}`, id: index + 1
        }))
        return Response.json({ data: { record_list: records } })
      }
      return Response.json({ data: { record_list: [{ from_hash: '0xABC', id: '123' }] } })
    }
    if (path === '/crosschain/swap/report') {
      reports.push(JSON.parse(init.body))
      return Response.json({ data: { id: '456' } })
    }
    return Response.json({ result: { result: [...new TextEncoder().encode('null')] } })
  })
  await withChromeStorage(async () => {
    const scope = ['mainnet', 'wallet-1', 'account-1', 'shield']
    for (const [hash, expected] of [['abc', '123'], ['def', '456']]) {
      await writeFourMemeStatus(account, 'shield', {
        status: 'confirming', referenceId: 'order', requestId: hash,
        transactionHash: hash, quoteId: `quote-${hash}`
      })
      const stored = await readFourMemeStatus(...scope, 'order', hash)
      const id = await reportFourMemeOmniTrade({
        direction: 'shield', receiving: `0x${'1'.repeat(40)}`, shielded: 'test-recipient',
        sourceHash: stored.transactionHash, quoteId: stored.quoteId, recovering: true
      })
      assert.equal(id, expected)
    }
    stalled = true
    await assert.rejects(reportFourMemeOmniTrade({
      direction: 'shield', receiving: `0x${'1'.repeat(40)}`, shielded: 'test-recipient',
      sourceHash: 'fed', quoteId: 'quote-fed', recovering: true
    }), /status is unavailable/)
    assert.deepEqual(reports.map(body => [body.from_hash, body.swapId]), [['def', 'quote-def']])
  })
})

test('resumes a long sender history across restarts without replaying an existing report', async context => {
  globalThis.__RHEA_SEND_ACCESS_TOKEN__ = ''
  globalThis.__RHEA_SWAP_ACCESS_TOKEN__ = 'test-token'
  let reports = 0
  context.mock.method(globalThis, 'fetch', async url => {
    const request = new URL(url)
    if (request.pathname === '/api/swap/history') {
      const page = Number(request.searchParams.get('page_number'))
      const records = page > 50
        ? [{ from_hash: '0xABC', id: '123' }]
        : Array.from({ length: 20 }, (_, index) => ({ from_hash: 'unrelated', id: page * 20 + index }))
      return Response.json({ data: { record_list: records } })
    }
    if (request.pathname === '/crosschain/swap/report') {
      reports++
      return Response.json({ data: { id: '456' } })
    }
    return Response.json({ result: { result: [...new TextEncoder().encode('null')] } })
  })
  await withChromeStorage(async () => {
    for (const [hash, expected] of [['abc', '123'], ['def', '456']]) {
      const record = { status: 'confirming', referenceId: 'order', requestId: hash, transactionHash: hash }
      await writeFourMemeStatus(account, 'shield', record)
      let id
      for (let attempt = 0; !id && attempt < 20; attempt++) {
        const stored = await readFourMemeStatus('mainnet', 'wallet-1', 'account-1', 'shield', 'order', hash)
        id = await reportFourMemeOmniTrade({
          direction: 'shield', receiving: `0x${'1'.repeat(40)}`, shielded: 'test-recipient',
          sourceHash: hash, recovering: true, historyCursor: stored.historyCursor,
          saveHistoryCursor: cursor => writeFourMemeStatus(account, 'shield', { ...record, historyCursor: cursor }, true)
        })
      }
      assert.equal(id, expected)
    }
    assert.equal(reports, 1)
  })
})

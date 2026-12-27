import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  ZCASH_NEW_WALLET_REORG_BUFFER,
  getFullZcashRecoveryBirthdayHeight,
  getSafeNewWalletBirthdayHeight,
  getSafeTransactionBirthdayHeight,
  hasExternalBirthdayReceipt,
  isValidZcashBirthdayHeight,
  parseZcashBirthdayHeightInput,
  selectCachedChainTipHeight
} from '../../../../src/core/wallet/birthday-height.ts'
import dayjs from '../../../../src/lib/dayjs.ts'
import {
  formatBirthdayDisplay,
  getBirthdayDateFromBlockTimestamp,
  getUtcDayStartTimestamp
} from '../../../../src/lib/zcash-birthday.ts'
import { syncBirthdayRegistry } from '../../../../src/services/birthday-registry/api.ts'

test.describe('Zcash birthday height', () => {
  test('selects the newest safe cached chain height', () => {
    expect(selectCachedChainTipHeight([3_400_000, 3_399_000, 3_410_000])).toBe(3_410_000)
  })

  test('ignores unusable persisted heights', () => {
    expect(
      selectCachedChainTipHeight([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, null, '3400000'])
    ).toBeNull()
  })

  test('keeps new-wallet birthdays below the chain tip reorg window', () => {
    expect(getSafeNewWalletBirthdayHeight(3_410_000)).toBe(
      3_410_000 - ZCASH_NEW_WALLET_REORG_BUFFER
    )
    expect(getSafeNewWalletBirthdayHeight(50)).toBe(1)
    expect(getSafeNewWalletBirthdayHeight('3410000')).toBe(0)
  })

  test('uses the network Sapling activation for a full recovery', () => {
    expect(getFullZcashRecoveryBirthdayHeight('mainnet')).toBe(419_200)
    expect(getFullZcashRecoveryBirthdayHeight('testnet')).toBe(280_000)
  })

  test('rejects resync heights that would be truncated or wrapped', () => {
    expect(parseZcashBirthdayHeightInput('3,000,000')).toBe(3_000_000)
    expect(parseZcashBirthdayHeightInput('1e6')).toBeNull()
    expect(parseZcashBirthdayHeightInput('1.5')).toBeNull()
    expect(parseZcashBirthdayHeightInput('1,2')).toBeNull()
    expect(parseZcashBirthdayHeightInput('4294967296')).toBeNull()
    expect(isValidZcashBirthdayHeight(3_000_000)).toBe(true)
    expect(isValidZcashBirthdayHeight(0xffffffff)).toBe(true)
    expect(isValidZcashBirthdayHeight(0)).toBe(false)
    expect(isValidZcashBirthdayHeight(1.5)).toBe(false)
    expect(isValidZcashBirthdayHeight(0x100000000)).toBe(false)
  })

  test('places a detected transaction birthday before the transaction without crossing activation', () => {
    expect(getSafeTransactionBirthdayHeight(500_000, 'mainnet')).toBe(
      500_000 - ZCASH_NEW_WALLET_REORG_BUFFER
    )
    expect(getSafeTransactionBirthdayHeight(419_250, 'mainnet')).toBe(419_200)
    expect(getSafeTransactionBirthdayHeight(undefined, 'mainnet')).toBeNull()
  })

  test('uses the UTC calendar day for the birthday and displayed height', () => {
    const timestamp = Date.UTC(2024, 1, 29, 23, 59, 59) / 1_000
    expect(getBirthdayDateFromBlockTimestamp(timestamp)?.format('YYYY-MM-DD')).toBe('2024-02-29')
    expect(getBirthdayDateFromBlockTimestamp(timestamp + 1)?.format('YYYY-MM-DD')).toBe(
      '2024-03-01'
    )
    expect(formatBirthdayDisplay(123_456, timestamp)).toBe('Feb 29, 2024 · #123,456')
  })

  test('converts the selected calendar day to UTC midnight independent of local timezone', () => {
    expect(getUtcDayStartTimestamp(dayjs('2024-02-29T23:45:00'))).toBe(
      Date.UTC(2024, 1, 29) / 1_000
    )
  })
})

const registryOrigin = 'https://birthday.test'
const registryAddress = `t1${'A'.repeat(33)}`
const localHeight = 2_800_000
const historicalRecord = {
  address: registryAddress,
  timestamp: 1_796_745_600,
  signature: `1f${'aa'.repeat(64)}`,
  ciphertext: 'encrypted-birthday'
}

function registryFixture(responses, overrides = {}) {
  const requests = []
  const sign = timestamp => ({
    address: registryAddress,
    timestamp,
    signature: `1f${timestamp.toString(16).padStart(128, '0')}`
  })
  const run = (baseUrl = registryOrigin) =>
    syncBirthdayRegistry(
      {
        network: 'mainnet',
        tip: 3_000_000,
        height: localHeight,
        signal: new AbortController().signal,
        query: async timestamp => sign(timestamp),
        open: async () => localHeight + 1,
        register: async (height, timestamp) => ({
          ...sign(timestamp),
          ciphertext: `encrypted-${height}`
        }),
        ...overrides
      },
      {
        baseUrl,
        fetch: async (url, init) => {
          const body = JSON.parse(init.body)
          requests.push({ url, init, body })
          const response = responses.shift()
          if (typeof response === 'function') return response(body, init)
          if (!response) throw new Error('Unexpected Registry request')
          return response
        }
      }
    )
  return { run, requests }
}

const registryFound = (record = historicalRecord) => Response.json({ code: 0, data: record })
const registryFailure = status =>
  Response.json({ code: status, message: 'Registry error' }, { status })
const registryRegistered = ({ address, timestamp }) =>
  Response.json({ code: 0, data: { address, timestamp } })

test.describe('Zcash Birthday Registry V1', () => {
  test('only a mined external receipt can establish the first known transaction', () => {
    const receipt = {
      status: 'mined',
      mined_height: 500_001,
      kind: 'receive',
      amount_zatoshis: 1,
      txid: Array(32).fill(1)
    }
    const eligible = (entries, local = [], spends = []) =>
      hasExternalBirthdayReceipt(500_000, 510_000, entries, local, new Set(spends))
    expect(eligible([receipt])).toBe(true)
    expect(eligible([])).toBe(false)
    expect(eligible([{ ...receipt, status: 'pending' }])).toBe(false)
    expect(eligible([receipt], [], ['01'.repeat(32)])).toBe(false)
    expect(eligible([receipt], [{ type: 'unshield', blockHeight: 500_000 }])).toBe(false)
    for (const kind of ['send', 'shield', 'unknown']) {
      expect(
        eligible([
          receipt,
          { ...receipt, kind, mined_height: 500_000, transparent_received_zatoshis: 1 }
        ])
      ).toBe(false)
    }
  })

  test('uploads only signed public fields after a valid not-found response', async () => {
    const { run, requests } = registryFixture([registryFailure(404), registryRegistered])
    expect(await run()).toBe(localHeight)
    expect(requests.map(({ url }) => url)).toEqual([
      `${registryOrigin}/v1/birthday/query`,
      `${registryOrigin}/v1/birthday/register`
    ])
    for (const { init, body } of requests) {
      const headers = new Headers(init.headers)
      expect(init.method).toBe('POST')
      expect(init.redirect).toBe('error')
      expect(init.credentials).toBe('omit')
      expect(headers.get('content-type')).toBe('application/json')
      expect(headers.has('authorization')).toBe(false)
      expect(body.address).toBe(registryAddress)
    }
    expect(Object.keys(requests[0].body).sort()).toEqual(['address', 'signature', 'timestamp'])
    expect(Object.keys(requests[1].body).sort()).toEqual([
      'address',
      'ciphertext',
      'signature',
      'timestamp'
    ])
    expect(requests[1].body.ciphertext).toBe(`encrypted-${localHeight}`)
  })

  test('restores a historical testnet record without uploading and rejects a mainnet identity', async () => {
    const address = `tm${'A'.repeat(33)}`
    const record = { ...historicalRecord, address }
    const { run, requests } = registryFixture([registryFound(record)], {
      height: undefined,
      network: 'testnet',
      query: async timestamp => ({ address, timestamp, signature: record.signature }),
      open: async received => {
        expect(received).toEqual(record)
        return 280_000
      }
    })
    expect(await run()).toBe(280_000)
    expect(requests).toHaveLength(1)
    expect(await registryFixture([registryFailure(404)], { height: undefined }).run()).toBeNull()

    const wrongNetwork = registryFixture([], { height: undefined, network: 'testnet' })
    await expect(wrongNetwork.run()).rejects.toThrow('Birthday Registry request failed')
    expect(wrongNetwork.requests).toHaveLength(0)
  })

  test('preserves confirmed earlier and equal birthdays and updates only a later one', async () => {
    for (const height of [localHeight - 1, localHeight, localHeight + 1]) {
      const { run, requests } = registryFixture([registryFound(), registryRegistered], {
        open: async () => height
      })
      expect(await run()).toBe(Math.min(height, localHeight))
      expect(requests).toHaveLength(height > localHeight ? 2 : 1)
    }
  })

  test('fails closed on ambiguous absence, invalid records, or unconfirmed writes', async () => {
    for (const response of [
      new Response('not found', { status: 404 }),
      Response.json({ code: 404 }, { status: 404 }),
      Response.json({ code: 404, message: 'not found' }),
      registryFailure(503),
      registryFound({ ...historicalRecord, ciphertext: 'invalid ciphertext' }),
      registryFound({ ...historicalRecord, address: `t1${'B'.repeat(33)}` })
    ]) {
      const { run, requests } = registryFixture([response, registryRegistered])
      await expect(run()).rejects.toThrow('Birthday Registry request failed')
      expect(requests).toHaveLength(1)
    }

    for (const open of [
      async () => 3_000_001,
      async () => 419_199,
      async () => {
        throw new Error('private worker diagnostic')
      }
    ]) {
      const { run, requests } = registryFixture([registryFound(), registryRegistered], { open })
      await expect(run()).rejects.toThrow(/^Birthday Registry request failed$/)
      expect(requests).toHaveLength(1)
    }

    const { run } = registryFixture([registryFailure(404), registryFound()])
    await expect(run()).rejects.toThrow('Birthday Registry request failed')
  })

  test('on conflict compares the new record and uses a fresh signature for each attempt', async context => {
    context.mock.method(Date, 'now', () => 1_796_745_601_000)
    const conflicts = [
      { height: localHeight - 1, responses: [], count: 3 },
      { height: localHeight + 1, responses: [registryRegistered], count: 4 },
      { height: localHeight + 1, responses: [registryFailure(409)], count: 4 }
    ]
    for (const { height, responses, count } of conflicts) {
      const { run, requests } = registryFixture(
        [registryFailure(404), registryFailure(409), registryFound(), ...responses],
        { open: async () => height }
      )
      if (responses[0]?.status === 409) {
        await expect(run()).rejects.toThrow('Birthday Registry request failed')
      } else {
        expect(await run()).toBe(Math.min(height, localHeight))
      }
      expect(requests.map(({ url }) => new URL(url).pathname.split('/').pop())).toEqual(
        count === 4 ? ['query', 'register', 'query', 'register'] : ['query', 'register', 'query']
      )
      expect(new Set(requests.map(({ body }) => body.timestamp)).size).toBe(count)
      expect(new Set(requests.map(({ body }) => body.signature)).size).toBe(count)
    }
  })

  test('backs off once on rate limiting and re-signs the retry', async () => {
    const { run, requests } = registryFixture([registryFailure(429), registryFailure(429)])
    await expect(run()).rejects.toThrow('Birthday Registry request failed')
    expect(requests).toHaveLength(2)
    expect(requests[1].url).toBe(requests[0].url)
    expect(requests[1].body.timestamp).toBeGreaterThan(requests[0].body.timestamp)
    expect(requests[1].body.signature).not.toBe(requests[0].body.signature)
  })

  test('rejects HTTP and never sends a request if aborted during signing', async () => {
    const insecure = registryFixture([])
    await expect(insecure.run('http://birthday.test')).rejects.toThrow(
      'Birthday Registry request failed'
    )
    expect(insecure.requests).toEqual([])

    const controller = new AbortController()
    const cancelled = registryFixture([], {
      signal: controller.signal,
      query: async timestamp => {
        controller.abort(new Error('private cancellation reason'))
        return { ...historicalRecord, timestamp }
      }
    })
    await expect(cancelled.run()).rejects.toThrow(/^Birthday Registry request aborted$/)
    expect(cancelled.requests).toEqual([])
  })

  test('abandons a timed-out request without retrying or writing', async context => {
    const timeout = new AbortController()
    context.mock.method(AbortSignal, 'timeout', () => timeout.signal)
    const { run, requests } = registryFixture([
      () => {
        timeout.abort(new DOMException('Timed out', 'TimeoutError'))
        return new Promise(() => {})
      }
    ])
    await expect(run()).rejects.toThrow('Birthday Registry request failed')
    expect(requests).toHaveLength(1)
    expect(requests[0].init.signal.aborted).toBe(true)
  })
})

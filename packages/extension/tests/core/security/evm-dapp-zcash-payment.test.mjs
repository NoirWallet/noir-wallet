import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  createEvmDAppZcashPaymentPort,
  resolveZcashPaymentAsset
} from '../../../src/background/evm-dapp-zcash-payment.ts'
import {
  ChromeZcashPaymentStore,
  zcashPaymentStorageKey
} from '../../../src/background/evm-dapp-zcash-payment-store.ts'
import {
  InsufficientZecError,
  ZecNotSentError
} from '../../../src/background/task-zcash-funding.ts'
import { BUILTIN_EVM_NETWORKS } from '../../../src/config/networks.ts'

const USDT = '0x55d398326f99059ff775485246999027b3197955'
const HASH = `0x${'ab'.repeat(32)}`
const tokens = [
  {
    assetId: 'nep245:v2_1.omni.hot.tg:56_2CMMyVTGZkeyNZTSvS5sarzfir6g',
    blockchain: 'bsc',
    symbol: 'USDT(DEPRECATED)',
    decimals: 18,
    contractAddress: USDT
  },
  {
    assetId: `nep141:bnb-${USDT}.omdep.near`,
    blockchain: 'bsc',
    symbol: 'USDT',
    decimals: 18,
    contractAddress: USDT
  },
  { assetId: 'nep141:bnb.omdep.near', blockchain: 'bsc', symbol: 'BNB', decimals: 18 }
]
const resolveAsset = (chainId, contract) =>
  resolveZcashPaymentAsset(tokens, BUILTIN_EVM_NETWORKS.mainnet, chainId, contract)
const input = {
  purpose: 'payment',
  origin: 'https://shop.example',
  scope: { network: 'mainnet', keyDomainId: 'wallet-1', accountId: 'account-1' },
  chainId: 'eip155:56',
  tokenContract: USDT,
  recipient: '0x2222222222222222222222222222222222222222',
  amountRaw: '20000000000000000000'
}

let storage
test.beforeEach(() => {
  storage = new Map()
  globalThis.chrome = {
    storage: {
      local: {
        async get(key) {
          return storage.has(key) ? { [key]: structuredClone(storage.get(key)) } : {}
        },
        async set(values) {
          for (const [key, value] of Object.entries(values)) storage.set(key, value)
        },
        async remove(keys) {
          for (const key of [keys].flat()) storage.delete(key)
        }
      }
    }
  }
})
test.afterEach(() => {
  delete globalThis.chrome
})

// A new harness over the same storage is the browser starting again.
function harness(
  states,
  {
    balances = { shielded: '9000000', transparent: '9000000' },
    send,
    claimed = () => true,
    prices = { 'nep141:bnb.omdep.near': 800 }
  } = {}
) {
  const quotes = []
  const sent = []
  const discarded = []
  const port = createEvmDAppZcashPaymentPort({
    resolveAsset,
    readPrice: async assetId => prices[assetId] ?? null,
    store: new ChromeZcashPaymentStore(),
    pollMs: 1,
    waitMs: 200,
    zcash: {
      balances: async () => balances,
      discard: async quoteId => discarded.push(quoteId),
      wasSent: async (_scope, quoteId) => claimed(quoteId),
      async quote(request) {
        quotes.push(request)
        if (BigInt(balances[request.source]) < 2_524_992n) throw new InsufficientZecError('2509992')
        return {
          quoteId: `quote-${quotes.length}`,
          amountRaw: '2509992',
          expectedOutputRaw: request.exactOutputRaw,
          minimumOutputRaw: request.exactOutputRaw,
          expiresAt: Date.now() + 60 * 60_000,
          feeRaw: '15000'
        }
      },
      async send(_scope, quoteId) {
        await send?.()
        sent.push(quoteId)
      },
      async status() {
        const next = states.length > 1 ? states.shift() : states[0]
        if (next instanceof Error) throw next
        return { expiresAt: Date.now() + 60_000, ...next }
      }
    }
  })
  return { port, quotes, sent, discarded }
}

const paid = { state: 'success', destinationHash: HASH }

test.describe('Site payments from ZEC', () => {
  test('pays the live asset, never a retired duplicate of the same contract', () => {
    expect(resolveAsset('eip155:56', USDT.toUpperCase().replace('0X', '0x'))).toMatchObject({
      assetId: `eip155:56/erc20:${USDT}`,
      protocolAssetId: `nep141:bnb-${USDT}.omdep.near`
    })
    expect(resolveAsset('eip155:56', null)).toMatchObject({
      assetId: 'eip155:56/slip44:714',
      protocolAssetId: 'nep141:bnb.omdep.near'
    })
    expect(resolveAsset('eip155:1', null)).toBeNull()
    expect(resolveAsset('eip155:56', input.recipient)).toBeNull()
  })

  test('answers the site once the exact amount has reached the recipient', async () => {
    const { port, quotes, sent } = harness([
      { state: 'pending' },
      { state: 'pending', seen: true },
      new Error('offline'),
      { state: 'pending', swapping: true },
      { state: 'success' },
      paid
    ])
    const payment = await port.prepare(input)
    expect(quotes[0]).toMatchObject({
      recipient: input.recipient,
      exactOutputRaw: input.amountRaw,
      destination: { symbol: 'USDT' },
      source: 'shielded'
    })
    expect(sent).toEqual([])
    await payment.send(payment.approvalData().quoteId)
    expect(sent).toEqual(['quote-1'])
    expect(await payment.close()).toBe(true)
    expect(await payment.settle()).toBe(HASH)
    const record = storage.get(payment.approvalData().progressKey)
    expect(record).toMatchObject({ phase: 'delivered', seen: true })
    const { confirming, swapping, delivered } = record.times
    expect([confirming, swapping, delivered]).toEqual([confirming, swapping, delivered].sort())
    await port.answered(input)
    expect(await port.resume(input)).toBeNull()
  })

  test('sends only the quote on screen, once, and never after the window closed', async () => {
    const { port, sent } = harness([paid])
    const payment = await port.prepare(input)
    const first = payment.approvalData().quoteId
    await payment.select('transparent')
    expect(payment.approvalData()).toMatchObject({ source: 'transparent' })
    await expect(payment.send(first)).rejects.toThrow('changed')
    await payment.select('shielded')
    expect(payment.approvalData().quoteId).toBe(first)
    await payment.select('transparent')
    const { quoteId } = payment.approvalData()
    const twice = await Promise.allSettled([payment.send(quoteId), payment.send(quoteId)])
    expect(twice.map(result => result.status)).toEqual(['fulfilled', 'rejected'])
    expect(sent).toEqual([quoteId])
    await payment.close()

    const closed = await port.prepare({ ...input, amountRaw: '5' })
    await expect(port.prepare({ ...input, amountRaw: '5' })).rejects.toMatchObject({ code: -32002 })
    expect(await closed.close()).toBe(false)
    await expect(closed.send(closed.approvalData().quoteId)).rejects.toThrow('changed')
    expect(sent).toHaveLength(1)
  })

  test('a window that closes while the ZEC leaves still counts as paid', async () => {
    let release
    const { port } = harness([paid], { send: () => new Promise(resolve => (release = resolve)) })
    const payment = await port.prepare(input)
    const sending = payment.send(payment.approvalData().quoteId)
    const closing = payment.close()
    await expect.poll(() => typeof release).toBe('function')
    release()
    expect(await closing).toBe(true)
    await sending
    expect(await payment.settle()).toBe(HASH)
  })

  test('forgets a payment only when it is certain that no ZEC left', async () => {
    const failed = harness([paid], {
      send: () => Promise.reject(new ZecNotSentError('not sent'))
    })
    const payment = await failed.port.prepare(input)
    await expect(payment.send(payment.approvalData().quoteId)).rejects.toThrow('not sent')
    expect(await payment.close()).toBe(false)
    expect(await failed.port.resume(input)).toBeNull()

    const unclear = harness([paid], { send: () => Promise.reject(new Error('offline')) })
    const uncertain = await unclear.port.prepare(input)
    await uncertain.send(uncertain.approvalData().quoteId)
    expect(await uncertain.close()).toBe(true)
    expect(await uncertain.settle()).toBe(HASH)
  })

  test('finds a payment again after the browser closed instead of paying twice', async () => {
    const before = harness([{ state: 'pending' }])
    const payment = await before.port.prepare(input)
    await payment.send(payment.approvalData().quoteId)
    await payment.close()

    // Two requests at once: the second may have looked before the first was paid.
    await expect(before.port.prepare(input)).rejects.toMatchObject({ code: -32002 })

    const after = harness([{ state: 'pending' }, paid])
    expect(await after.port.resume({ ...input, amountRaw: '1' })).toBeNull()
    expect(await after.port.resume({ ...input, origin: 'https://other.example' })).toBeNull()
    const pending = await after.port.resume(input)
    expect(pending.state).toBe('pending')
    expect(await pending.settle()).toBe(HASH)
    expect(await harness([paid]).port.resume(input)).toMatchObject({
      state: 'delivered',
      destinationHash: HASH
    })
    expect(after.sent).toEqual([])
  })

  test('a browser that closed before the ZEC left has nothing to resume', async () => {
    const before = harness([paid], { send: () => new Promise(() => {}) })
    const payment = await before.port.prepare(input)
    void payment.send(payment.approvalData().quoteId)
    const key = payment.approvalData().progressKey
    await expect.poll(() => storage.get(key)?.phase).toBe('sending')
    expect(await harness([paid], { claimed: () => false }).port.resume(input)).toBeNull()
    expect(storage.has(key)).toBe(false)
  })

  test('tells the site when the ZEC is refunded, never arrived or is still on its way', async () => {
    const run = async (state, amountRaw) => {
      const { port } = harness([state])
      const payment = await port.prepare({ ...input, amountRaw })
      await payment.send(payment.approvalData().quoteId)
      await payment.close()
      return payment.settle()
    }
    await expect(run({ state: 'refunded' }, '1')).rejects.toMatchObject({ code: -32000 })
    await expect(run({ state: 'pending', expiresAt: 0 }, '2')).rejects.toThrow('did not go through')
    await expect(run({ state: 'pending' }, '3')).rejects.toThrow('still on its way')
  })

  test('picks a source that can pay, and says how much is missing when none can', async () => {
    const transparent = harness([paid], { balances: { shielded: '10', transparent: '9000000' } })
    const payment = await transparent.port.prepare(input)
    expect(payment.approvalData()).toMatchObject({ source: 'transparent', quoteId: 'quote-2' })
    await payment.close()

    const short = harness([paid], { balances: { shielded: '10', transparent: '0' } })
    const unpayable = await short.port.prepare(input)
    expect(unpayable.approvalData()).toMatchObject({ source: 'shielded', amountZats: '2509992' })
    expect(unpayable.approvalData().quoteId).toBeUndefined()
    await expect(unpayable.send(undefined)).rejects.toThrow()
    await unpayable.close()

    const empty = harness([paid], { balances: { shielded: '0', transparent: '0' } })
    expect(await empty.port.prepare(input)).toBeNull()
  })

  test('prefers instant ZEC, frees what it does not use, and skips the Zcash wait', async () => {
    const balances = { shielded: '9000000', transparent: '0', instant: '9000000' }
    const { port, sent, discarded } = harness([{ state: 'pending', swapping: true }, paid], {
      balances
    })
    const payment = await port.prepare(input)
    expect(payment.approvalData()).toMatchObject({ source: 'instant', quoteId: 'quote-1' })
    await payment.select('shielded')
    await payment.send('quote-2')
    await payment.close()
    expect([sent, discarded]).toEqual([['quote-2'], ['quote-1']])

    const instant = await port.prepare({ ...input, amountRaw: '7' })
    await instant.send(instant.approvalData().quoteId)
    const { times } = storage.get(instant.approvalData().progressKey)
    expect(times.swapping).toBeGreaterThan(0)
    expect(times.confirming).toBeUndefined()
    await instant.close()
    expect(discarded).toHaveLength(1)

    const rejected = await port.prepare({ ...input, amountRaw: '8' })
    await rejected.close()
    expect(discarded.at(-1)).toBe(rejected.approvalData().quoteId)

    const small = harness([paid], { balances: { ...balances, instant: '10' } })
    expect((await small.port.prepare({ ...input, amountRaw: '9' })).approvalData()).toMatchObject({
      source: 'shielded',
      quoteId: 'quote-2'
    })
  })

  test('tops up an account with an amount worth sending, once however gas moves', async () => {
    const { port, quotes } = harness([{ state: 'pending' }])
    const funding = { ...input, purpose: 'funding', tokenContract: null, amountRaw: '1000' }
    const payment = await port.prepare(funding)
    expect(quotes[0].exactOutputRaw).toBe('2500000000000000')
    await payment.send(payment.approvalData().quoteId)
    await payment.close()
    expect(await port.resume({ ...funding, amountRaw: '1001' })).toMatchObject({ state: 'pending' })
  })

  test('a status that cannot be read never makes a payment look unpaid', async () => {
    const late = { state: 'pending', expiresAt: Date.now() - 3 * 60 * 60_000 }
    for (const status of [
      { ...late, unread: true },
      { ...late, seen: true }
    ]) {
      storage.clear()
      const { port } = harness([status])
      const payment = await port.prepare(input)
      await payment.send(payment.approvalData().quoteId)
      await payment.close()
      await expect(payment.settle()).rejects.toThrow(/still on its way/)
      expect(await port.resume(input)).toMatchObject({ state: 'pending' })
    }
  })

  test('a failed send needs a new quote', async () => {
    let failures = 1
    const { port, sent } = harness([paid], {
      send: () => {
        if (failures-- > 0) throw new ZecNotSentError('Wallet is syncing')
      }
    })
    const payment = await port.prepare(input)
    await expect(payment.send('quote-1')).rejects.toThrow('Wallet is syncing')
    await payment.select('shielded')
    expect(payment.approvalData().quoteId).toBe('quote-2')
    await payment.send('quote-2')
    expect(await payment.close()).toBe(true)
    expect(sent).toEqual(['quote-2'])
  })

  test('shows what the ZEC is worth and refuses a quote far above the payment', async () => {
    const usdt = `nep141:bnb-${USDT}.omdep.near`
    const zec = 'nep141:zec.omft.near'
    const fair = harness([paid], { prices: { [usdt]: 1, [zec]: 820 } })
    const payment = await fair.port.prepare(input)
    expect(payment.approvalData().amountUsd).toBeCloseTo(20.58, 2)
    await payment.close()
    const bad = harness([paid], { prices: { [usdt]: 1, [zec]: 2000 } })
    await expect(bad.port.prepare(input)).rejects.toThrow(/far more/)
    expect(bad.discarded).toEqual(['quote-1'])
  })

  test('a site has one payment open at a time', async () => {
    const { port } = harness([paid])
    const payment = await port.prepare(input)
    await expect(port.prepare({ ...input, amountRaw: '7' })).rejects.toThrow(/already open/)
    await expect(port.resume({ ...input, amountRaw: '7' })).rejects.toThrow(/already open/)
    await port.prepare({ ...input, origin: 'https://other.example' }).then(other => other.close())
    await payment.close()
    await port.prepare({ ...input, amountRaw: '7' }).then(next => next.close())
  })

  test('ignores a stored payment that was damaged or is too old', async () => {
    const { port } = harness([paid])
    const payment = await port.prepare(input)
    await payment.send(payment.approvalData().quoteId)
    await payment.settle()
    await payment.close()
    const key = payment.approvalData().progressKey
    const record = storage.get(key)
    storage.set(key, { ...record, destinationHash: '0x1' })
    expect(await port.resume(input)).toBeNull()
    storage.set(key, { ...record, createdAt: Date.now() - 25 * 60 * 60_000 })
    expect(await port.resume(input)).toBeNull()
    expect(storage.has(key)).toBe(false)
    expect(() => zcashPaymentStorageKey('../wallet')).toThrow()
  })
})

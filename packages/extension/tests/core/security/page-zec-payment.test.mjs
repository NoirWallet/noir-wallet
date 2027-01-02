import { test } from 'node:test'
import { expect } from '@playwright/test'

import { createPageZecPayments } from '../../../src/background/page-zec-payment.ts'
import { BUILTIN_EVM_NETWORKS } from '../../../src/config/networks.ts'

const USDT = '0x55d398326f99059ff775485246999027b3197955'
const SHOP = '0x2222222222222222222222222222222222222222'
const OWN = '0x4444444444444444444444444444444444444444'
const tokens = [
  {
    assetId: `nep141:bnb-${USDT}.omdep.near`,
    blockchain: 'bsc',
    symbol: 'USDT',
    decimals: 18,
    contractAddress: USDT
  },
  { assetId: 'nep141:bnb.omdep.near', blockchain: 'bsc', symbol: 'BNB', decimals: 18 }
]
const request = {
  origin: 'https://shop.example',
  chainId: 'eip155:56',
  tokenContract: USDT,
  recipient: SHOP,
  amountRaw: '22320000000000000000'
}

function harness({
  candidates = [{ recipient: SHOP, amount: '22.32', symbol: 'USDT' }],
  chainId = 'eip155:56',
  earlier = null,
  code = '0x',
  accounts = ['account-1'],
  approve = true,
  beforeApproval,
  read
} = {}) {
  const page = { candidates, chainId }
  const prepared = []
  const sent = []
  let open = 'https://shop.example'
  const payments = createPageZecPayments({
    networks: () => BUILTIN_EVM_NETWORKS.mainnet,
    tokens: () => tokens,
    // Tab 1 shows the invoice. Tab 2 is the one in front once the payment window opens.
    readTab: async (id = 1) => ({
      id,
      origin: id === 1 ? open : 'https://other.example',
      windowId: 7,
      read: read ?? (async () => structuredClone(page))
    }),
    readAccount: async () => ({
      scope: {
        network: 'mainnet',
        keyDomainId: 'wallet-1',
        accountId: accounts.length > 1 ? accounts.shift() : accounts[0]
      },
      addresses: [OWN]
    }),
    getCode: async () => code,
    requestApproval: async (_tab, _data, handlers) => {
      beforeApproval?.(page)
      if (approve) await handlers.onSubmit('quote-1')
    },
    port: {
      resume: async () => earlier,
      async prepare(input) {
        prepared.push(input)
        return {
          approvalData: () => ({}),
          select: async () => {},
          send: async quoteId => void sent.push(quoteId),
          settle: async () => '0x',
          close: async () => sent.length > 0
        }
      }
    }
  })
  const pay = async change => {
    await payments.read()
    return payments.pay({ ...request, ...change })
  }
  return { payments, pay, page, prepared, sent, visit: origin => (open = origin) }
}

test.describe('Paying the address a page shows', () => {
  test('fills in what the page asks for', async () => {
    const view = await harness().payments.read()
    expect(view).toMatchObject({
      host: 'shop.example',
      found: { recipient: SHOP, amount: '22.32', asset: { symbol: 'USDT', chainId: 'eip155:56' } }
    })
    expect(view.assets.map(asset => asset.symbol).sort()).toEqual(['BNB', 'USDT'])
  })

  test('never guesses the network or between two addresses', async () => {
    const unnamed = await harness({ chainId: null }).payments.read()
    expect(unnamed.found).toMatchObject({ recipient: SHOP, asset: null })
    const candidates = [SHOP, `0x${'5'.repeat(40)}`].map(recipient => ({
      recipient,
      amount: '1',
      symbol: 'USDT'
    }))
    expect((await harness({ candidates }).payments.read()).found).toBeNull()
  })

  test('ignores the user, a token contract and an address with a wrong checksum', async () => {
    const candidates = [OWN, USDT, '0x5A8482026129B26077946a0B862205920E0Eb76C', SHOP].map(
      recipient => ({ recipient, amount: '1', symbol: 'USDT' })
    )
    expect((await harness({ candidates }).payments.read()).found.recipient).toBe(SHOP)
  })

  test('an address with no amount beside it is not taken for a payment', async () => {
    const candidates = [{ recipient: SHOP, amount: null, symbol: null }]
    expect((await harness({ candidates }).payments.read()).found).toBeNull()
  })

  test('an unclear amount is left to the user, with its currency', async () => {
    const candidates = [{ recipient: SHOP, amount: null, symbol: 'USDT' }]
    expect((await harness({ candidates }).payments.read()).found).toEqual({
      recipient: SHOP,
      amount: null,
      asset: null
    })
  })

  test('sends nothing when the invoice changes after the user checked it', async () => {
    const other = `0x${'7'.repeat(40)}`
    const changes = [
      page => (page.candidates[0].recipient = other),
      page => (page.candidates[0].amount = '25'),
      page => (page.chainId = 'eip155:1'),
      page => page.candidates.push({ recipient: other, amount: '1', symbol: 'USDT' }),
      page => (page.candidates = [])
    ]
    for (const change of changes) {
      const before = harness()
      await before.payments.read()
      change(before.page)
      await expect(before.payments.pay(request)).rejects.toThrow(/page changed/)
      expect(before.prepared).toEqual([])

      const during = harness({ beforeApproval: change })
      await expect(during.pay()).rejects.toThrow(/page changed/)
      expect(during.sent).toEqual([])
    }
  })

  test('pays what the user typed when the page shows no payment', async () => {
    const typed = harness({ candidates: [] })
    expect(await typed.pay()).toBe(true)
    expect(typed.prepared).toMatchObject([{ recipient: SHOP }])
  })

  test('a page that cannot be read leaves the form to the user', async () => {
    const view = await harness({ read: () => Promise.reject(new Error('closed')) }).payments.read()
    expect(view.found).toBeNull()
    expect(view.assets.length).toBeGreaterThan(0)
  })

  test('pays the exact request once the user approves', async () => {
    const approved = harness()
    expect(await approved.pay()).toBe(true)
    expect(approved.prepared).toMatchObject([{ purpose: 'payment', ...request }])
    expect(approved.sent).toEqual(['quote-1'])

    const rejected = harness({ approve: false })
    expect(await rejected.pay()).toBe(false)
    expect(rejected.sent).toEqual([])
  })

  test('never pays the same request twice', async () => {
    for (const state of ['pending', 'delivered']) {
      const { pay, prepared } = harness({ earlier: { state } })
      await expect(pay()).rejects.toThrow(/already/)
      expect(prepared).toEqual([])
    }
  })

  test('refuses an address that would lose the payment', async () => {
    for (const change of [
      { recipient: USDT },
      { recipient: `0x${'0'.repeat(40)}` },
      { recipient: '0x5A8482026129B26077946a0B862205920E0Eb76C' },
      { tokenContract: `0x${'6'.repeat(40)}` },
      { chainId: 'eip155:999999' }
    ]) {
      const { pay, prepared } = harness()
      await expect(pay(change)).rejects.toThrow()
      expect(prepared).toEqual([])
    }
    const contract = harness({ code: '0x60' })
    await expect(contract.pay({ tokenContract: null })).rejects.toThrow(/contract/)
  })

  test('stops when the page or the account changed', async () => {
    await expect(harness().payments.pay(request)).rejects.toThrow(/page changed/)
    const moved = harness()
    await moved.payments.read()
    moved.visit('https://other.example')
    await expect(moved.payments.pay(request)).rejects.toThrow(/page changed/)
    const switched = harness({ accounts: ['account-1', 'account-1', 'account-2'] })
    await expect(switched.pay()).rejects.toThrow(/account changed/)
    expect(switched.sent).toEqual([])
  })
})

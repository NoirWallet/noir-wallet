import { test } from 'node:test'
import { expect } from '@playwright/test'

import { confidentialPrivateTokenId } from '../../../src/core/services/confidential-funding/confidential-funding-portfolio.ts'
import { InsufficientZecError } from '../../../src/background/task-zcash-funding.ts'
import { createZecPaymentPort } from '../../../src/background/zec-payment-sources.ts'

const ZEC = 'nep141:zec.omft.near'
const HASH = `0x${'AB'.repeat(32)}`
const scope = { network: 'mainnet', keyDomainId: 'wallet-1', accountId: 'account-1' }
const input = {
  scope,
  source: 'instant',
  recipient: '0x2222222222222222222222222222222222222222',
  exactOutputRaw: '2000000000000000000',
  slippageBps: 100,
  destination: {
    chainName: 'bsc',
    assetId: 'eip155:56/slip44:714',
    protocolAssetId: 'nep141:bnb.omdep.near'
  }
}

function harness({ review = {}, plan = {}, balances, lastBalances = [], prepareError } = {}) {
  const calls = []
  let current = {
    ...scope,
    phase: 'prepared',
    approvalExpiresAt: 5,
    withdraws: [{}],
    ...plan
  }
  const coordinator = {
    async prepare(request) {
      calls.push(['prepare', request])
      if (prepareError) throw prepareError
      return {
        planId: 'plan-1',
        phase: 'prepared',
        payloadFingerprint: 'approved',
        sourceAmountRaw: '252000',
        expectedOutputRaw: input.exactOutputRaw,
        minimumOutputRaw: input.exactOutputRaw,
        destinationAddress: input.recipient,
        expiresAt: 5,
        ...review
      }
    },
    confirm: async (...args) => calls.push(['confirm', ...args]),
    cancel: async planId => calls.push(['cancel', planId]),
    getPlan: async () => {
      if (!current) throw new Error('Confidential funding plan was not found')
      return current
    },
    continuePlan: async () => current,
    refreshBalances: async (_scope, authorize, _notify, allowHardware) => {
      calls.push(['balances', authorize, allowHardware])
      if (!balances) throw new Error('Confidential authorization session is unavailable')
      return balances
    }
  }
  const zcash = {
    balances: async () => ({ shielded: '1', transparent: '2' }),
    quote: async request => ({ quoteId: 'zcash-quote', request }),
    send: async (_scope, quoteId) => calls.push(['zcash-send', quoteId]),
    discard: async quoteId => calls.push(['zcash-discard', quoteId])
  }
  const port = createZecPaymentPort(zcash, {
    coordinator: () => coordinator,
    lastBalances: async () => lastBalances,
    zec: { chainId: 'zcash', chainName: 'zec', assetId: 'zcash/slip44:133', protocolAssetId: ZEC }
  })
  return { port, calls, setPlan: value => (current = value) }
}

test('instant ZEC delivers the exact amount and confirms only what was shown', async () => {
  const { port, calls } = harness()
  const quote = await port.quote(input)
  expect(quote).toMatchObject({ quoteId: 'instant:plan-1', amountRaw: '252000', feeRaw: '0' })
  expect(calls[0][1]).toMatchObject({
    operation: 'withdraw',
    sourceDomain: 'shield',
    swapType: 'EXACT_OUTPUT',
    exactOutputRaw: input.exactOutputRaw,
    destination: { chainId: 'eip155:56', chainName: 'bsc' },
    externalRecipient: input.recipient
  })
  await port.quote(input)
  expect(calls[1][1].dedupKey).not.toBe(calls[0][1].dedupKey)
  await port.send(scope, quote.quoteId)
  expect(calls.at(-1)).toEqual(['confirm', 'plan-1', 'approved'])
  await expect(port.send(scope, quote.quoteId)).rejects.toThrow('review it again')
})

test('instant ZEC refuses a quote that pays someone else or another amount', async () => {
  for (const review of [
    { minimumOutputRaw: '1' },
    { destinationAddress: '0x3333333333333333333333333333333333333333' }
  ]) {
    const { port, calls } = harness({ review })
    await expect(port.quote(input)).rejects.toThrow('does not match')
    expect(calls.at(-1)).toEqual(['cancel', 'plan-1'])
  }
  const short = harness({
    prepareError: new Error('Shield balance is insufficient for this transfer')
  })
  await expect(short.port.quote(input)).rejects.toBeInstanceOf(InsufficientZecError)
})

test('instant ZEC signs in only where it is known to be held, and never pays from another account', async () => {
  const closed = harness()
  expect(await closed.port.balances(scope)).toEqual({ shielded: '1', transparent: '2' })
  expect(closed.calls).toEqual([['balances', false, false]])
  const balances = [
    { tokenId: confidentialPrivateTokenId(ZEC), available: '70' },
    { tokenId: 'nep141:other', available: '900' }
  ]
  const open = harness({ balances })
  expect(await open.port.balances(scope)).toMatchObject({ instant: '70' })

  // After a restart the session is gone, but the last balance read is still known.
  const restarted = harness({ balances, lastBalances: balances })
  expect(await restarted.port.balances(scope)).toMatchObject({ instant: '70' })
  expect(restarted.calls).toEqual([['balances', true, false]])
  const otherAsset = harness({ lastBalances: [balances[1]] })
  await otherAsset.port.balances(scope)
  expect(otherAsset.calls).toEqual([['balances', false, false]])

  const other = harness({ plan: { accountId: 'account-2' } })
  const { quoteId } = await other.port.quote(input)
  await expect(other.port.send(scope, quoteId)).rejects.toThrow('another account')
})

test('instant ZEC reports delivery, and counts as sent from its signature on', async () => {
  const { port, calls, setPlan } = harness()
  const { quoteId } = await port.quote(input)
  expect(await port.wasSent(scope, quoteId)).toBe(false)
  const plan = { ...scope, approvalExpiresAt: 5, withdraws: [{ signedPayload: {} }] }
  setPlan({ ...plan, phase: 'processing' })
  expect(await port.wasSent(scope, quoteId)).toBe(true)
  expect(await port.status(scope, quoteId)).toMatchObject({ state: 'pending', swapping: true })
  setPlan({ ...plan, phase: 'ready', withdraws: [{ transactionHash: HASH }] })
  expect(await port.status(scope, quoteId)).toMatchObject({
    state: 'success',
    destinationHash: HASH.toLowerCase()
  })
  setPlan({ ...plan, phase: 'refunded' })
  expect(await port.status(scope, quoteId)).toMatchObject({ state: 'refunded' })
  setPlan(null)
  expect(await port.wasSent(scope, quoteId)).toBe(false)

  await port.send(scope, 'zcash-quote')
  expect(calls.at(-1)).toEqual(['zcash-send', 'zcash-quote'])
  await port.discard('zcash-quote')
  expect(calls.at(-1)).toEqual(['zcash-discard', 'zcash-quote'])
})

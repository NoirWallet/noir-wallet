import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  createTaskZcashFundingPort,
  ZecNotSentError
} from '../../../src/background/task-zcash-funding.ts'

const scope = { network: 'mainnet', keyDomainId: 'wallet-1', accountId: 'account-1' }
const account = {
  network: 'mainnet',
  walletId: 'wallet-1',
  accountId: 'account-1',
  accountKey: 'mainnet:wallet-1:account-1',
  shieldedAddress: 'u1current',
  transparentAddress: 't1current'
}
const input = {
  scope,
  source: 'shielded',
  recipient: '0x2222222222222222222222222222222222222222',
  exactOutputRaw: '2000000000000000000',
  slippageBps: 100,
  destination: {
    chainName: 'bsc',
    assetId: 'eip155:56/slip44:714',
    protocolAssetId: 'nep141:bnb.omdep.near',
    decimals: 18
  }
}

function harness({ status = null, completion = { txHash: 'aa' }, feeError } = {}) {
  const prepared = []
  const cancelled = []
  let created = 0
  const port = createTaskZcashFundingPort({
    readAccount: async () => account,
    async prepareSwap(request) {
      prepared.push(request)
      return {
        quoteId: `quote-${prepared.length}`,
        amountZats: '250000',
        depositAddress: 't1deposit',
        expectedOutputRaw: input.exactOutputRaw,
        minimumOutputRaw: input.exactOutputRaw,
        destination: request.destination,
        destinationDecimals: 18,
        expiresAt: Date.now() + 60_000
      }
    },
    getSwap: async () => ({ expiresAt: Date.now() + 60_000, amountZats: '250000' }),
    wasClaimed: async () => true,
    cancelSwap: async quoteId => cancelled.push(quoteId),
    createRefundAddress: async () => `u1fresh${++created}`,
    async estimateFee() {
      if (feeError) throw feeError
      return { feeZats: '15000', expiresAt: Date.now() + 60_000 }
    },
    readBalances: () => ({ shielded: '9000000', transparent: '9000000' }),
    addTransaction: async () => 'tx-1',
    send: async () => {},
    observeCompletion: (_account, _id, listener) => {
      listener(completion)
      return () => {}
    },
    readStatus: async () => status
  })
  return { port, prepared, cancelled }
}

test('a payment refunds to an address of its own, kept until ZEC is sent', async () => {
  const { port, prepared } = harness()
  await port.quote(input)
  const { quoteId } = await port.quote(input)
  await port.send(scope, quoteId)
  await port.quote(input)
  await port.quote({ ...input, source: 'transparent' })
  // Task funding does not choose a source and keeps the account's address.
  await port.quote({ ...input, source: undefined })
  expect(prepared.map(request => request.refundAddress)).toEqual([
    'u1fresh1',
    'u1fresh1',
    'u1fresh2',
    't1current',
    'u1current'
  ])
})

test('a quote that failed to send says so again instead of passing for sent', async () => {
  const { port } = harness({ completion: { error: 'Wallet is syncing' } })
  const { quoteId } = await port.quote(input)
  await expect(port.send(scope, quoteId)).rejects.toThrow(/Wallet is syncing/)
  await expect(port.send(scope, quoteId)).rejects.toBeInstanceOf(ZecNotSentError)
})

test('a status that could not be read is marked as such', async () => {
  expect(await harness().port.status(scope, 'quote-1')).toMatchObject({
    state: 'pending',
    unread: true
  })
  const read = await harness({ status: { status: 'PENDING_DEPOSIT' } }).port.status(scope, 'q')
  expect(read.unread).toBeUndefined()
})

test('a quote nobody will pay is forgotten', async () => {
  const { port, cancelled } = harness({ feeError: new Error('offline') })
  await expect(port.quote(input)).rejects.toThrow('offline')
  await port.discard('quote-9')
  expect(cancelled).toEqual(['quote-1', 'quote-9'])
})

import { after, test } from 'node:test'
import { expect } from '@playwright/test'
import { BUILTIN_EVM_NETWORKS } from '../../../src/config/networks.ts'

globalThis.location = {
  href: 'chrome-extension://test/src/background/index.js',
  pathname: '/src/background/index.js'
}
const emptyStorage = { get: async () => ({}) }
globalThis.chrome = {
  runtime: { id: 'test', getURL: path => `chrome-extension://test${path}` },
  storage: { local: emptyStorage, session: emptyStorage, onChanged: { addListener() {} } }
}
globalThis.__RHEA_SWAP_ACCESS_TOKEN__ = 'test-swap-token'
const { NativeZecIntentsSwapCoordinator } =
  await import('../../../src/background/native-zec-intents-swap.ts')
after(() => {
  delete globalThis.chrome
  delete globalThis.location
  delete globalThis.__RHEA_SWAP_ACCESS_TOKEN__
})

test('an exact output quote sets the ZEC to send and delivers the amount asked for', async () => {
  const recipient = '0x1111111111111111111111111111111111111111'
  const assetId = 'eip155:56/slip44:714'
  const protocolAssetId = 'nep141:bnb.omdep.near'
  const refundAddress = `u1${'q'.repeat(55)}`
  const depositAddress = () => `t1${String.fromCharCode(68 + requests.length).repeat(33)}`
  const exactOutputRaw = '30000000000000000'
  const values = new Map()
  const requests = []
  let delivered = exactOutputRaw
  const originalChrome = globalThis.chrome
  const originalFetch = globalThis.fetch
  const originalLocks = Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks')
  globalThis.chrome = {
    storage: {
      local: {
        get: async keys =>
          Object.fromEntries(
            [keys]
              .flat()
              .filter(key => values.has(key))
              .map(key => [key, values.get(key)])
          ),
        set: async entries => Object.entries(entries).forEach(entry => values.set(...entry)),
        remove: async keys => [keys].flat().forEach(key => values.delete(key))
      }
    }
  }
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: { request: async (_name, operation) => operation() }
  })
  const token = (id, blockchain, symbol, decimals) => ({
    assetId: id,
    blockchain,
    decimals,
    price: 1,
    priceUpdatedAt: new Date().toISOString(),
    symbol
  })
  globalThis.fetch = async (url, init) => {
    if (!String(url).endsWith('/proxy/1click/quote')) {
      return Response.json([
        token('nep141:zec.omft.near', 'zec', 'ZEC', 8),
        token(protocolAssetId, 'bsc', 'BNB', 18)
      ])
    }
    const quoteRequest = JSON.parse(init.body)
    requests.push(quoteRequest)
    return Response.json({
      quoteRequest,
      quote: {
        amountIn: '1763272',
        amountInFormatted: '0.01763272',
        amountOut: delivered,
        amountOutFormatted: '0.03',
        minAmountOut: delivered,
        depositAddress: depositAddress(),
        deadline: quoteRequest.deadline
      }
    })
  }
  try {
    const coordinator = new NativeZecIntentsSwapCoordinator({
      network: 'mainnet',
      assets: { get: () => ({ metadata: { decimals: 18 } }) },
      evmNetworks: BUILTIN_EVM_NETWORKS.mainnet,
      assetMappings: [{ assetId, protocolAssetId }],
      isUnlocked: async () => true,
      resolveOneClickViewer: async (_scope, refundTo, source) => ({
        chainFamily: 'zcash',
        walletAddress: source === 'transparent' ? refundTo : `t1${'D'.repeat(33)}`,
        signingMode: source === 'transparent' ? 'transparent' : 'derived'
      }),
      getActiveAccount: () => ({
        network: 'mainnet',
        walletId: 'wallet-one',
        accountId: 'account-one',
        refundAddresses: [refundAddress, `t1${'C'.repeat(33)}`]
      })
    })
    const request = {
      network: 'mainnet',
      walletId: 'wallet-one',
      accountId: 'account-one',
      exactOutputRaw,
      destination: { chainId: 'eip155:56', assetId, protocolAssetId, recipient },
      refundAddress,
      recipientType: 'DESTINATION_CHAIN',
      fundingSource: 'shielded',
      slippageBps: 100
    }
    const review = await coordinator.prepare(request)
    expect(requests[0]).toMatchObject({ swapType: 'EXACT_OUTPUT', amount: exactOutputRaw })
    expect(review).toMatchObject({
      amountZats: '1763272',
      amountZec: '0.01763272',
      minimumOutputRaw: exactOutputRaw
    })

    const refundTransparent = `t1${'C'.repeat(33)}`
    const transparent = await coordinator.prepare({
      ...request,
      fundingSource: 'transparent',
      refundAddress: refundTransparent
    })
    expect(requests.at(-1)).toMatchObject({ refundTo: refundTransparent })
    const spend = {
      walletId: 'wallet-one',
      accountId: 'account-one',
      transactionId: 'transaction-one',
      binding: transparent.quoteBinding,
      to: transparent.depositAddress,
      amount: transparent.amountZec
    }
    await expect(coordinator.claimSpend({ ...spend, fundingSource: 'shielded' })).rejects.toThrow(
      'changed'
    )
    await coordinator.claimSpend({ ...spend, fundingSource: 'transparent' })
    await expect(coordinator.prepare({ ...request, fundingSource: 'transparent' })).rejects.toThrow(
      'route is invalid'
    )

    delivered = '29999999999999999'
    await expect(coordinator.prepare(request)).rejects.toThrow('quote changed its amount')
    await expect(coordinator.prepare({ ...request, amountZats: '1' })).rejects.toThrow('invalid')
  } finally {
    globalThis.chrome = originalChrome
    globalThis.fetch = originalFetch
    if (originalLocks) Object.defineProperty(globalThis.navigator, 'locks', originalLocks)
    else delete globalThis.navigator.locks
  }
})

import { after, test } from 'node:test'
import { strict as assert } from 'node:assert'
import { expect } from '@playwright/test'
import { ONE_CLICK_TOKEN_CATALOG_URL } from '../../../src/config/intents.ts'
import { readWalletMetadata } from '../../../src/lib/wallet-metadata-storage.ts'
import {
  isNativeZecIntentsSwapBinding,
  matchesNativeZecSwapReview,
  readNearIntentsZcashDepositDeadline,
  zatsToZec,
  zecToZats
} from '../../../src/core/transactions/native-zec-intents-swap.ts'

globalThis.location = {
  href: 'chrome-extension://test/src/background/index.js',
  pathname: '/src/background/index.js'
}
const emptyStorage = { get: async () => ({}) }
globalThis.chrome = {
  runtime: { id: 'test', getURL: path => `chrome-extension://test${path}` },
  storage: { local: emptyStorage, session: emptyStorage, onChanged: { addListener() {} } }
}
const {
  markNativeZecIntentsSwapTerminal,
  NativeZecIntentsSwapCoordinator,
  readNativeZecIntentsStatusViewer,
  readNativeZecIntentsSwapStatus
} = await import('../../../src/background/swap/native-zec-intents-swap.ts')
const { ConfidentialFundingApi } =
  await import('../../../src/services/clients/near-intents/confidential/funding-api.ts')
const { BackgroundZcashWalletRuntime } =
  await import('../../../src/background/chains/zcash/zcash-wallet-runtime.ts')
const bonsaiReceiver =
  'tu1kjkuag4ft2928khupdxpmscdsvvq8jdjghrk7kt0du23sqs07qczda959annknsjuts075wrxhj60wvt7y2mr7sx'
const otherBonsaiReceiver =
  'tu1ej886rq24fpfl53k0ku55z7a7fzeddvp3yksmxzupx4n867j60gzwax6kw8s5g8ukmlhc2g6h4vcq68r95p8a6zy'
after(() => {
  delete globalThis.chrome
  delete globalThis.location
})

test('native ZEC Intents spend binds the approved quote and survives coordinator recreation', async () => {
  const walletId = 'wallet-one'
  const accountId = 'account-one'
  const quoteId = 'quote-one'
  const refundAddress = `t1${'A'.repeat(33)}`
  const depositAddress = `t1${'B'.repeat(33)}`
  const oldShieldedAddress = `u1${'q'.repeat(55)}`
  const currentShieldedAddress = `u1${'p'.repeat(55)}`
  const shieldedOrder = {
    depositAddress,
    depositMemo: ' reference + & ',
    viewer: { chainFamily: 'zcash', walletAddress: refundAddress, signingMode: 'derived' }
  }
  const expiresAt = Date.now() + 600_000
  const destination = {
    chainId: 'eip155:1',
    assetId: 'eip155:1/slip44:60',
    protocolAssetId: 'nep141:eth.omft.near',
    recipient: '0x1111111111111111111111111111111111111111'
  }
  const quoteBinding = {
    provider: 'near-intents',
    quoteHandle: quoteId,
    isCrossChain: true,
    destinationChain: destination.chainId,
    depositAddress,
    originAsset: 'nep141:zec.omft.near',
    destinationAsset: destination.protocolAssetId,
    expectedAmountOut: '1000',
    minAmountOut: '900',
    recipient: destination.recipient,
    refundTo: refundAddress,
    deadline: expiresAt
  }
  const record = {
    schemaVersion: 1,
    quoteId,
    network: 'mainnet',
    walletId,
    accountId,
    amountZats: '125000000',
    amountZec: '1.25',
    depositAddress,
    destination,
    destinationBlockchain: 'eth',
    destinationSymbol: 'ETH',
    destinationDecimals: 18,
    refundAddress,
    expectedOutputRaw: '1000',
    minimumOutputRaw: '900',
    expiresAt,
    quoteBinding,
    slippageBps: 50,
    createdAt: Date.now()
  }
  const scope = { walletId, accountId, network: 'mainnet' }
  expect(matchesNativeZecSwapReview(structuredClone(record), record, scope)).toBe(true)
  expect(matchesNativeZecSwapReview(record, record, { ...scope, accountId: 'other' })).toBe(false)
  expect(matchesNativeZecSwapReview({ ...record, amountZats: '1' }, record, scope)).toBe(false)
  expect(
    matchesNativeZecSwapReview(
      {
        ...record,
        destination: { ...destination, recipient: 'other' }
      },
      record,
      scope
    )
  ).toBe(false)
  expect(readNativeZecIntentsStatusViewer(quoteBinding, 'mainnet')).toEqual({
    chainFamily: 'zcash',
    walletAddress: refundAddress,
    signingMode: 'transparent'
  })
  expect(
    readNativeZecIntentsStatusViewer({ ...quoteBinding, refundTo: oldShieldedAddress }, 'mainnet')
  ).toBeUndefined()
  expect(
    readNativeZecIntentsStatusViewer(
      { ...quoteBinding, refundTo: oldShieldedAddress, oneClickOrder: shieldedOrder },
      'mainnet'
    )
  ).toEqual(shieldedOrder.viewer)
  const values = new Map([
    [`native_zec_intents_swap:${quoteId}`, structuredClone(record)],
    [
      'native_zec_intents_swap:quote-two',
      {
        ...structuredClone(record),
        quoteId: 'quote-two',
        quoteBinding: { ...quoteBinding, quoteHandle: 'quote-two' }
      }
    ],
    [
      'native_zec_intents_swap:quote-three',
      {
        ...structuredClone(record),
        schemaVersion: 2,
        quoteId: 'quote-three',
        recipientType: 'CONFIDENTIAL_INTENTS',
        fundingSource: 'transparent',
        quoteBinding: {
          ...quoteBinding,
          quoteHandle: 'quote-three',
          recipientType: 'CONFIDENTIAL_INTENTS',
          fundingSource: 'transparent'
        }
      }
    ],
    [
      'native_zec_intents_swap:quote-rotated',
      {
        ...structuredClone(record),
        quoteId: 'quote-rotated',
        refundAddress: oldShieldedAddress,
        quoteBinding: {
          ...quoteBinding,
          quoteHandle: 'quote-rotated',
          refundTo: oldShieldedAddress,
          oneClickOrder: shieldedOrder
        }
      }
    ],
    ['native_zec_intents_swap:index', [quoteId, 'quote-two', 'quote-three']]
  ])
  const previousChrome = globalThis.chrome
  const previousLocks = Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks')
  globalThis.chrome = {
    storage: {
      onChanged: { addListener: () => {} },
      local: {
        get: async key =>
          key === null
            ? Promise.reject(new Error('Full storage read is forbidden'))
            : Object.fromEntries(
                (Array.isArray(key) ? key : [key])
                  .filter(item => values.has(item))
                  .map(item => [item, structuredClone(values.get(item))])
              ),
        set: async entries => {
          for (const [key, value] of Object.entries(entries))
            values.set(key, structuredClone(value))
        },
        remove: async key => {
          for (const item of Array.isArray(key) ? key : [key]) values.delete(item)
        }
      }
    }
  }
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: { request: async (_name, operation) => operation() }
  })
  try {
    const options = {
      network: 'mainnet',
      assets: { get: () => undefined },
      evmNetworks: [],
      assetMappings: [],
      isUnlocked: async () => true,
      resolveConfidentialIdentity: async () => destination.recipient,
      getActiveAccount: () => ({
        network: 'mainnet',
        walletId,
        accountId,
        refundAddresses: [refundAddress, currentShieldedAddress],
        shieldedRefundAddressHistory: [oldShieldedAddress, currentShieldedAddress]
      })
    }
    const coordinator = new NativeZecIntentsSwapCoordinator(options)
    const lockedCoordinator = new NativeZecIntentsSwapCoordinator({
      ...options,
      isUnlocked: async () => false
    })
    const spend = {
      walletId,
      accountId,
      transactionId: 'transaction-one',
      binding: quoteBinding,
      to: depositAddress,
      amount: '1.25',
      fundingSource: 'shielded'
    }
    const rotatedQuote = await coordinator.get('quote-rotated')
    await expect(
      readNativeZecIntentsSwapStatus(rotatedQuote.quoteBinding, {
        network: 'mainnet',
        walletId,
        accountId: 'other-account'
      })
    ).rejects.toThrow('status quote binding changed')
    const rotatedSpend = {
      ...spend,
      transactionId: 'transaction-rotated',
      binding: structuredClone(rotatedQuote.quoteBinding)
    }
    const unrelatedCoordinator = new NativeZecIntentsSwapCoordinator({
      ...options,
      getActiveAccount: () => ({
        ...options.getActiveAccount(),
        shieldedRefundAddressHistory: []
      })
    })
    await expect(unrelatedCoordinator.claimSpend(rotatedSpend)).rejects.toThrow('not owned')
    for (const changedOrder of [
      { ...shieldedOrder, depositMemo: shieldedOrder.depositMemo.trim() },
      {
        ...shieldedOrder,
        viewer: { ...shieldedOrder.viewer, walletAddress: depositAddress }
      }
    ]) {
      await expect(
        coordinator.claimSpend({
          ...rotatedSpend,
          binding: { ...rotatedSpend.binding, oneClickOrder: changedOrder }
        })
      ).rejects.toThrow('quote changed')
    }
    await expect(coordinator.claimSpend(rotatedSpend)).resolves.toBe(expiresAt)
    await expect(coordinator.claimSpend({ ...spend, to: refundAddress })).rejects.toThrow()
    await expect(lockedCoordinator.get(quoteId)).rejects.toThrow('Wallet is locked')
    await expect(lockedCoordinator.claimSpend(spend)).rejects.toThrow('Wallet is locked')
    await expect(
      coordinator.claimSpend({ ...spend, fundingSource: 'transparent' })
    ).rejects.toThrow()
    await expect(
      coordinator.claimSpend({
        ...spend,
        binding: { ...quoteBinding, recipient: refundAddress }
      })
    ).rejects.toThrow()
    expect(await coordinator.claimSpend(spend)).toBe(expiresAt)
    expect(await coordinator.claimSpend(spend)).toBe(expiresAt)
    expect(values.get(`native_zec_intents_swap:${quoteId}`).claimedTransactionId).toBe(
      'transaction-one'
    )
    expect(await coordinator.cancel(quoteId)).toBe(false)
    expect(await coordinator.cancel('quote-two')).toBe(true)
    expect(values.get('native_zec_intents_swap:index')).toEqual([quoteId, 'quote-three'])
    const confidentialSpend = {
      ...spend,
      transactionId: 'transaction-three',
      binding: values.get('native_zec_intents_swap:quote-three').quoteBinding,
      fundingSource: 'transparent'
    }
    await expect(
      coordinator.claimSpend({ ...confidentialSpend, fundingSource: 'shielded' })
    ).rejects.toThrow()
    await expect(
      coordinator.claimSpend({
        ...confidentialSpend,
        binding: { ...confidentialSpend.binding, recipientType: 'DESTINATION_CHAIN' }
      })
    ).rejects.toThrow()
    const reorderedBinding = Object.fromEntries(Object.entries(confidentialSpend.binding).reverse())
    await expect(
      coordinator.claimSpend({
        ...confidentialSpend,
        binding: { ...reorderedBinding, minAmountOut: '899' }
      })
    ).rejects.toThrow()
    expect(await coordinator.claimSpend({ ...confidentialSpend, binding: reorderedBinding })).toBe(
      expiresAt
    )
    expect(await coordinator.claimSpend(confidentialSpend)).toBe(expiresAt)
    await expect(
      new NativeZecIntentsSwapCoordinator(options).claimSpend({
        ...spend,
        transactionId: 'transaction-two'
      })
    ).rejects.toThrow()
    const expiredAt = Date.now() - 26 * 60 * 60_000
    for (const id of [quoteId, 'quote-three']) {
      const key = `native_zec_intents_swap:${id}`
      const stored = values.get(key)
      values.set(key, {
        ...stored,
        expiresAt: expiredAt,
        quoteBinding: { ...stored.quoteBinding, deadline: expiredAt }
      })
    }
    const newRequest = {
      network: 'mainnet',
      walletId,
      accountId,
      amountZats: '1',
      destination,
      refundAddress,
      slippageBps: 50
    }
    await expect(coordinator.prepare(newRequest)).rejects.toThrow('Native ZEC asset is unavailable')
    expect(values.has(`native_zec_intents_swap:${quoteId}`)).toBe(false)
    expect(values.has('native_zec_intents_swap:quote-three')).toBe(true)
    const terminalBinding = values.get('native_zec_intents_swap:quote-three').quoteBinding
    await expect(
      markNativeZecIntentsSwapTerminal(terminalBinding, 'transaction-two', 'FAILED')
    ).rejects.toThrow('terminal status changed')
    await expect(
      markNativeZecIntentsSwapTerminal(
        { ...terminalBinding, minAmountOut: '899' },
        'transaction-three',
        'FAILED'
      )
    ).rejects.toThrow('terminal status changed')
    expect(values.get('native_zec_intents_swap:quote-three').terminalAt).toBeUndefined()
    await markNativeZecIntentsSwapTerminal(terminalBinding, 'transaction-three', 'FAILED')
    const settled = values.get('native_zec_intents_swap:quote-three')
    expect(settled).toMatchObject({
      claimedTransactionId: 'transaction-three',
      terminalStatus: 'FAILED',
      terminalAt: expect.any(Number)
    })
    await expect(
      markNativeZecIntentsSwapTerminal(terminalBinding, 'transaction-three', 'SUCCESS')
    ).rejects.toThrow('terminal status changed')
    values.set('native_zec_intents_swap:quote-three', { ...settled, terminalAt: expiredAt })
    await expect(coordinator.prepare(newRequest)).rejects.toThrow('Native ZEC asset is unavailable')
    expect(values.has('native_zec_intents_swap:quote-three')).toBe(false)
  } finally {
    globalThis.chrome = previousChrome
    if (previousLocks === undefined) delete globalThis.navigator.locks
    else Object.defineProperty(globalThis.navigator, 'locks', previousLocks)
  }
})

test('native ZEC conversion preserves exact zats', () => {
  expect(zatsToZec('125000001')).toBe('1.25000001')
  expect(zecToZats('1.25000001')).toBe('125000001')
  expect(() => zecToZats('1.000000001')).toThrow()
})

test('Confidential swap authorizes the reviewed Bonsai payment for the worker', async t => {
  const runtime = new BackgroundZcashWalletRuntime()
  const sourceAddress = bonsaiReceiver
  const depositAddress = `t1${'B'.repeat(33)}`
  const recipient = `0x${'1'.repeat(40)}`
  const review = {
    intent: 'payment',
    sourceAddress,
    feeZats: '10000',
    quoteId: 'a'.repeat(64),
    max: false
  }
  t.mock.method(runtime, 'resolveNu8PaymentSource', async (_walletId, _accountId, payment) => {
    expect(payment).toMatchObject({ fundingSource: 'bonsai', sourceAddress, to: depositAddress })
    return 2
  })
  const input = {
    walletId: 'wallet-one',
    accountId: 'account-one',
    txType: 'swap',
    send: { to: depositAddress, amount: '1', fundingSource: 'bonsai' },
    review,
    record: {
      network: 'mainnet',
      type: 'swap',
      to: recipient,
      from: sourceAddress,
      fromType: 'bonsai',
      depositAddress,
      amount: '1',
      fee: '0.0001',
      nu8: review,
      quoteBinding: {
        provider: 'near-intents',
        quoteHandle: 'native-quote',
        userAction: 'swap',
        recipientType: 'CONFIDENTIAL_INTENTS',
        fundingSource: 'bonsai',
        sourceAddress,
        refundTo: sourceAddress,
        isCrossChain: true,
        depositAddress,
        recipient
      }
    }
  }
  await expect(runtime.authorizeNu8Payment(input)).resolves.toMatchObject({
    execution: { kind: 'bonsai', receiverIndex: 2, sourceAddress, quoteId: review.quoteId }
  })
  await expect(runtime.authorizeNu8Payment({ ...input, marginalFeeZats: 5000 })).rejects.toThrow(
    'Invalid Bonsai payment fee review'
  )
})

test('native ZEC Confidential destination binds the internal ZEC asset and active account', async () => {
  const chainId = 'bip122:00040fe8ec8471911baa1db1266ea15d'
  const assetId = `${chainId}/slip44:133`
  const protocolAssetId = 'nep141:zec.omft.near'
  const refundAddress = `t1${'A'.repeat(33)}`
  const depositAddress = `t1${'B'.repeat(33)}`
  const shieldedRefundAddress = `u1${'q'.repeat(55)}`
  const shieldedDepositAddress = `t1${'C'.repeat(33)}`
  const ledgerTransparentDepositAddress = `t1${'E'.repeat(33)}`
  const ledgerShieldedDepositAddress = `t1${'F'.repeat(33)}`
  const nearDestination = {
    chainId: 'near:mainnet',
    assetId: 'near:mainnet/slip44:397',
    protocolAssetId: 'nep141:wrap.near'
  }
  const bonsaiDepositAddress = `t1${'G'.repeat(33)}`
  const shieldedViewer = {
    chainFamily: 'zcash',
    walletAddress: `t1${'D'.repeat(33)}`,
    signingMode: 'derived'
  }
  let recipient = '0x1111111111111111111111111111111111111111'
  const destination = { chainId, assetId, protocolAssetId }
  const values = new Map()
  const quoteRequests = []
  let activeAccountId = 'account-one'
  let switchDuringAuthorization = false
  let switchDuringIdentityResolution = false
  let identityResolutionCount = 0
  let hardwareViewer
  let bonsaiEnabled = true
  let bonsaiDepositMemo = true
  let catalogUnavailable = false
  let clockOffsetMs = 0
  const originalNow = Date.now
  const originalChrome = globalThis.chrome
  const originalFetch = globalThis.fetch
  const originalFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  const originalLocks = Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks')
  globalThis.chrome = {
    storage: {
      local: {
        get: async keys =>
          Object.fromEntries(
            (Array.isArray(keys) ? keys : [keys])
              .filter(key => values.has(key))
              .map(key => [key, structuredClone(values.get(key))])
          ),
        set: async entries => {
          for (const [key, value] of Object.entries(entries))
            values.set(key, structuredClone(value))
        },
        remove: async keys => {
          for (const key of Array.isArray(keys) ? keys : [keys]) values.delete(key)
        }
      }
    }
  }
  const heldLocks = new Set()
  Object.defineProperty(globalThis.navigator, 'locks', {
    configurable: true,
    value: {
      async request(name, operation) {
        assert(!heldLocks.has(name), `Recursive lock request: ${name}`)
        heldLocks.add(name)
        try {
          return await operation()
        } finally {
          heldLocks.delete(name)
        }
      }
    }
  })
  const api = new ConfidentialFundingApi(
    {},
    async () => {
      throw new Error('NEAR contract view is unavailable')
    },
    { send: 'send-token', swap: 'swap-token' }
  )
  Date.now = () => originalNow() + clockOffsetMs
  globalThis.fetch = async (url, init) => {
    if (url === 'https://api.rhea.finance/proxy/1click/quote') {
      const quoteRequest = JSON.parse(init.body)
      expect(quoteRequest).not.toHaveProperty('appFees')
      const fee = new Headers(init.headers).get('Authentication') === 'Bearer swap-token' ? 20 : 2
      quoteRequests.push(quoteRequest)
      const bonsaiRefund = quoteRequest.refundTo === bonsaiReceiver
      return Response.json({
        code: 0,
        data: {
          correlationId: 'quote-one',
          quoteRequest: { ...quoteRequest, appFees: [{ recipient: 'noir_swap.near', fee }] },
          quote: {
            amountIn: quoteRequest.amount,
            amountOut: quoteRequest.amount,
            minAmountOut: quoteRequest.amount,
            ...(!quoteRequest.dry && {
              depositAddress:
                quoteRequest.destinationAsset === nearDestination.protocolAssetId
                  ? `t1${(quoteRequest.userChainFamily === 'near' ? 'J' : 'H').repeat(33)}`
                  : bonsaiRefund
                    ? bonsaiDepositAddress
                    : quoteRequest.refundTo === shieldedRefundAddress
                      ? shieldedDepositAddress
                      : quoteRequest.amount === '200000000'
                        ? ledgerShieldedDepositAddress
                        : quoteRequest.amount === '300000000'
                          ? ledgerTransparentDepositAddress
                          : depositAddress,
              ...(!hardwareViewer &&
                (!bonsaiRefund || bonsaiDepositMemo) && { depositMemo: ' ref+id ' })
            }),
            deadline: quoteRequest.deadline
          }
        }
      })
    }
    if (url === ONE_CLICK_TOKEN_CATALOG_URL && catalogUnavailable)
      throw new TypeError('Failed to fetch')
    return Response.json([
      {
        assetId: protocolAssetId,
        blockchain: 'zec',
        decimals: 8,
        price: 1,
        priceUpdatedAt: new Date().toISOString(),
        symbol: 'ZEC'
      },
      {
        assetId: nearDestination.protocolAssetId,
        blockchain: 'near',
        contractAddress: 'wrap.near',
        decimals: 24,
        price: 1,
        priceUpdatedAt: new Date().toISOString(),
        symbol: 'wNEAR'
      }
    ])
  }
  try {
    const options = {
      network: 'mainnet',
      assets: {
        get: id => {
          if (id === assetId) return { metadata: { decimals: 8 } }
          if (id === nearDestination.assetId) return { metadata: { decimals: 24 } }
        }
      },
      evmNetworks: [],
      assetMappings: [{ assetId, protocolAssetId }],
      isUnlocked: async () => true,
      resolveOneClickViewer: async (_scope, address, refundSource) =>
        refundSource === 'shielded' || refundSource === 'bonsai'
          ? shieldedViewer
          : { chainFamily: 'zcash', walletAddress: address, signingMode: 'transparent' },
      getActiveAccount: async () => {
        await readWalletMetadata()
        return {
          network: 'mainnet',
          walletId: 'wallet-one',
          accountId: activeAccountId,
          refundAddresses: [refundAddress],
          shieldedRefundAddressHistory: [shieldedRefundAddress],
          ownsBonsaiReceiver: address =>
            bonsaiEnabled && [bonsaiReceiver, otherBonsaiReceiver].includes(address)
        }
      },
      resolveConfidentialIdentity: async () => {
        identityResolutionCount += 1
        if (switchDuringIdentityResolution && identityResolutionCount === 2)
          activeAccountId = 'account-two'
        return recipient
      },
      resolveHardwareConfidentialViewer: async () => hardwareViewer,
      authorizeConfidentialIdentity: async () => {
        if (switchDuringAuthorization) activeAccountId = 'account-two'
      },
      quoteConfidential: input =>
        api.quote({
          ...input,
          recipient: input.signerId,
          depositType: 'ORIGIN_CHAIN',
          refundType: 'ORIGIN_CHAIN',
          recipientType: 'CONFIDENTIAL_INTENTS',
          dry: false
        })
    }
    const coordinator = new NativeZecIntentsSwapCoordinator(options)
    const request = {
      network: 'mainnet',
      walletId: 'wallet-one',
      accountId: 'account-one',
      amountZats: '100000000',
      destination,
      refundAddress,
      fundingSource: 'transparent',
      recipientType: 'CONFIDENTIAL_INTENTS',
      requestId: 'explicit-zec-confidential-swap',
      userAction: 'swap',
      slippageBps: 50
    }
    switchDuringAuthorization = true
    await expect(coordinator.prepare(request)).rejects.toThrow(
      'Native ZEC Intents Swap account changed'
    )
    expect([...values.keys()].filter(key => key.startsWith('native_zec_intents_swap:'))).toEqual([])
    activeAccountId = 'account-one'
    switchDuringAuthorization = false
    switchDuringIdentityResolution = true
    identityResolutionCount = 0
    await expect(coordinator.prepare(request)).rejects.toThrow(
      'Native ZEC Intents Swap account changed'
    )
    expect([...values.keys()].filter(key => key.startsWith('native_zec_intents_swap:'))).toEqual([])
    activeAccountId = 'account-one'
    switchDuringIdentityResolution = false
    const review = await coordinator.prepare(request)
    expect(review.destination).toEqual({ ...destination, recipient })
    expect(review.quoteBinding).toMatchObject({
      destinationChain: destination.chainId,
      destinationAsset: protocolAssetId,
      recipient,
      recipientType: 'CONFIDENTIAL_INTENTS',
      userAction: 'swap',
      oneClickOrder: {
        depositAddress,
        depositMemo: ' ref+id ',
        viewer: { chainFamily: 'zcash', walletAddress: refundAddress, signingMode: 'transparent' }
      }
    })
    expect(values.get(`native_zec_intents_swap:${review.quoteId}`).schemaVersion).toBe(2)
    expect(await coordinator.get(review.quoteId)).toMatchObject({
      quoteBinding: review.quoteBinding,
      appFeeBps: 20
    })
    expect(await coordinator.prepare(request)).toMatchObject({
      quoteId: review.quoteId,
      depositAddress: review.depositAddress
    })
    switchDuringIdentityResolution = true
    identityResolutionCount = 1
    await expect(coordinator.prepare(request)).rejects.toThrow(
      'Native ZEC Intents Swap account changed'
    )
    activeAccountId = 'account-one'
    switchDuringIdentityResolution = false
    await expect(coordinator.prepare({ ...request, userAction: undefined })).rejects.toThrow(
      'request ID was reused with different details'
    )
    await expect(
      coordinator.prepare({
        ...request,
        recipientType: 'DESTINATION_CHAIN',
        fundingSource: undefined,
        userAction: undefined,
        destination: { ...destination, recipient: refundAddress }
      })
    ).rejects.toThrow('Native ZEC Intents destination is invalid')
    const shieldedReview = await coordinator.prepare({
      ...request,
      refundAddress: shieldedRefundAddress,
      fundingSource: 'shielded',
      requestId: 'shielded-zec-confidential-swap'
    })
    const transparentQuote = quoteRequests.find(
      quote => !quote.dry && quote.refundTo === refundAddress
    )
    expect(transparentQuote).toMatchObject({
      referral: 'noir_swap',
      user: refundAddress,
      userChainFamily: 'zcash'
    })
    expect(
      quoteRequests.find(quote => !quote.dry && quote.refundTo === shieldedRefundAddress)
    ).toMatchObject({
      referral: 'noir_swap',
      refundType: 'ORIGIN_CHAIN',
      refundTo: shieldedRefundAddress,
      user: shieldedViewer.walletAddress,
      userChainFamily: 'zcash'
    })
    expect((await coordinator.get(shieldedReview.quoteId)).quoteBinding).toMatchObject({
      refundTo: shieldedRefundAddress,
      oneClickOrder: {
        depositAddress: shieldedDepositAddress,
        depositMemo: ' ref+id ',
        viewer: shieldedViewer
      }
    })
    const bonsaiRequest = {
      ...request,
      fundingSource: 'bonsai',
      sourceAddress: bonsaiReceiver,
      refundAddress: bonsaiReceiver,
      requestId: 'bonsai-zec-confidential-swap'
    }
    await expect(coordinator.prepare(bonsaiRequest)).rejects.toThrow(
      'Bonsai deposit is unsupported'
    )
    bonsaiDepositMemo = false
    await expect(coordinator.prepare({ ...bonsaiRequest, refundAddress })).rejects.toThrow(
      'route is invalid'
    )
    hardwareViewer = { chainFamily: 'evm', walletAddress: recipient, signingMode: 'public' }
    await expect(coordinator.prepare(bonsaiRequest)).rejects.toThrow('require a software wallet')
    hardwareViewer = undefined
    const bonsaiReview = await coordinator.prepare(bonsaiRequest)
    expect(quoteRequests.at(-1)).toMatchObject({
      refundType: 'ORIGIN_CHAIN',
      refundTo: bonsaiReceiver,
      user: shieldedViewer.walletAddress,
      userChainFamily: 'zcash'
    })
    expect(bonsaiReview.quoteBinding).toMatchObject({
      sourceAddress: bonsaiReceiver,
      refundTo: bonsaiReceiver,
      oneClickOrder: { depositAddress: bonsaiDepositAddress, viewer: shieldedViewer }
    })
    await expect(
      coordinator.prepare({
        ...bonsaiRequest,
        sourceAddress: otherBonsaiReceiver,
        refundAddress: otherBonsaiReceiver
      })
    ).rejects.toThrow('request ID was reused with different details')
    const restored = new NativeZecIntentsSwapCoordinator(options)
    const { quoteBinding } = await restored.get(bonsaiReview.quoteId)
    const bonsaiSpend = {
      walletId: request.walletId,
      accountId: request.accountId,
      transactionId: 'bonsai-transaction',
      binding: quoteBinding,
      to: bonsaiDepositAddress,
      amount: '1',
      fundingSource: 'bonsai',
      sourceAddress: bonsaiReceiver
    }
    await expect(
      restored.claimSpend({ ...bonsaiSpend, sourceAddress: otherBonsaiReceiver })
    ).rejects.toThrow('quote changed or was already submitted')
    bonsaiEnabled = false
    await expect(restored.claimSpend(bonsaiSpend)).rejects.toThrow('Bonsai source is unavailable')
    bonsaiEnabled = true
    expect(await restored.claimSpend(bonsaiSpend)).toBe(bonsaiReview.expiresAt)
    bonsaiEnabled = false
    expect(readNativeZecIntentsStatusViewer(quoteBinding, 'mainnet')).toEqual(shieldedViewer)
    expect(() =>
      readNativeZecIntentsStatusViewer(
        { ...quoteBinding, refundTo: otherBonsaiReceiver },
        'mainnet'
      )
    ).toThrow('Native ZEC 1Click order binding is invalid')
    expect((await restored.get(bonsaiReview.quoteId)).quoteBinding).toEqual(quoteBinding)
    await markNativeZecIntentsSwapTerminal(quoteBinding, bonsaiSpend.transactionId, 'REFUNDED')
    expect(values.get(`native_zec_intents_swap:${bonsaiReview.quoteId}`).terminalStatus).toBe(
      'REFUNDED'
    )
    const interrupted = new NativeZecIntentsSwapCoordinator({
      ...options,
      resolveConfidentialIdentity: async () => {
        expect(await coordinator.cancel(review.quoteId)).toBe(true)
        return recipient
      }
    })
    await expect(
      interrupted.claimSpend({
        walletId: request.walletId,
        accountId: request.accountId,
        transactionId: 'cancelled-during-claim',
        binding: review.quoteBinding,
        to: review.depositAddress,
        amount: review.amountZec,
        fundingSource: request.fundingSource
      })
    ).rejects.toThrow('quote changed or was already submitted')
    await expect(coordinator.get(review.quoteId)).rejects.toThrow('quote is unavailable')
    clockOffsetMs = 61_000
    catalogUnavailable = true
    await expect(coordinator.prepare(request)).rejects.toThrow('Failed to fetch')
    await coordinator.prepare({ ...request, userAction: undefined })
    expect(quoteRequests.at(-1)).toMatchObject({
      dry: false,
      referral: 'noir_receive'
    })
    const priorReview = await coordinator.prepare({ ...request, userAction: undefined })
    expect(await coordinator.cancel(priorReview.quoteId)).toBe(true)

    clockOffsetMs += 61_000
    catalogUnavailable = false
    hardwareViewer = { chainFamily: 'evm', walletAddress: recipient, signingMode: 'public' }
    switchDuringAuthorization = true
    const hardwareReview = await coordinator.prepare(request)
    expect(quoteRequests.at(-1)).toMatchObject({
      refundTo: refundAddress,
      recipient,
      user: recipient,
      userChainFamily: 'evm'
    })
    expect(
      (await coordinator.get(hardwareReview.quoteId)).quoteBinding.oneClickOrder.viewer
    ).toEqual(hardwareViewer)
    const ledgerShieldReview = await coordinator.prepare({
      ...request,
      amountZats: '300000000',
      requestId: undefined,
      userAction: undefined
    })
    expect(quoteRequests.at(-1)).toMatchObject({
      referral: 'noir_receive',
      recipient,
      refundTo: refundAddress,
      user: recipient,
      userChainFamily: 'evm'
    })
    const ledgerShieldBinding = (await coordinator.get(ledgerShieldReview.quoteId)).quoteBinding
    expect(readNativeZecIntentsStatusViewer(ledgerShieldBinding, 'mainnet')).toEqual(hardwareViewer)
    expect(
      await coordinator.claimSpend({
        walletId: request.walletId,
        accountId: request.accountId,
        transactionId: 'ledger-shield-deposit',
        binding: ledgerShieldBinding,
        to: ledgerTransparentDepositAddress,
        amount: '3',
        fundingSource: 'transparent'
      })
    ).toBe(ledgerShieldReview.expiresAt)
    const ledgerShieldedReview = await coordinator.prepare({
      ...request,
      amountZats: '200000000',
      fundingSource: 'shielded',
      requestId: 'ledger-shielded-zec-confidential-swap'
    })
    const ledgerShieldedBinding = (await coordinator.get(ledgerShieldedReview.quoteId)).quoteBinding
    expect(ledgerShieldedBinding).toMatchObject({
      fundingSource: 'shielded',
      refundTo: refundAddress,
      oneClickOrder: { depositAddress: ledgerShieldedDepositAddress, viewer: hardwareViewer }
    })
    expect(readNativeZecIntentsStatusViewer(ledgerShieldedBinding, 'mainnet')).toEqual(
      hardwareViewer
    )
    const spend = {
      walletId: request.walletId,
      accountId: request.accountId,
      transactionId: 'ledger-shielded-transaction',
      binding: ledgerShieldedBinding,
      to: ledgerShieldedDepositAddress,
      amount: '2',
      fundingSource: 'shielded'
    }
    await expect(
      coordinator.claimSpend({ ...spend, fundingSource: 'transparent' })
    ).rejects.toThrow('quote changed or was already submitted')
    expect(await coordinator.claimSpend(spend)).toBe(ledgerShieldedReview.expiresAt)

    const nearRequest = {
      ...request,
      destination: nearDestination,
      fundingSource: 'shielded',
      requestId: undefined
    }
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = []
    await expect(coordinator.prepare(nearRequest)).rejects.toThrow('asset catalog changed')
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
    for (const owner of [
      hardwareViewer,
      { ...hardwareViewer, chainFamily: 'near', walletAddress: 'alice.near' }
    ]) {
      hardwareViewer = owner
      recipient = owner.walletAddress
      const nearReview = await coordinator.prepare(nearRequest)
      expect(quoteRequests.at(-1)).toMatchObject({
        destinationAsset: nearDestination.protocolAssetId,
        recipient: owner.walletAddress,
        recipientType: 'CONFIDENTIAL_INTENTS',
        user: owner.walletAddress,
        userChainFamily: owner.chainFamily
      })
      const persisted = await coordinator.get(nearReview.quoteId)
      expect(readNativeZecIntentsStatusViewer(persisted.quoteBinding, 'mainnet')).toEqual(owner)
      expect(persisted.destination).toEqual({ ...nearDestination, recipient: owner.walletAddress })
    }

    const storedKey = `native_zec_intents_swap:${hardwareReview.quoteId}`
    values.get(storedKey).quoteBinding.oneClickOrder.viewer = {
      ...hardwareViewer,
      walletAddress: `0x${'2'.repeat(40)}`
    }
    await expect(coordinator.get(hardwareReview.quoteId)).rejects.toThrow(
      'Native ZEC 1Click order binding is invalid'
    )
  } finally {
    Date.now = originalNow
    globalThis.chrome = originalChrome
    globalThis.fetch = originalFetch
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = originalFlags
    if (originalLocks === undefined) delete globalThis.navigator.locks
    else Object.defineProperty(globalThis.navigator, 'locks', originalLocks)
  }
})

test('1Click ZEC deposits keep a deadline without a native Intents quote handle', () => {
  const depositAddress = `t1${'B'.repeat(33)}`
  const refundTo = `t1${'A'.repeat(33)}`
  const deadline = Date.now() + 60_000
  const binding = {
    provider: 'near-intents',
    depositAddress,
    refundTo,
    deadline,
    oneClickOrder: { depositAddress }
  }
  assert.equal(isNativeZecIntentsSwapBinding(binding), false)
  assert.equal(readNearIntentsZcashDepositDeadline(binding, depositAddress), deadline)
  assert.equal(isNativeZecIntentsSwapBinding({ ...binding, quoteHandle: 'quote-one' }), true)
  assert.throws(
    () =>
      readNearIntentsZcashDepositDeadline({ ...binding, quoteHandle: 'quote-one' }, depositAddress),
    /quote changed/
  )
  assert.throws(() => readNearIntentsZcashDepositDeadline(binding, refundTo), /quote changed/)
})

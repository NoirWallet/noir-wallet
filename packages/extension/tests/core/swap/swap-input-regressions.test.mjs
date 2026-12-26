import assert from 'node:assert/strict'
import { test } from 'node:test'
import { calculateSwapPriceImpact } from '../../../src/popup/services/swap-estimate.ts'
import {
  buildLiveSwapQuoteRequest,
  canEnableOrdinarySwapReceiveNetwork,
  createSwapQuoteRefreshTarget,
  isOrdinarySwapDestinationEnabled,
  isSwapQuoteRefreshReady,
  resolveManagedSwapRecipient,
  resolveOrdinarySwapRecipientNotice,
  resolveSwapRecipientChainId,
  resolveSwapReviewAction,
  shouldBuildOrdinaryLiveSwapQuote,
  nearNativeSwapSpendableRaw,
  nearNativeSwapShortageMessage,
  isOrdinaryZcashSwapAmountInsufficient
} from '../../../src/popup/services/swap-page-model.ts'
import { resolveZcashTransferAvailability } from '../../../src/popup/services/transfer-availability.ts'
import {
  canReverseSwapPair,
  isSwapAssetOnEnabledChain,
  isSameSwapTokenRouteIdentity,
  loadReversedSwapPair
} from '../../../src/popup/services/swap-catalog-loading.ts'

const zec = {
  assetId: 'nep141:zec.omft.near',
  rheaChainId: 'zcash',
  rheaAddress: 'zec',
  blockchain: 'zec',
  decimals: 8,
  isNative: true
}
const usdc = {
  assetId: 'nep141:arb-0xaf88d065e77c8cc2239327c5edb3a432268e5831.omft.near',
  rheaChainId: '42161',
  rheaAddress: '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
  contractAddress: '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
  blockchain: 'arb',
  decimals: 6,
  isNative: false
}

test('continues Swap review only when the refreshed quote matches the amount and account', () => {
  const input = {
    tokenIn: zec,
    tokenOut: usdc,
    amountIn: '0.5',
    slippage: 1,
    refundAddress: 'sender',
    recipientAddress: 'recipient',
    blocked: false
  }
  const request = buildLiveSwapQuoteRequest(input)
  const target = createSwapQuoteRefreshTarget(request)
  const otherAmount = buildLiveSwapQuoteRequest({ ...input, amountIn: '1' })
  const otherAccount = buildLiveSwapQuoteRequest({ ...input, refundAddress: 'other-account' })

  assert.equal(isSwapQuoteRefreshReady(target, request, request.key), true)
  assert.equal(isSwapQuoteRefreshReady(target, request, otherAmount.key), false)
  assert.equal(isSwapQuoteRefreshReady(target, otherAmount, otherAmount.key), false)
  assert.equal(isSwapQuoteRefreshReady(target, otherAccount, otherAccount.key), false)
})

const zcashChain = {
  id: 'bip122:00040fe8ec8471911baa1db1266ea15d',
  family: 'zcash',
  network: { kind: 'mainnet' }
}
const arbitrumChain = { id: 'eip155:42161', family: 'evm', network: { kind: 'mainnet' } }
const bnbChain = { id: 'eip155:56', family: 'evm', network: { kind: 'mainnet' } }

test('only the current destination account can restore a managed recipient and allow reversal', () => {
  const publicAddress = `0x${'a'.repeat(40)}`
  const privateAddress = `0x${'b'.repeat(40)}`
  const input = { walletAddress: publicAddress, privateAddress, isEvm: true }
  assert.equal(
    resolveManagedSwapRecipient({ ...input, address: publicAddress.toUpperCase() }),
    'main'
  )
  assert.equal(resolveManagedSwapRecipient({ ...input, address: privateAddress }), 'private')
  assert.equal(resolveManagedSwapRecipient({ ...input, address: `0x${'c'.repeat(40)}` }), null)
  assert.equal(resolveManagedSwapRecipient({ ...input, address: '' }), null)
  const zcash = { zcashAddresses: { shielded: 'u1own', transparent: 't1own' }, isEvm: false }
  assert.equal(resolveManagedSwapRecipient({ ...zcash, address: 't1own' }), 'transparent')
  assert.equal(resolveManagedSwapRecipient({ ...zcash, address: 'u1own' }), 'shielded')
  assert.equal(resolveManagedSwapRecipient({ ...zcash, address: 'U1OWN' }), null)
  assert.equal(
    resolveManagedSwapRecipient({
      address: 'Alice.near',
      walletAddress: 'alice.near',
      isEvm: false
    }),
    null
  )
})

test('recipient books follow the destination chain even without a current account receive target', () => {
  assert.equal(resolveSwapRecipientChainId(usdc, 'mainnet'), arbitrumChain.id)
  assert.equal(resolveSwapRecipientChainId(zec, 'mainnet'), zcashChain.id)
  assert.equal(resolveSwapRecipientChainId(null, 'mainnet'), null)
  assert.equal(resolveSwapRecipientChainId({ rheaChainId: 'unsupported' }, 'mainnet'), null)
})

test('ordinary Swap destinations stay on enabled receive networks and explain a missing recipient', () => {
  assert.equal(isOrdinarySwapDestinationEnabled(usdc, [arbitrumChain], 'mainnet'), true)
  assert.equal(isOrdinarySwapDestinationEnabled(usdc, [zcashChain], 'mainnet'), false)
  assert.equal(
    resolveOrdinarySwapRecipientNotice({
      tokenOut: usdc,
      recipientAddress: '',
      destinationLoading: false,
      selectionReady: true,
      network: 'mainnet'
    }),
    'cannotReceive'
  )
  assert.equal(
    resolveOrdinarySwapRecipientNotice({
      tokenOut: usdc,
      recipientAddress: '',
      destinationLoading: false,
      selectionReady: true,
      network: 'mainnet',
      receiveTargetsReady: false
    }),
    null
  )
  assert.equal(
    resolveOrdinarySwapRecipientNotice({
      tokenOut: { ...usdc, rheaChainId: 'unsupported' },
      recipientAddress: '',
      destinationLoading: false,
      selectionReady: true,
      network: 'mainnet'
    }),
    'networkUnavailable'
  )
  assert.equal(
    canEnableOrdinarySwapReceiveNetwork({
      tokenOut: usdc,
      enabledChains: [zcashChain],
      bonsai: true,
      walletId: 'wallet',
      accountId: 'account',
      network: 'mainnet'
    }),
    true
  )
  assert.equal(
    canEnableOrdinarySwapReceiveNetwork({
      tokenOut: usdc,
      enabledChains: [arbitrumChain],
      bonsai: true,
      walletId: 'wallet',
      accountId: 'account',
      network: 'mainnet'
    }),
    false
  )
})

test('NEAR unavailable settlement does not build a live Swap quote', () => {
  assert.equal(shouldBuildOrdinaryLiveSwapQuote({ kind: 'unavailable' }), false)
  assert.equal(shouldBuildOrdinaryLiveSwapQuote({ kind: 'direct-wrap' }), false)
  assert.equal(shouldBuildOrdinaryLiveSwapQuote({ kind: 'rhea' }), true)
  assert.equal(shouldBuildOrdinaryLiveSwapQuote(null), true)
})

test('ZEC swap amounts above the fee-adjusted spendable balance are insufficient', () => {
  const availability = resolveZcashTransferAvailability({
    availableBalance: '1',
    selectedFeeZats: 20_000,
    standardFeeZats: 10_000,
    feeAlreadyReservedZats: 0
  })
  assert.equal(availability.amount, '0.9998')
  assert.equal(
    isOrdinaryZcashSwapAmountInsufficient({
      amount: '1',
      available: '1',
      pending: '0',
      spendable: availability.amount
    }),
    true
  )
  assert.equal(
    isOrdinaryZcashSwapAmountInsufficient({
      amount: '0.9998',
      available: '1',
      pending: '0',
      spendable: availability.amount
    }),
    false
  )
})

test('native NEAR hold reduces spendable Max and reports the shortage', () => {
  assert.equal(nearNativeSwapSpendableRaw('1000', '200'), '800')
  assert.equal(nearNativeSwapSpendableRaw('1000', '1000'), '0')
  assert.equal(
    nearNativeSwapShortageMessage({
      availableRaw: '1000',
      amountRaw: '900',
      holdRaw: '200'
    }) !== null,
    true
  )
  assert.equal(
    nearNativeSwapShortageMessage({
      availableRaw: '1000',
      amountRaw: '700',
      holdRaw: '200'
    }),
    null
  )
})

test('Gas Station review can confirm from an estimate without a prepared transfer', () => {
  assert.equal(
    resolveSwapReviewAction({
      isZecSource: false,
      hasDepositAddress: false,
      hasSigningReview: false,
      hasPreparedTransfer: false,
      stationEstimateReady: true
    }),
    'wallet-transfer'
  )
  assert.equal(
    resolveSwapReviewAction({
      isZecSource: false,
      hasDepositAddress: false,
      hasSigningReview: false,
      hasPreparedTransfer: false,
      stationEstimateReady: false
    }),
    'unavailable'
  )
})

test('reports a positive price impact when the quoted output loses market value', () => {
  const input = { amountIn: '3.83', amountOut: '4483.3', tokenInPrice: 1200, tokenOutPrice: 1 }
  assert.ok(Math.abs(calculateSwapPriceImpact(input) - 2.4521322889469103) < 1e-10)
})

test('reversal loads the supported destination as a source before changing the pair', async () => {
  assert.equal(canReverseSwapPair(usdc, zec, [zcashChain, arbitrumChain]), true)
  assert.equal(canReverseSwapPair(usdc, zec, [arbitrumChain]), false)
  const bnb = {
    assetId: 'nep141:bnb.omdep.near',
    rheaChainId: '56',
    rheaAddress: 'bnb',
    blockchain: 'bsc',
    decimals: 18,
    isNative: true
  }
  assert.equal(canReverseSwapPair(usdc, bnb, [arbitrumChain, bnbChain]), true)
  assert.equal(canReverseSwapPair(usdc, bnb, [arbitrumChain]), false)
  assert.equal(isSwapAssetOnEnabledChain(bnb.assetId, [bnbChain]), true)
  assert.equal(
    isSwapAssetOnEnabledChain('nep141:bnb-0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d.omdep.near', [
      bnbChain
    ]),
    true
  )
  const sourceZec = { ...zec, direction: 'source' }
  const destinationUsdc = { ...usdc, direction: 'destination' }
  const input = {
    tokenIn: usdc,
    tokenOut: zec,
    isCancelled: () => false,
    loadSources: async () => [sourceZec],
    loadDestinations: async () => [destinationUsdc]
  }
  assert.deepEqual(await loadReversedSwapPair(input), {
    tokenIn: sourceZec,
    tokenOut: destinationUsdc
  })
  assert.deepEqual(
    await loadReversedSwapPair({
      ...input,
      tokenOut: { ...zec, rheaAddress: zec.assetId }
    }),
    { tokenIn: sourceZec, tokenOut: destinationUsdc }
  )
  await assert.rejects(
    loadReversedSwapPair({
      ...input,
      tokenOut: { ...zec, rheaAddress: zec.assetId, isNative: false }
    }),
    /reverse direction/
  )
  assert.equal(await loadReversedSwapPair({ ...input, isCancelled: () => true }), null)
  assert.deepEqual(await loadReversedSwapPair({ ...input, loadSources: async () => [] }), {
    tokenIn: zec,
    tokenOut: destinationUsdc
  })
  await assert.rejects(
    loadReversedSwapPair({
      ...input,
      loadSources: async () => [{ ...sourceZec, rheaAddress: 'different-zec' }]
    }),
    /reverse direction/
  )
})

test('catalog metadata refresh does not cancel reversal of the same route', () => {
  const current = {
    ...usdc,
    rheaAddress: '0xaf88d065e77c8cc2239327c5edb3a432268e5831',
    decimals: 6,
    isNative: false
  }
  assert.equal(isSameSwapTokenRouteIdentity(current, { ...current, icon: 'new-icon' }), true)
  assert.equal(
    isSameSwapTokenRouteIdentity(current, {
      ...current,
      rheaAddress: '0x0000000000000000000000000000000000000001'
    }),
    false
  )
})

test('reversal preserves a wallet ERC20 on either side when the directory omits it', async () => {
  const custom = {
    assetId: 'eip155:1/erc20:0x1111111111111111111111111111111111111111',
    rheaChainId: '1',
    rheaAddress: '0x1111111111111111111111111111111111111111',
    contractAddress: '0x1111111111111111111111111111111111111111',
    blockchain: 'eth',
    decimals: 18,
    isNative: false
  }
  const reverseSource = {
    ...usdc,
    assetId: 'eip155:42161/erc20:0xaf88d065e77c8cc2239327c5edb3a432268e5831',
    direction: 'source'
  }
  assert.deepEqual(
    await loadReversedSwapPair({
      tokenIn: custom,
      tokenOut: usdc,
      isCancelled: () => false,
      loadSources: async () => [reverseSource],
      loadDestinations: async () => []
    }),
    { tokenIn: reverseSource, tokenOut: custom }
  )
  assert.deepEqual(
    await loadReversedSwapPair({
      tokenIn: usdc,
      tokenOut: custom,
      isCancelled: () => false,
      loadSources: async () => [],
      loadDestinations: async () => [{ ...usdc, direction: 'destination' }]
    }),
    { tokenIn: custom, tokenOut: { ...usdc, direction: 'destination' } }
  )
})

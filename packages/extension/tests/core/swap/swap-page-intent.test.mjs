import assert from 'node:assert/strict'
import { test } from 'node:test'

import {
  resolvePrivateSwapRequested,
  resolveSwapQuotePurpose,
  resolveSwapRouteIntent
} from '../../../src/popup/pages/swap/utils/swap-page-intent.ts'

const runtime = { shieldSwapSelected: false, sourceMode: 'main' }

function intent(search, options = {}) {
  return resolveSwapRouteIntent({
    pathname: options.pathname ?? '/swap',
    searchParams: new URLSearchParams(search),
    crossChainSend: options.crossChainSend ?? null
  })
}

test('an empty swap route is an ordinary wallet swap', () => {
  const route = intent('')
  assert.equal(route.kind, 'wallet-swap')
  assert.equal(route.ordinarySwapRequested, true)
  assert.equal(route.lockedAssetFlowRequested, false)
  assert.equal(resolveSwapQuotePurpose(route, 'main', runtime), 'wallet-swap')
})

test('shield balance domain stays an ordinary swap and selects the shield route', () => {
  const route = intent('balanceDomain=shield&shieldZecSource=native')
  assert.equal(route.kind, 'shield-swap')
  assert.equal(route.ordinarySwapRequested, true)
  assert.equal(route.initialShieldSelected, true)
  assert.equal(route.initialShieldZecSource, 'native-shielded')
  assert.equal(route.shieldZecSourceExplicit, true)
  assert.equal(route.legacyShieldSwapRequested, false)
  assert.equal(resolveSwapQuotePurpose(route, 'main', runtime), 'wallet-swap')
})

test('a shield link without a zec source is the legacy shield route', () => {
  const route = intent('balanceDomain=shield&fundingSource=shielded')
  assert.equal(route.legacyShieldSwapRequested, true)
  assert.equal(route.initialFundingSource, 'shielded')
  assert.equal(route.initialShieldZecSource, 'intents')
})

test('quote purpose follows withdraw, public privacy, private transfer, then funding', () => {
  const withdraw = intent('crossChainWithdraw=1&publicPrivacySend=1&privateTransfer=1')
  assert.equal(withdraw.kind, 'cross-chain-withdraw')
  assert.equal(withdraw.privateTransferRequested, true)
  assert.equal(withdraw.publicPrivacySendRequested, true)
  assert.equal(resolveSwapQuotePurpose(withdraw, 'private', runtime), 'private-cross-chain-withdraw')

  const privacySend = intent('publicPrivacySend=1&privateTransfer=1')
  assert.equal(privacySend.kind, 'public-private-send')
  assert.equal(resolveSwapQuotePurpose(privacySend, 'main', runtime), 'public-private-send')

  const transfer = intent('privateTransfer=1&recipient=addr&amount=2')
  assert.equal(transfer.kind, 'private-transfer')
  assert.equal(transfer.privateTransferRecipient, 'addr')
  assert.equal(transfer.privateTransferAmount, '2')
  assert.equal(resolveSwapQuotePurpose(transfer, 'private', runtime), 'private-transfer')

  const funding = intent(
    'privateDestination=1&destinationChain=near&privateFundingRequestId=req-1&minimumOutputRaw=10'
  )
  assert.equal(funding.kind, 'confidential-funding')
  assert.equal(funding.isPrivateFunding, true)
  assert.equal(funding.ordinarySwapRequested, false)
  assert.equal(resolveSwapQuotePurpose(funding, 'main', runtime), 'confidential-funding')

  const move = intent('privateDestination=1&destinationChain=1')
  assert.equal(move.kind, 'confidential-funding')
  assert.equal(resolveSwapQuotePurpose(move, 'main', runtime), 'public-private-move')
  assert.equal(intent('privateDestination=1&destinationChain=near-test').isPrivateFunding, false)
})

test('balance transfer labels follow the locked flow direction', () => {
  const withdraw = intent('privateTransfer=1&balanceTransfer=1&destinationChain=near')
  assert.equal(withdraw.privateBalanceTransferRequested, true)
  assert.equal(withdraw.nearBalanceWithdrawRequested, true)
  assert.equal(withdraw.balanceAction, 'Withdraw')
  assert.equal(withdraw.isTransferAnalyticsFlow, true)
  assert.equal(withdraw.transferAnalyticsKind, 'private-transfer')

  const deposit = intent('privateDestination=1&destinationChain=137&balanceTransfer=1')
  assert.equal(deposit.balanceAction, 'Deposit')
  assert.equal(deposit.nearBalanceWithdrawRequested, false)
  assert.equal(intent('balanceTransfer=1').privateBalanceTransferRequested, false)
})

test('cross-chain send ignores swap query params and follows the execution mode', () => {
  const route = intent('publicPrivacySend=1&source=zec&sourceMode=private', {
    crossChainSend: {
      sourceAssetId: 'eip155:1/slip44:60',
      destinationAssetId: null,
      destinationChainId: 'eip155:137',
      recipient: '0xabc',
      amount: '1.5'
    }
  })
  assert.equal(route.kind, 'cross-chain-send')
  assert.equal(route.publicPrivacySendRequested, false)
  assert.equal(route.requestedSourceAssetId, 'eip155:1/slip44:60')
  assert.equal(route.requestedSendDestinationChainId, 'eip155:137')
  assert.equal(route.requestedCrossChainRecipient, '0xabc')
  assert.equal(route.requestedCrossChainAmount, '1.5')
  assert.equal(route.requestedCrossChainSourceMode, null)
  assert.equal(route.transferAnalyticsKind, 'transfer')
  assert.equal(resolveSwapQuotePurpose(route, 'main', runtime), 'public-cross-chain-send')
  assert.equal(resolveSwapQuotePurpose(route, 'private', runtime), 'private-cross-chain-send')
})

test('private swap purpose requires a private execution mode on an ordinary route', () => {
  const route = intent('balanceDomain=private&maximum=1&fundingSource=transparent')
  assert.equal(route.kind, 'wallet-swap')
  assert.equal(route.maximumRequested, true)
  assert.equal(route.initialFundingSource, 'transparent')
  assert.equal(
    resolvePrivateSwapRequested(route, { shieldSwapSelected: false, sourceMode: 'private' }),
    true
  )
  assert.equal(
    resolveSwapQuotePurpose(route, 'private', { shieldSwapSelected: false, sourceMode: 'private' }),
    'private-swap'
  )
  assert.equal(
    resolveSwapQuotePurpose(route, 'main', { shieldSwapSelected: false, sourceMode: 'private' }),
    'wallet-swap'
  )
  assert.equal(
    resolvePrivateSwapRequested(route, { shieldSwapSelected: true, sourceMode: 'private' }),
    false
  )
})

test('quote purpose stays unset when no route owns the request', () => {
  const route = intent('')
  assert.equal(
    resolveSwapQuotePurpose(
      { ...route, ordinarySwapRequested: false },
      'main',
      runtime
    ),
    undefined
  )
})

test('shield-swap pathname selects shield before a wallet swap', () => {
  const route = intent('', { pathname: '/shield-swap' })
  assert.equal(route.kind, 'shield-swap')
  assert.equal(route.initialShieldSelected, true)
  assert.equal(route.shieldZecSourceExplicit, false)
})

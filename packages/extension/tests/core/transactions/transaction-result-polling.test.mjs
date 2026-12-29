import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  buildLiveSwapQuoteRequest,
  isSwapSourceAmountInsufficient,
  nearNativeSwapFeeBalanceRaw,
  nearNativeSwapShortageMessage,
  nearSwapWalletFeeRaw,
  resolveSwapExecutionSourceMode,
  resolveSwapStatusPollingProvider,
  resolveWalletSwapSourceAvailableRaw
} from '../../../src/popup/services/swap-page-model.ts'

test('compares Swap input with the active source availability', () => {
  const input = {
    isZecSource: false,
    amount: '0.9',
    amountRaw: '900',
    sourceAvailableRaw: '850',
    sourceSelected: true,
    zcashAvailable: '0'
  }
  expect(isSwapSourceAmountInsufficient(input)).toBe(true)
  expect(isSwapSourceAmountInsufficient({ ...input, sourceAvailableRaw: '900' })).toBe(false)
  expect(isSwapSourceAmountInsufficient({ ...input, sourceAvailableRaw: null })).toBe(true)
  expect(
    isSwapSourceAmountInsufficient({
      ...input,
      isZecSource: true,
      amount: '0.9',
      zcashAvailable: '0.8'
    })
  ).toBe(true)
  expect(
    isSwapSourceAmountInsufficient({
      ...input,
      amount: '0.148',
      amountRaw: '148',
      sourceAvailableRaw: '590',
      sourceSpendableRaw: '385'
    })
  ).toBe(false)
  expect(
    isSwapSourceAmountInsufficient({
      ...input,
      amount: '0.400',
      amountRaw: '400',
      sourceAvailableRaw: '590',
      sourceSpendableRaw: '385'
    })
  ).toBe(true)
})

test('reports native NEAR swap shortage with available and required amounts', () => {
  const availableRaw = '645500000000000000000000'
  const amountRaw = '100000000000000000000000'
  const holdRaw = '560000000000000000000000'
  expect(
    nearNativeSwapShortageMessage({
      availableRaw,
      amountRaw,
      holdRaw
    })
  ).toBe('Not enough NEAR. Available 0.6455 NEAR. Required 0.66 NEAR.')
  expect(
    nearNativeSwapShortageMessage({
      availableRaw,
      amountRaw: '700000000000000000000000',
      holdRaw: null
    })
  ).toBe('Not enough NEAR. Available 0.6455 NEAR. Required 0.7 NEAR.')
  expect(
    nearNativeSwapShortageMessage({
      availableRaw,
      amountRaw,
      holdRaw: null
    })
  ).toBe(null)
  expect(
    nearNativeSwapShortageMessage({
      availableRaw,
      amountRaw,
      holdRaw: '100000000000000000000000'
    })
  ).toBe(null)
})

test('NEAR swap wallet fee includes prepaid gas, storage, and attached deposits', () => {
  expect(
    nearSwapWalletFeeRaw({
      maximumFeeYocto: '50',
      storageReserveYocto: '20',
      attachedDepositsYocto: '30'
    })
  ).toBe('100')
  expect(
    nearSwapWalletFeeRaw({
      maximumFeeYocto: '50'
    })
  ).toBe('50')
})

test('reserves native NEAR swap principal before comparing the prepaid gas balance', () => {
  expect(
    nearNativeSwapFeeBalanceRaw({
      nativeSource: true,
      availableRaw: '199600000000000000000000',
      amountRaw: '120000000000000000000000'
    })
  ).toBe('79600000000000000000000')
  expect(
    nearNativeSwapFeeBalanceRaw({
      nativeSource: true,
      availableRaw: '120000000000000000000000',
      amountRaw: '120000000000000000000000'
    })
  ).toBe('0')
  expect(
    nearNativeSwapFeeBalanceRaw({
      nativeSource: false,
      availableRaw: '199600000000000000000000',
      amountRaw: '120000000000000000000000'
    })
  ).toBe('199600000000000000000000')
})

const quoteToken = Object.freeze({
  assetId: 'nep141:eth.omft.near',
  blockchain: 'eth',
  decimals: 18,
  price: 1,
  priceUpdatedAt: new Date(0).toISOString(),
  symbol: 'ETH',
  rheaChainId: '1',
  tokenListChainId: 1,
  rheaAddress: '0x0000000000000000000000000000000000000000',
  isNative: true
})

test('routes RHEA Swap results only through the quote-handle monitor', () => {
  expect(
    resolveSwapStatusPollingProvider({
      depositAddress: 'rhea-deposit-address',
      rheaQuoteHandle: 'quote-handle'
    })
  ).toBe('rhea-swap')
})

test('keeps legacy NEAR Intents status polling for deposit-only results', () => {
  expect(resolveSwapStatusPollingProvider({ depositAddress: 'intents-deposit-address' })).toBe(
    'near-intents'
  )
  expect(resolveSwapStatusPollingProvider({})).toBeNull()
})

test('uses the selected EVM account balance for swap availability', () => {
  const source = {
    family: 'evm',
    asset: {
      balance: {
        availableRaw: '30',
        mainRaw: '11',
        privateRaw: '19'
      }
    }
  }

  expect(resolveWalletSwapSourceAvailableRaw(source, 'main')).toBe('11')
  expect(resolveWalletSwapSourceAvailableRaw(source, 'private')).toBe('19')
  expect(
    resolveWalletSwapSourceAvailableRaw(
      { family: 'evm', asset: { balance: { availableRaw: '7' } } },
      'main'
    )
  ).toBe('7')
  expect(
    resolveWalletSwapSourceAvailableRaw(
      { family: 'evm', asset: { balance: { availableRaw: '7' } } },
      'private'
    )
  ).toBeUndefined()
})

test('keeps the canonical available balance for non-EVM swap sources', () => {
  const source = {
    family: 'near',
    asset: { balance: { availableRaw: '42' } }
  }

  expect(resolveWalletSwapSourceAvailableRaw(source, 'private')).toBe('42')
})

test('keeps the requested funding identity instead of silently switching to Public', () => {
  const input = {
    requestedMode: 'private',
    isPrivateFunding: false,
    privateTransferRequested: false,
    publicPrivacySendRequested: false
  }
  expect(resolveSwapExecutionSourceMode(input)).toBe('private')
  expect(
    resolveSwapExecutionSourceMode({
      ...input,
      requestedMode: 'main',
      privateTransferRequested: true
    })
  ).toBe('private')
  expect(resolveSwapExecutionSourceMode({ ...input, isPrivateFunding: true })).toBe('main')
  expect(resolveSwapExecutionSourceMode({ ...input, publicPrivacySendRequested: true })).toBe(
    'main'
  )
})

test('binds Private execution confidentiality into the live quote identity', () => {
  const input = {
    tokenIn: quoteToken,
    tokenOut: { ...quoteToken, assetId: 'nep141:btc.omft.near', rheaChainId: 'btc' },
    amountIn: '1',
    slippage: 1,
    refundAddress: '0x1111111111111111111111111111111111111111',
    recipientAddress: 'bc1qrecipient',
    blocked: false
  }
  const publicRequest = buildLiveSwapQuoteRequest(input)
  const privateRequest = buildLiveSwapQuoteRequest({ ...input, confidentiality: 'basic' })

  expect(publicRequest.request).not.toHaveProperty('confidentiality')
  expect(privateRequest.request).toMatchObject({ confidentiality: 'basic' })
  expect(privateRequest?.key).not.toBe(publicRequest?.key)
})

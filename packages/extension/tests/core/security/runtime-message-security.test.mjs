import '../services/install-build-defines.ts'
import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  getContentScriptSenderOrigin,
  getOwnExtensionSenderContext,
  isOwnExtensionRouteSender,
  isOwnExtensionServiceWorkerSender,
  isTrustedExtensionSender,
  isTrustedRuntimeMessageSender,
  parseDAppApprovalResultMessage,
  parseDAppRuntimeRequestMessage,
  parseHardwareSignResultMessage,
  parseKeyringWorkerRpcRuntimeMessage,
  parseNoirRuntimeEventMessage,
  parseTrustedExtensionRuntimeMessage,
  parseWorkerRpcRuntimeMessage
} from '../../../src/lib/runtime-message-security'

const extensionId = 'abcdefghijklmnopabcdefghijklmnop'

test.describe('Runtime message security', () => {
  test('limits account network changes to extension pages and valid family selections', () => {
    const message = {
      type: 'network/selection',
      walletId: 'wallet-1',
      accountId: 'account-1',
      families: ['evm', 'zcash'],
      chainIds: ['eip155:1', 'bip122:000000000019d6689c085ae165831e93']
    }
    expect(parseTrustedExtensionRuntimeMessage(message)).toEqual(message)
    expect(
      isTrustedRuntimeMessageSender(
        message.type,
        { id: extensionId, url: `chrome-extension://${extensionId}/index.html` },
        extensionId
      )
    ).toBe(true)
    expect(
      isTrustedRuntimeMessageSender(
        message.type,
        { id: extensionId, url: 'https://example.com', tab: { id: 1 } },
        extensionId
      )
    ).toBe(false)
    for (const families of [[], ['evm', 'evm'], ['unknown']]) {
      expect(() => parseTrustedExtensionRuntimeMessage({ ...message, families })).toThrow()
    }
    for (const chainIds of [[], ['eip155:1', 'eip155:1'], ['invalid']]) {
      expect(() => parseTrustedExtensionRuntimeMessage({ ...message, chainIds })).toThrow()
    }
  })

  test('site network selection accepts only an extension page with a complete binding', () => {
    const message = {
      type: 'dapp/connections', chain: 'evm', action: 'network',
      chainId: 'eip155:56',
      selectionContext: {
        origin: 'https://example.com',
        walletId: 'wallet-1',
        accountId: 'account-1',
        networkMode: 'mainnet',
        activeChainId: 'eip155:1',
        authorizationRevision: 1,
        authorizationSnapshot: 'grant',
        unlockEpoch: 'epoch-1',
        runtimeKey: '1ce7f129-1677-4f03-9b28-9df64a503ed7'
      }
    }
    expect(parseTrustedExtensionRuntimeMessage(message)).toEqual(message)
    expect(
      isTrustedRuntimeMessageSender(
        message.type,
        { id: extensionId, url: `chrome-extension://${extensionId}/index.html` },
        extensionId
      )
    ).toBe(true)
    expect(
      isTrustedRuntimeMessageSender(
        message.type,
        { id: extensionId, url: 'https://example.com', tab: { id: 1 } },
        extensionId
      )
    ).toBe(false)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        ...message,
        selectionContext: { ...message.selectionContext, origin: undefined }
      })
    ).toThrow()
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        ...message,
        selectionContext: { ...message.selectionContext, runtimeKey: 'x'.repeat(4097) }
      })
    ).toThrow()
  })

  test('limits confidential funding preview requests to extension pages', () => {
    const message = {
      type: 'shield/funding', action: 'estimate',
      provider: 'near-confidential',
      request: { network: 'mainnet', keyDomainId: 'wallet:one', accountId: 'account:one' }
    }
    expect(parseTrustedExtensionRuntimeMessage(message)).toEqual(message)
    expect(
      isTrustedRuntimeMessageSender(
        message.type,
        { id: extensionId, url: `chrome-extension://${extensionId}/index.html` },
        extensionId
      )
    ).toBe(true)
    expect(
      isTrustedRuntimeMessageSender(
        message.type,
        { id: extensionId, url: 'https://dapp.example/' },
        extensionId
      )
    ).toBe(false)
    expect(() => parseTrustedExtensionRuntimeMessage({ ...message, request: null })).toThrow()
  })

  test('restricts native ZEC Intents quote lifecycle to bounded extension-page requests', () => {
    const prepare = {
      type: 'shield/native-zec', action: 'prepare',
      request: {
        network: 'mainnet',
        walletId: 'wallet-one',
        accountId: 'account-one',
        amountZats: '30000',
        destination: {
          chainId: 'eip155:1',
          assetId: 'eip155:1/slip44:60',
          protocolAssetId: 'nep141:eth.omft.near',
          recipient: '0x1111111111111111111111111111111111111111'
        },
        refundAddress: 't1fixture',
        slippageBps: 50
      }
    }
    const { recipient, ...confidentialDestination } = prepare.request.destination
    const confidential = {
      ...prepare,
      request: {
        ...prepare.request,
        destination: confidentialDestination,
        recipientType: 'CONFIDENTIAL_INTENTS',
        fundingSource: 'shielded',
        userAction: 'swap'
      }
    }
    const { userAction, ...confidentialMove } = confidential.request
    const messages = [
      prepare,
      confidential,
      { ...confidential, request: { ...confidentialMove, fundingSource: 'transparent' } },
      { type: 'shield/native-zec', action: 'get', quoteId: 'quote-one' },
      { type: 'shield/native-zec', action: 'status', quoteId: 'quote-one' },
      { type: 'shield/native-zec', action: 'cancel', quoteId: 'quote-one' }
    ]
    for (const message of messages) {
      expect(parseTrustedExtensionRuntimeMessage(message)).toEqual(message)
      expect(
        isTrustedRuntimeMessageSender(
          message.type,
          {
            id: extensionId,
            url: `chrome-extension://${extensionId}/index.html`
          },
          extensionId
        )
      ).toBe(true)
      for (const sender of [
        { id: extensionId, url: 'https://dapp.example/', tab: { id: 1 } },
        { id: extensionId, url: `chrome-extension://${extensionId}/src/offscreen/index.html` },
        { id: 'other-extension', url: 'chrome-extension://other-extension/index.html' }
      ]) {
        expect(isTrustedRuntimeMessageSender(message.type, sender, extensionId)).toBe(false)
      }
    }
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        ...prepare,
        request: {
          ...prepare.request,
          destination: { ...prepare.request.destination, recipient: '' }
        }
      })
    ).toThrow()
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        ...prepare,
        request: { ...prepare.request, extra: true }
      })
    ).toThrow()
    for (const request of [
      { ...prepare.request, userAction },
      { ...confidential.request, userAction: 'send' },
      { ...confidential.request, destination: { ...confidentialDestination, recipient } }
    ]) {
      expect(() => parseTrustedExtensionRuntimeMessage({ ...prepare, request })).toThrow()
    }
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'shield/native-zec', action: 'get',
        quoteId: 'x'.repeat(161)
      })
    ).toThrow()
  })

  test('keeps backup verification inside extension pages and bounds its word payload', () => {
    const verification = { wordIndices: [0, 11], words: ['abandon', 'about'] }
    const message = { type: 'credentials/backup', action: 'confirm', walletId: 'wallet:1', verification }
    expect(parseTrustedExtensionRuntimeMessage(message)).toEqual(message)
    expect(
      isTrustedRuntimeMessageSender(
        message.type,
        { id: extensionId, url: `chrome-extension://${extensionId}/index.html` },
        extensionId
      )
    ).toBe(true)
    expect(
      isTrustedRuntimeMessageSender(
        message.type,
        { id: extensionId, url: 'https://dapp.example/' },
        extensionId
      )
    ).toBe(false)
    for (const invalid of [
      { ...verification, wordIndices: [0, 0] },
      { ...verification, wordIndices: [0, 24] },
      { ...verification, words: ['abandon'] },
      { ...verification, words: ['x'.repeat(65), 'about'] },
      { ...verification, walletId: 'wallet:other' }
    ]) {
      expect(() =>
        parseTrustedExtensionRuntimeMessage({ ...message, verification: invalid })
      ).toThrow()
    }
    expect(() =>
      parseTrustedExtensionRuntimeMessage({ ...message, verification: undefined })
    ).toThrow()
  })

  test('accepts a scoped activity recheck while rejecting extra identity fields', () => {
    const message = {
      type: 'activity/monitor', action: 'recheck',
      accountKey: 'mainnet_wallet:1_account:1'
    }
    expect(parseTrustedExtensionRuntimeMessage(message)).toEqual(message)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({ ...message, walletId: 'wallet:other' })
    ).toThrow()
  })

  test('bounds preparation trace IDs on extension-only runtime messages', () => {
    const feeRequest = {
      type: 'network/wallet', chain: 'zcash', action: 'estimate-fee',
      to: 'u1test',
      amount: '0.1',
      marginalFeeZats: 5_000,
      fundingSource: 'shielded',
      debugRequestId: 'swap-prepare-1'
    }
    expect(parseTrustedExtensionRuntimeMessage(feeRequest)).toEqual(feeRequest)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({ ...feeRequest, debugRequestId: 'x'.repeat(10_000) })
    ).toThrow()
    const quotedRequest = { ...feeRequest, feeQuoteId: 'quote-1' }
    expect(parseTrustedExtensionRuntimeMessage(quotedRequest)).toEqual(quotedRequest)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({ ...quotedRequest, feeQuoteId: 'x'.repeat(10_000) })
    ).toThrow()
    expect(parseTrustedExtensionRuntimeMessage({ type: 'network/wallet', chain: 'zcash', action: 'fee-quote' })).toEqual({
      type: 'network/wallet', chain: 'zcash', action: 'fee-quote'
    })
    expect(
      isTrustedRuntimeMessageSender('network/wallet|fee-quote|zcash',
        { id: extensionId, url: 'https://dapp.example/' },
        extensionId
      )
    ).toBe(false)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'prepare',
        intent: {},
        debugRequestId: 'swap-prepare-1'
      })
    ).toMatchObject({ debugRequestId: 'swap-prepare-1' })
  })

  test('accepts bounded CAIP-25 requests and multichain session events', () => {
    const request = parseDAppRuntimeRequestMessage({
      type: 'dapp/request',
      requestId: 'caip25-1',
      chainId: 'multichain',
      request: {
        method: 'wallet_createSession',
        params: {
          scopes: {
            'eip155:1': { methods: ['eth_accounts'], notifications: [] }
          }
        }
      }
    })
    expect(request.chainId).toBe('multichain')
    expect(request.request.method).toBe('wallet_createSession')

    expect(
      parseNoirRuntimeEventMessage({
        type: 'dapp/event',
        chainId: 'multichain',
        eventName: 'wallet_sessionChanged',
        data: { scopes: {} }
      })
    ).toMatchObject({ chainId: 'multichain', eventName: 'wallet_sessionChanged' })
  })

  test('validates account selections independently for every approved scope', () => {
    expect(
      parseDAppApprovalResultMessage(
        {
          type: 'dapp/approval-result',
          requestId: 'caip25-approval',
          success: true,
          selectedScopes: {
            'eip155:1': ['wallet-1'],
            'near:mainnet': ['wallet-1']
          }
        },
        'caip25-approval'
      ).selectedScopes
    ).toEqual({
      'eip155:1': ['wallet-1'],
      'near:mainnet': ['wallet-1']
    })
    expect(() =>
      parseDAppApprovalResultMessage(
        {
          type: 'dapp/approval-result',
          requestId: 'caip25-approval',
          success: false,
          selectedScopes: { 'eip155:1': ['wallet-1'] }
        },
        'caip25-approval'
      )
    ).toThrow(/Rejected approval/)
  })

  test('separates extension pages, service workers, and content scripts', () => {
    const popupSender = {
      id: extensionId,
      origin: `chrome-extension://${extensionId}`,
      url: `chrome-extension://${extensionId}/index.html#/approval?requestId=request-1`,
      tab: { id: 4, windowId: 8 }
    }
    const serviceWorkerSender = {
      id: extensionId,
      origin: `chrome-extension://${extensionId}`,
      url: `chrome-extension://${extensionId}/service-worker-loader.js`
    }
    const contentScriptSender = {
      id: extensionId,
      origin: 'https://wallet.example',
      url: 'https://wallet.example/app',
      documentUrl: 'https://wallet.example/app',
      frameId: 0,
      tab: { id: 4, url: 'https://wallet.example/app', windowId: 8 }
    }

    expect(isTrustedExtensionSender(popupSender, extensionId)).toBe(true)
    expect(isTrustedExtensionSender(contentScriptSender, extensionId)).toBe(false)
    expect(isOwnExtensionRouteSender(popupSender, extensionId, '/approval', { windowId: 8 })).toBe(
      true
    )
    expect(
      isOwnExtensionRouteSender(popupSender, extensionId, '/hardware/sign', { tabId: 4 })
    ).toBe(false)
    const chromeHardwareSender = {
      id: extensionId,
      url: `chrome-extension://${extensionId}/index.html`,
      frameId: 0,
      tab: {
        id: 4,
        windowId: 8,
        url: `chrome-extension://${extensionId}/index.html#/hardware/sign?req=hardware-request-1`
      }
    }
    expect(
      isOwnExtensionRouteSender(chromeHardwareSender, extensionId, '/hardware/sign', {
        tabId: 4,
        windowId: 8
      })
    ).toBe(true)
    for (const sender of [
      { ...chromeHardwareSender, frameId: 1 },
      { ...chromeHardwareSender, frameId: undefined },
      { ...chromeHardwareSender, url: `chrome-extension://${extensionId}/index.html#/approval` },
      { ...chromeHardwareSender, tab: { ...chromeHardwareSender.tab, id: 5 } },
      { ...chromeHardwareSender, tab: { ...chromeHardwareSender.tab, windowId: 9 } },
      {
        ...chromeHardwareSender,
        tab: {
          ...chromeHardwareSender.tab,
          url: `chrome-extension://${extensionId}/other.html#/hardware/sign`
        }
      },
      {
        ...chromeHardwareSender,
        tab: { ...chromeHardwareSender.tab, url: 'https://site.example/index.html#/hardware/sign' }
      }
    ]) {
      expect(
        isOwnExtensionRouteSender(sender, extensionId, '/hardware/sign', { tabId: 4, windowId: 8 })
      ).toBe(false)
    }
    expect(
      isOwnExtensionServiceWorkerSender(
        serviceWorkerSender,
        extensionId,
        'service-worker-loader.js'
      )
    ).toBe(true)
    expect(
      isOwnExtensionServiceWorkerSender(popupSender, extensionId, 'service-worker-loader.js')
    ).toBe(false)
    expect(getOwnExtensionSenderContext(popupSender, extensionId)).toBe('extension-page')
    expect(getOwnExtensionSenderContext(serviceWorkerSender, extensionId)).toBe('service-worker')
    expect(
      isTrustedRuntimeMessageSender('account/assets/updated||', serviceWorkerSender, extensionId)
    ).toBe(true)
    expect(isTrustedRuntimeMessageSender('account/assets/updated||', popupSender, extensionId)).toBe(false)
    expect(isTrustedRuntimeMessageSender('wallet/lock||', popupSender, extensionId)).toBe(true)
    expect(isTrustedRuntimeMessageSender('wallet/auto-lock||', popupSender, extensionId)).toBe(
      true
    )
    expect(
      isTrustedRuntimeMessageSender('wallet/auto-lock||', contentScriptSender, extensionId)
    ).toBe(false)
    expect(
      isTrustedRuntimeMessageSender('wallet/initialization||', popupSender, extensionId)
    ).toBe(true)
    expect(isTrustedRuntimeMessageSender('account||', popupSender, extensionId)).toBe(true)
    expect(isTrustedRuntimeMessageSender('network/transfer|allowance|evm', popupSender, extensionId)).toBe(
      true
    )
    expect(
      isTrustedRuntimeMessageSender('network/transfer|allowance|evm', contentScriptSender, extensionId)
    ).toBe(false)
    expect(isTrustedRuntimeMessageSender('account/assets||', popupSender, extensionId)).toBe(true)
    expect(isTrustedRuntimeMessageSender('activity/read||', popupSender, extensionId)).toBe(true)
    const shieldRefresh = {
      type: 'account/assets',
      action: 'refresh',
      channel: 'confidential',
      expectedWalletId: 'wallet:1',
      expectedAccountId: 'account:1',
      authorize: true
    }
    expect(parseTrustedExtensionRuntimeMessage(shieldRefresh)).toEqual(shieldRefresh)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({ ...shieldRefresh, notifyPortfolio: false })
    ).toThrow()
    expect(() =>
      parseTrustedExtensionRuntimeMessage({ ...shieldRefresh, authorize: 'true' })
    ).toThrow()
    expect(isTrustedRuntimeMessageSender(shieldRefresh.type, popupSender, extensionId)).toBe(true)
    expect(
      isTrustedRuntimeMessageSender(shieldRefresh.type, contentScriptSender, extensionId)
    ).toBe(false)
    expect(
      isTrustedRuntimeMessageSender(shieldRefresh.type, serviceWorkerSender, extensionId)
    ).toBe(false)
    const submissionCheck = {
      type: 'shield/funding', action: 'extension',
      provider: 'near-confidential',
      method: 'checkSubmission',
      params: { planId: 'funding-plan:1' }
    }
    expect(parseTrustedExtensionRuntimeMessage(submissionCheck)).toEqual(submissionCheck)
    expect(() => parseTrustedExtensionRuntimeMessage({ type: submissionCheck.type })).toThrow()
    for (const [sender, allowed] of [
      [popupSender, true],
      [contentScriptSender, false],
      [{ id: 'other-extension', url: 'https://wallet.example/app' }, false]
    ]) {
      expect(isTrustedRuntimeMessageSender(submissionCheck.type, sender, extensionId)).toBe(allowed)
    }
    const depositStatus = {
      type: 'shield/funding', action: 'extension',
      provider: 'near-confidential',
      method: 'ensureDepositOrderStatus',
      params: { planId: 'funding-plan:1' }
    }
    expect(parseTrustedExtensionRuntimeMessage(depositStatus)).toEqual(depositStatus)
    expect(() => parseTrustedExtensionRuntimeMessage({ type: depositStatus.type })).toThrow()
    expect(isTrustedRuntimeMessageSender(depositStatus.type, popupSender, extensionId)).toBe(true)
    expect(
      isTrustedRuntimeMessageSender(depositStatus.type, contentScriptSender, extensionId)
    ).toBe(false)
    expect(isTrustedRuntimeMessageSender('activity/read/bitcoin||', popupSender, extensionId)).toBe(
      true
    )
    expect(
      isTrustedRuntimeMessageSender('bitcoin/identity||', popupSender, extensionId)
    ).toBe(true)
    expect(isTrustedRuntimeMessageSender('credentials/software|add|', popupSender, extensionId)).toBe(
      true
    )
    expect(isTrustedRuntimeMessageSender('network/wallet|resync|zcash', popupSender, extensionId)).toBe(
      true
    )
    expect(
      isTrustedRuntimeMessageSender('receive/targets||', popupSender, extensionId)
    ).toBe(true)
    expect(isTrustedRuntimeMessageSender('network/list||', popupSender, extensionId)).toBe(
      true
    )
    expect(
      isTrustedRuntimeMessageSender('account/bitcoin-balances||', popupSender, extensionId)
    ).toBe(true)
    expect(isTrustedRuntimeMessageSender('network/settings|mode|', popupSender, extensionId)).toBe(true)
    expect(isTrustedRuntimeMessageSender('network/settings|switch-mode|', popupSender, extensionId)).toBe(
      true
    )
    expect(isTrustedRuntimeMessageSender('network/transfer|prepare|evm', popupSender, extensionId)).toBe(
      true
    )
    expect(
      isTrustedRuntimeMessageSender('network/transfer|estimate-fee|evm', popupSender, extensionId)
    ).toBe(true)
    expect(
      isTrustedRuntimeMessageSender('network/transfer|estimate-fee|evm', contentScriptSender, extensionId)
    ).toBe(false)
    expect(isTrustedRuntimeMessageSender('network/transfer|prepare|solana', popupSender, extensionId)).toBe(
      true
    )
    expect(isTrustedRuntimeMessageSender('network/transfer|prepare|near', popupSender, extensionId)).toBe(
      true
    )
    expect(
      isTrustedRuntimeMessageSender('network/transfer|prepare|bitcoin', popupSender, extensionId)
    ).toBe(true)
    expect(isTrustedRuntimeMessageSender('swap/quote|rhea|', popupSender, extensionId)).toBe(true)
    expect(
      isTrustedRuntimeMessageSender('swap/signature|prepare|evm', popupSender, extensionId)
    ).toBe(true)
    expect(
      isTrustedRuntimeMessageSender('swap/signature|plan|evm', popupSender, extensionId)
    ).toBe(true)
    expect(
      isTrustedRuntimeMessageSender('swap/solana|prepare|', popupSender, extensionId)
    ).toBe(true)
    expect(
      isTrustedRuntimeMessageSender('swap/solana|confirm|', popupSender, extensionId)
    ).toBe(true)
    expect(isTrustedRuntimeMessageSender('swap/near|prepare|', popupSender, extensionId)).toBe(
      true
    )
    expect(isTrustedRuntimeMessageSender('swap/near|confirm|', popupSender, extensionId)).toBe(
      true
    )
    expect(
      isTrustedRuntimeMessageSender('wallet/initialization||',
        contentScriptSender,
        extensionId
      )
    ).toBe(false)
    expect(
      isTrustedRuntimeMessageSender('account||', contentScriptSender, extensionId)
    ).toBe(false)
    expect(isTrustedRuntimeMessageSender('account/assets||', contentScriptSender, extensionId)).toBe(
      false
    )
    expect(
      isTrustedRuntimeMessageSender('network/transfer|prepare|near', contentScriptSender, extensionId)
    ).toBe(false)
    expect(isTrustedRuntimeMessageSender('activity/read||', contentScriptSender, extensionId)).toBe(
      false
    )
    expect(
      isTrustedRuntimeMessageSender('activity/read/bitcoin||', contentScriptSender, extensionId)
    ).toBe(false)
    expect(
      isTrustedRuntimeMessageSender('bitcoin/identity||', contentScriptSender, extensionId)
    ).toBe(false)
    expect(
      isTrustedRuntimeMessageSender('credentials/software|add|', contentScriptSender, extensionId)
    ).toBe(false)
    expect(
      isTrustedRuntimeMessageSender('credentials/software|preview|',
        contentScriptSender,
        extensionId
      )
    ).toBe(false)
    expect(
      isTrustedRuntimeMessageSender('network/wallet|resync|zcash', contentScriptSender, extensionId)
    ).toBe(false)
    expect(
      isTrustedRuntimeMessageSender('receive/targets||',
        contentScriptSender,
        extensionId
      )
    ).toBe(false)
    expect(
      isTrustedRuntimeMessageSender('network/list||', contentScriptSender, extensionId)
    ).toBe(false)
    expect(
      isTrustedRuntimeMessageSender('account/bitcoin-balances||',
        contentScriptSender,
        extensionId
      )
    ).toBe(false)
    expect(
      isTrustedRuntimeMessageSender('network/settings|switch-mode|', contentScriptSender, extensionId)
    ).toBe(false)
    expect(
      isTrustedRuntimeMessageSender('network/transfer|approve|evm', contentScriptSender, extensionId)
    ).toBe(false)
    expect(
      isTrustedRuntimeMessageSender('network/transfer|approve|bitcoin', contentScriptSender, extensionId)
    ).toBe(false)
    expect(isTrustedRuntimeMessageSender('swap/quote|rhea|', contentScriptSender, extensionId)).toBe(
      false
    )
    expect(
      isTrustedRuntimeMessageSender('swap/signature|confirm|evm',
        contentScriptSender,
        extensionId
      )
    ).toBe(false)
    expect(
      isTrustedRuntimeMessageSender('swap/solana|confirm|', contentScriptSender, extensionId)
    ).toBe(false)
    expect(
      isTrustedRuntimeMessageSender('swap/near|confirm|', contentScriptSender, extensionId)
    ).toBe(false)
    expect(isTrustedRuntimeMessageSender('platform/log|forward|', popupSender, extensionId)).toBe(
      false
    )
  })

  test('derives dApp origin only from a consistent top-level HTTP sender', () => {
    const sender = {
      id: extensionId,
      origin: 'https://wallet.example',
      url: 'https://wallet.example/app',
      documentUrl: 'https://wallet.example/app',
      frameId: 0,
      tab: { id: 4, url: 'https://wallet.example/app' }
    }

    expect(getContentScriptSenderOrigin(sender, extensionId)).toBe('https://wallet.example')
    expect(
      getContentScriptSenderOrigin(
        { ...sender, tab: { id: 4, url: 'https://forged.example/app' } },
        extensionId
      )
    ).toBeNull()
    expect(getContentScriptSenderOrigin({ ...sender, frameId: 1 }, extensionId)).toBeNull()
    expect(getContentScriptSenderOrigin({ ...sender, origin: 'null' }, extensionId)).toBeNull()
  })

  test('accepts only the exact dApp request envelope and bounded params', () => {
    const parsed = parseDAppRuntimeRequestMessage({
      type: 'dapp/request',
      requestId: 'request-1',
      chainId: 'zcash',
      siteMetadata: { faviconUrl: 'https://wallet.example/favicon.ico' },
      request: {
        method: 'zcash_getBalance',
        params: [{ address: 'u1example' }]
      }
    })

    expect(parsed.request.method).toBe('zcash_getBalance')
    expect(parsed.request.params).toEqual([{ address: 'u1example' }])
    expect(parsed.siteMetadata).toEqual({
      faviconUrl: 'https://wallet.example/favicon.ico'
    })
    expect(
      parseDAppRuntimeRequestMessage({
        type: 'dapp/request',
        requestId: 'request-2',
        chainId: 'evm',
        request: { method: 'eth_accounts' }
      })
    ).toMatchObject({ chainId: 'evm', request: { method: 'eth_accounts' } })
    expect(
      parseDAppRuntimeRequestMessage({
        type: 'dapp/request',
        requestId: 'request-2b',
        chainId: 'evm',
        request: {
          method: 'eth_call',
          params: { to: '0x1111111111111111111111111111111111111111', data: '0x' }
        }
      })
    ).toMatchObject({ chainId: 'evm', request: { method: 'eth_call', params: { data: '0x' } } })
    expect(() =>
      parseDAppRuntimeRequestMessage({
        type: 'dapp/request',
        requestId: 'request-2c',
        chainId: 'bitcoin',
        request: { method: 'getBalance', params: {} }
      })
    ).toThrow(/params/i)
    expect(
      parseDAppRuntimeRequestMessage({
        type: 'dapp/request',
        requestId: 'request-3',
        chainId: 'bitcoin',
        request: { method: 'signMessage', params: ['hello', 'bip322-simple'] }
      })
    ).toMatchObject({ chainId: 'bitcoin', request: { method: 'signMessage' } })
    expect(
      parseDAppRuntimeRequestMessage({
        type: 'dapp/request',
        requestId: 'request-4',
        chainId: 'solana',
        request: { method: 'signMessage', params: ['aGVsbG8='] }
      })
    ).toMatchObject({ chainId: 'solana', request: { method: 'signMessage' } })
    expect(
      parseDAppRuntimeRequestMessage({
        type: 'dapp/request',
        requestId: 'request-4b',
        chainId: 'solana',
        request: { method: 'signAndSendTransaction', params: ['AQ=='] }
      })
    ).toMatchObject({ chainId: 'solana', request: { method: 'signAndSendTransaction' } })
    expect(
      parseDAppRuntimeRequestMessage({
        type: 'dapp/request',
        requestId: 'request-5',
        chainId: 'near',
        request: { method: 'signTransaction', params: [{ receiverId: 'app.near', actions: [] }] }
      })
    ).toMatchObject({ chainId: 'near', request: { method: 'signTransaction' } })
    for (const [chainId, method] of [
      ['solana', 'getBalance'],
      ['solana', 'sendTransfer'],
      ['near', 'getBalance'],
      ['near', 'sendTransfer']
    ]) {
      expect(() =>
        parseDAppRuntimeRequestMessage({
          type: 'dapp/request',
          requestId: `removed-${chainId}-${method}`,
          chainId,
          request: { method }
        })
      ).toThrow(/method/i)
    }
    expect(() =>
      parseDAppRuntimeRequestMessage({
        ...parsed,
        origin: 'https://forged.example'
      })
    ).toThrow(/invalid/i)
    expect(() =>
      parseDAppRuntimeRequestMessage({
        ...parsed,
        siteMetadata: { faviconUrl: 'javascript:alert(1)' }
      })
    ).toThrow(/favicon/i)
    expect(() =>
      parseDAppRuntimeRequestMessage({
        type: 'dapp/request',
        requestId: 'request-1',
        chainId: 'zcash',
        request: { method: 'zcash_exportPrivateKey' }
      })
    ).toThrow(/method/i)
    expect(() =>
      parseDAppRuntimeRequestMessage({
        type: 'dapp/request',
        requestId: 'request-1',
        chainId: 'zcash',
        request: { method: 'eth_accounts' }
      })
    ).toThrow(/provider/i)
    expect(() =>
      parseDAppRuntimeRequestMessage({
        type: 'dapp/request',
        requestId: 'request-1',
        chainId: 'bitcoin',
        request: { method: 'signAllTransactions', params: [['AQ==']] }
      })
    ).toThrow(/provider/i)
    expect(() =>
      parseDAppRuntimeRequestMessage({
        type: 'dapp/request',
        requestId: 'request-1',
        chainId: 'bitcoin',
        request: { method: 'eth_accounts' }
      })
    ).toThrow(/provider/i)
    expect(() =>
      parseDAppRuntimeRequestMessage({
        type: 'dapp/request',
        requestId: 'request-1',
        chainId: 'evm',
        request: { method: 'zcash_getAccounts' }
      })
    ).toThrow(/provider/i)

    let nested = {}
    for (let depth = 0; depth < 20; depth += 1) nested = { nested }
    expect(() =>
      parseDAppRuntimeRequestMessage({
        type: 'dapp/request',
        requestId: 'request-1',
        chainId: 'zcash',
        request: { method: 'zcash_getBalance', params: [nested] }
      })
    ).toThrow(/limits/i)
  })

  test('keeps the public and Background-to-Offscreen Worker routes distinct', () => {
    const publicMessage = {
      type: 'platform/worker/rpc',
      method: 'wallet.getBalance',
      payload: { walletId: 'wallet-1' }
    }
    const internalMessage = {
      ...publicMessage,
      type: 'platform/keyring/rpc'
    }

    expect(parseWorkerRpcRuntimeMessage(publicMessage).type).toBe('platform/worker/rpc')
    expect(parseKeyringWorkerRpcRuntimeMessage(internalMessage).type).toBe('platform/keyring/rpc')
    expect(() => parseWorkerRpcRuntimeMessage(internalMessage)).toThrow(/invalid/i)
    expect(() => parseKeyringWorkerRpcRuntimeMessage(publicMessage)).toThrow(/invalid/i)
    expect(() =>
      parseWorkerRpcRuntimeMessage({
        ...publicMessage,
        payload: { walletId: 'wallet-1', invalid: Number.POSITIVE_INFINITY }
      })
    ).toThrow(/non-finite/i)
  })

  test('validates each trusted Background message against its declared outer schema', () => {
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'keystone-sign',
        transactionId: 'transaction:evm:1'
      })
    ).toEqual({
      type: 'network/transfer', chain: 'evm', action: 'keystone-sign',
      transactionId: 'transaction:evm:1'
    })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'keystone-submit',
        transactionId: 'transaction:evm:1',
        payloadFingerprint: 'a'.repeat(64),
        signatureCborBase64: 'oQEC'
      })
    ).toMatchObject({ type: 'network/transfer', chain: 'evm', action: 'keystone-submit' })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'keystone-submit',
        transactionId: 'transaction:evm:1',
        payloadFingerprint: 'a'.repeat(64),
        signatureCborBase64: 'not-base64'
      })
    ).toThrow()
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'activity/record', action: 'update',
        accountKey: 'mainnet_wallet-1_account-1',
        transactionId: 'transaction-1',
        updates: { status: 'pending' }
      })
    ).toMatchObject({ type: 'activity/record', action: 'update', transactionId: 'transaction-1' })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'activity/record', action: 'update',
        accountKey: 'mainnet_wallet-1_account-1',
        transactionId: 'transaction-1',
        updates: { status: 'pending' },
        unexpected: true
      })
    ).toThrow(/schema/i)
    const solanaTransferIntent = {
      assetId: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1/slip44:501',
      recipient: 'SysvarRent111111111111111111111111111111111',
      amountRaw: '5000'
    }
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'solana', action: 'prepare',
        intent: solanaTransferIntent
      })
    ).toEqual({ type: 'network/transfer', chain: 'solana', action: 'prepare', intent: solanaTransferIntent })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'solana', action: 'approve',
        transactionId: 'transaction:solana:1',
        payloadFingerprint: 'a'.repeat(64)
      })
    ).toMatchObject({ type: 'network/transfer', chain: 'solana', action: 'approve' })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'solana', action: 'prepare',
        intent: solanaTransferIntent,
        accountIndex: 99
      })
    ).toThrow(/schema/i)
    const nearTransferIntent = {
      assetId: 'near:testnet/slip44:397',
      recipient: 'alice.testnet',
      amountRaw: '1000000000000000000000'
    }
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'near', action: 'prepare',
        intent: nearTransferIntent
      })
    ).toEqual({ type: 'network/transfer', chain: 'near', action: 'prepare', intent: nearTransferIntent })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'near', action: 'approve',
        transactionId: 'transaction:near:1',
        payloadFingerprint: 'b'.repeat(64)
      })
    ).toMatchObject({ type: 'network/transfer', chain: 'near', action: 'approve' })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'near', action: 'prepare',
        intent: nearTransferIntent,
        accountIndex: 99
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/settings', action: 'switch-mode',
        networkMode: 'testnet'
      })
    ).toEqual({ type: 'network/settings', action: 'switch-mode', networkMode: 'testnet' })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'platform/display-mode', action: 'set',
        sidePanelMode: true
      })
    ).toEqual({ type: 'platform/display-mode', action: 'set', sidePanelMode: true })
    expect(parseTrustedExtensionRuntimeMessage({ type: 'platform/display-mode', action: 'get' })).toEqual({
      type: 'platform/display-mode', action: 'get'
    })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'platform/display-mode', action: 'set',
        sidePanelMode: 'side-panel'
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/settings', action: 'switch-mode',
        networkMode: 'preview'
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'assets/market/history',
        assetId: 'eip155:1/slip44:60',
        range: '1m',
        action: 'refresh'
      })
    ).toEqual({
      type: 'assets/market/history',
      assetId: 'eip155:1/slip44:60',
      range: '1m',
      action: 'refresh'
    })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'assets/market/history',
        assetId: 'eip155:1/slip44:60',
        range: '5y',
        action: 'refresh'
      })
    ).toThrow(/schema/i)
    const bitcoinIntent = {
      recipient: 'bc1qexample',
      amount: { mode: 'max' }
    }
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'bitcoin', action: 'prepare',
        intent: bitcoinIntent
      })
    ).toEqual({ type: 'network/transfer', chain: 'bitcoin', action: 'prepare', intent: bitcoinIntent })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'bitcoin', action: 'pending',
        transactionId: 'transaction:bitcoin:1'
      })
    ).toEqual({
      type: 'network/transfer', chain: 'bitcoin', action: 'pending',
      transactionId: 'transaction:bitcoin:1'
    })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'bitcoin', action: 'approve',
        transactionId: 'transaction:bitcoin:1',
        payloadFingerprint: 'b'.repeat(64)
      })
    ).toMatchObject({
      type: 'network/transfer', chain: 'bitcoin', action: 'approve',
      transactionId: 'transaction:bitcoin:1'
    })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'bitcoin', action: 'keystone-sign',
        transactionId: 'transaction:bitcoin:1'
      })
    ).toEqual({
      type: 'network/transfer', chain: 'bitcoin', action: 'keystone-sign',
      transactionId: 'transaction:bitcoin:1'
    })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'bitcoin', action: 'keystone-submit',
        transactionId: 'transaction:bitcoin:1',
        payloadFingerprint: 'b'.repeat(64),
        signedPsbtBase64: 'cHNidP8BAAoAAAAA'
      })
    ).toMatchObject({ type: 'network/transfer', chain: 'bitcoin', action: 'keystone-submit' })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'bitcoin', action: 'keystone-submit',
        transactionId: 'transaction:bitcoin:1',
        payloadFingerprint: 'b'.repeat(64),
        signedPsbtBase64: 'not-base64',
        unsignedPsbtBase64: 'must-not-cross'
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'bitcoin', action: 'reject',
        transactionId: 'transaction:bitcoin:1'
      })
    ).toEqual({
      type: 'network/transfer', chain: 'bitcoin', action: 'reject',
      transactionId: 'transaction:bitcoin:1'
    })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'bitcoin', action: 'resume',
        transactionId: 'transaction:bitcoin:1'
      })
    ).toEqual({
      type: 'network/transfer', chain: 'bitcoin', action: 'resume',
      transactionId: 'transaction:bitcoin:1'
    })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'bitcoin', action: 'prepare',
        intent: bitcoinIntent,
        addressType: 'p2tr'
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'UNKNOWN_PRIVILEGED_OPERATION'
      })
    ).toThrow(/unsupported/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/sync', action: 'tx',
        operation: 'send',
        walletId: 'wallet-1',
        accountId: 'account-1',
        accountKey: 'mainnet_wallet-1_account-1',
        transactionId: 'transaction-1',
        sendParams: { amount: Number.NaN }
      })
    ).toThrow(/non-finite/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'hardware/pczt', action: 'build',
        requestId: 'hardware-request-1',
        walletId: 'wallet-1',
        accountId: 'account-1',
        kind: 'send',
        to: 'u1recipient',
        amount: '1',
        maxTransfer: true
      })
    ).toMatchObject({ type: 'hardware/pczt', action: 'build', requestId: 'hardware-request-1', maxTransfer: true })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'hardware/pczt', action: 'build',
        requestId: 'hardware-request-1',
        walletId: 'wallet-1',
        accountId: 'account-1',
        kind: 'send',
        amount: '1',
        maxTransfer: 'true'
      })
    ).toThrow()
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'hardware/pczt', action: 'build',
        walletId: 'wallet-1',
        accountId: 'account-1',
        kind: 'send'
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'hardware/pczt', action: 'submit',
        requestId: 'hardware-request-1',
        transactionId: 'transaction-1',
        signedPcztBase64: 'ZWZnaA=='
      })
    ).toMatchObject({ type: 'hardware/pczt', action: 'submit' })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'hardware/pczt', action: 'ledger-signatures',
        requestId: 'hardware-request-1',
        transactionId: 'transaction-1',
        signatures: { orchard: [], transparentInputSigs: [], ironwood: [] }
      })
    ).toMatchObject({ type: 'hardware/pczt', action: 'ledger-signatures' })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'hardware/pczt', action: 'submit',
        requestId: 'hardware-request-1',
        transactionId: 'transaction-1',
        signedPcztBase64: 'not base64'
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'hardware/pczt', action: 'submit',
        requestId: 'hardware-request-1',
        transactionId: 'transaction-1',
        origin: 'https://dapp.example',
        signedPcztBase64: 'ZWZnaA=='
      })
    ).toThrow(/schema/i)
    for (const payload of [
      { type: 'hardware/pczt', action: 'submit', signedPcztBase64: 'ZWZnaA==' },
      {
        type: 'hardware/pczt', action: 'ledger-signatures',
        signatures: { orchard: [], transparentInputSigs: [], ironwood: [] }
      }
    ]) {
      for (const transactionId of [undefined, '', 1]) {
        expect(() =>
          parseTrustedExtensionRuntimeMessage({
            ...payload,
            requestId: 'hardware-request-1',
            ...(transactionId === undefined ? {} : { transactionId })
          })
        ).toThrow(/schema/i)
      }
    }
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'account/inspect-zcash-history',
        walletId: 'wallet-1'
      })
    ).toMatchObject({
      type: 'account/inspect-zcash-history',
      walletId: 'wallet-1'
    })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'account/add',
        walletId: 'wallet-1',
        accountName: 'Savings',
        birthdayHeight: 2_000_000,
        expectedDerivationIndex: 1
      })
    ).toMatchObject({
      type: 'account/add',
      walletId: 'wallet-1',
      accountName: 'Savings',
      birthdayHeight: 2_000_000,
      expectedDerivationIndex: 1
    })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'account/add',
        walletId: 'wallet-1',
        birthdayHeight: 0
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'account/add',
        accountName: 'Savings'
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'account/switch',
        walletId: 'wallet-1',
        accountId: 'account-2'
      })
    ).toMatchObject({
      type: 'account/switch',
      walletId: 'wallet-1',
      accountId: 'account-2'
    })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'account/switch',
        walletId: 'wallet-1'
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'wallet/created',
        password: 'legacy-compatible-password'
      })
    ).toMatchObject({ type: 'wallet/created' })
    expect(() => parseTrustedExtensionRuntimeMessage({ type: 'wallet/created' })).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'credentials/software', action: 'add-mnemonic',
        wordCount: 24
      })
    ).toEqual({ type: 'credentials/software', action: 'add-mnemonic', wordCount: 24 })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'credentials/software', action: 'add-mnemonic',
        wordCount: 15
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'credentials/software', action: 'provision-primary',
        mode: 'import',
        mnemonic: `${'abandon '.repeat(11)}about`,
        password: 'legacy-compatible-password',
        accountName: 'Primary Account'
      })
    ).toMatchObject({
      type: 'credentials/software', action: 'provision-primary',
      accountName: 'Primary Account'
    })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'credentials/software', action: 'add',
        mode: 'import',
        mnemonic: `${'abandon '.repeat(11)}about`,
        accountName: 'Imported Account',
        birthdayHeight: 3_000_000
      })
    ).toMatchObject({ type: 'credentials/software', action: 'add', mode: 'import' })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'credentials/software', action: 'preview',
        mnemonic: `${'abandon '.repeat(11)}about`,
        selectedNetworkFamilies: ['evm']
      })
    ).toMatchObject({ type: 'credentials/software', action: 'preview' })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'credentials/software', action: 'preview',
        mnemonic: `${'abandon '.repeat(11)}about`,
        selectedNetworkFamilies: ['evm'],
        password: 'must-not-cross-the-preview-boundary'
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'credentials/private-key', action: 'preview',
        privateKey: `[${Array.from({ length: 64 }, (_, index) => index).join(',')}]`,
        chainFamily: 'solana'
      })
    ).toMatchObject({ type: 'credentials/private-key', action: 'preview', chainFamily: 'solana' })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'credentials/private-key', action: 'import',
        privateKey: `ed25519:${'1'.repeat(44)}`,
        chainFamily: 'near',
        displayName: 'Imported NEAR Wallet'
      })
    ).toMatchObject({ type: 'credentials/private-key', action: 'import', chainFamily: 'near' })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'credentials/private-key', action: 'preview',
        privateKey: '1'.repeat(6000),
        chainFamily: 'solana'
      })
    ).toMatchObject({ type: 'credentials/private-key', action: 'preview', chainFamily: 'solana' })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'credentials/private-key', action: 'preview',
        privateKey: '1'.repeat(6001),
        chainFamily: 'solana'
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/wallet', chain: 'zcash', action: 'resync',
        walletId: 'wallet-1',
        accountId: 'account-1',
        birthdayHeight: 3_000_000
      })
    ).toEqual({
      type: 'network/wallet', chain: 'zcash', action: 'resync',
      walletId: 'wallet-1',
      accountId: 'account-1',
      birthdayHeight: 3_000_000
    })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/wallet', chain: 'zcash', action: 'resync',
        walletId: 'wallet-1',
        accountId: 'account-1',
        birthdayHeight: 0
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'credentials/software', action: 'add',
        mode: 'restore',
        mnemonic: `${'abandon '.repeat(11)}about`,
        accountName: 'Imported Account'
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'credentials/software', action: 'add',
        mode: 'create',
        mnemonic: `${'abandon '.repeat(11)}about`,
        accountName: 'Created Account',
        password: 'must-not-cross-the-popup-boundary'
      })
    ).toThrow(/schema/i)
    expect(() => parseTrustedExtensionRuntimeMessage({ type: 'RECOVER_WALLET_SESSION' })).toThrow(
      /unsupported/i
    )
    expect(parseTrustedExtensionRuntimeMessage({ type: 'wallet/state' })).toMatchObject(
      { type: 'wallet/state' }
    )
    expect(parseTrustedExtensionRuntimeMessage({ type: 'wallet/auto-lock' })).toEqual({
      type: 'wallet/auto-lock'
    })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({ type: 'wallet/auto-lock', active: true })
    ).toThrow()
    expect(
      parseTrustedExtensionRuntimeMessage({ type: 'wallet/initialization' })
    ).toMatchObject({ type: 'wallet/initialization' })
    expect(parseTrustedExtensionRuntimeMessage({ type: 'activity/read' })).toEqual({
      type: 'activity/read'
    })
    expect(parseTrustedExtensionRuntimeMessage({ type: 'activity/read', action: 'read' })).toEqual({
      type: 'activity/read',
      action: 'read'
    })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'activity/read',
        action: 'refresh',
        executionMode: 'private',
        chainIds: ['eip155:1']
      })
    ).toEqual({
      type: 'activity/read',
      action: 'refresh',
      executionMode: 'private',
      chainIds: ['eip155:1']
    })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'activity/monitor', action: 'recheck-fast',
        family: 'evm'
      })
    ).toEqual({ type: 'activity/monitor', action: 'recheck-fast', family: 'evm' })
    expect(parseTrustedExtensionRuntimeMessage({ type: 'activity/read/bitcoin' })).toEqual({
      type: 'activity/read/bitcoin'
    })
    expect(
      parseTrustedExtensionRuntimeMessage({ type: 'activity/read/bitcoin', action: 'refresh' })
    ).toEqual({ type: 'activity/read/bitcoin', action: 'refresh' })
    expect(parseTrustedExtensionRuntimeMessage({ type: 'bitcoin/identity' })).toEqual({
      type: 'bitcoin/identity'
    })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({ type: 'activity/read', accountId: 'account-1' })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({ type: 'activity/read', action: 'cached' })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'activity/read/bitcoin',
        accountId: 'account-1'
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'receive/targets',
        walletId: 'wallet-1',
        accountId: 'account-1'
      })
    ).toEqual({
      type: 'receive/targets',
      walletId: 'wallet-1',
      accountId: 'account-1'
    })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'receive/targets',
        walletId: 'wallet-1'
      })
    ).toThrow(/schema/i)
    expect(parseTrustedExtensionRuntimeMessage({ type: 'network/list' })).toEqual({
      type: 'network/list'
    })
    expect(parseTrustedExtensionRuntimeMessage({ type: 'account/bitcoin-balances' })).toEqual({
      type: 'account/bitcoin-balances'
    })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'hardware/provisioning', action: 'keystone',
        credential: { schemaVersion: 2 },
        displayName: 'Keystone',
        password: 'global-password',
        birthdayHeight: 2_000_000
      })
    ).toMatchObject({ type: 'hardware/provisioning', action: 'keystone', displayName: 'Keystone' })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'hardware/provisioning', action: 'keystone',
        credential: { schemaVersion: 2 },
        displayName: 'Keystone',
        password: 'global-password',
        firmwareProfile: 'forged'
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/list',
        walletId: 'wallet-1'
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'account/bitcoin-balances',
        accountId: 'account-1'
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({ type: 'account', action: 'read' })
    ).toEqual({ type: 'account', action: 'read' })
    const allowanceRequest = {
      type: 'network/transfer', chain: 'evm', action: 'allowance',
      chainId: 'eip155:1',
      token: '0x1111111111111111111111111111111111111111',
      spender: '0x2222222222222222222222222222222222222222',
      expectedOwner: '0x3333333333333333333333333333333333333333',
      executionMode: 'private'
    }
    expect(parseTrustedExtensionRuntimeMessage(allowanceRequest)).toEqual(allowanceRequest)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({ ...allowanceRequest, token: 'not-an-address' })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({ type: 'account/assets', action: 'refresh' })
    ).toEqual({ type: 'account/assets', action: 'refresh' })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'account/assets',
        action: 'refresh',
        forceDiscovery: true
      })
    ).toEqual({ type: 'account/assets', action: 'refresh', forceDiscovery: true })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'account/assets',
        action: 'refresh',
        chainIds: ['eip155:1', 'near:mainnet']
      })
    ).toEqual({
      type: 'account/assets',
      action: 'refresh',
      chainIds: ['eip155:1', 'near:mainnet']
    })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'account/assets',
        action: 'refresh',
        chainIds: ['eip155:1', 'eip155:1']
      })
    ).toThrow(/schema/i)
    const portfolioUpdate = {
      type: 'account/assets/updated',
      walletId: 'wallet-1',
      accountId: 'account-1',
      network: 'mainnet',
      channel: 'bitcoin',
      epoch: 1000,
      revision: 1
    }
    expect(parseTrustedExtensionRuntimeMessage(portfolioUpdate)).toEqual(portfolioUpdate)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'account/assets/updated',
        walletId: 'wallet-1'
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({ type: 'account/assets', action: 'write' })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({ type: 'account', action: 'write' })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'account',
        action: 'refresh',
        chainId: 'eip155:1'
      })
    ).toThrow(/schema/i)
    const transferIntent = {
      assetId: 'eip155:1/slip44:60',
      recipient: '0x2222222222222222222222222222222222222222',
      amountRaw: '1'
    }
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'estimate-fee',
        intent: transferIntent,
        feeSelection: { kind: 'tier', tier: 'fast' },
        executionMode: 'main'
      })
    ).toEqual({
      type: 'network/transfer', chain: 'evm', action: 'estimate-fee',
      intent: transferIntent,
      feeSelection: { kind: 'tier', tier: 'fast' },
      executionMode: 'main'
    })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'estimate-fee',
        intent: transferIntent,
        nearIntentsBinding: {}
      })
    ).toThrow(/schema/i)
    const nearIntentsBinding = {
      schemaVersion: 1,
      provider: 'near-intents',
      kind: 'swap'
    }
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'prepare',
        intent: transferIntent,
        feeTier: 'fast',
        executionMode: 'private'
      })
    ).toEqual({
      type: 'network/transfer', chain: 'evm', action: 'prepare',
      intent: transferIntent,
      feeTier: 'fast',
      executionMode: 'private'
    })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'prepare',
        intent: transferIntent,
        executionMode: 'scoped'
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'prepare',
        intent: transferIntent,
        feeTier: 'instant'
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'prepare',
        intent: transferIntent,
        feeSelection: { kind: 'custom', maxPriorityFeePerGasWei: '1500000000' }
      })
    ).toEqual({
      type: 'network/transfer', chain: 'evm', action: 'prepare',
      intent: transferIntent,
      feeSelection: { kind: 'custom', maxPriorityFeePerGasWei: '1500000000' }
    })
    const customSelection = {
      kind: 'custom',
      maxPriorityFeePerGasWei: '1500000000',
      maxFeePerGasWei: '10000000000',
      gasLimit: '25000'
    }
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'prepare',
        intent: transferIntent,
        feeSelection: customSelection
      })
    ).toEqual({
      type: 'network/transfer', chain: 'evm', action: 'prepare',
      intent: transferIntent,
      feeSelection: customSelection
    })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'prepare',
        intent: transferIntent,
        feeSelection: { kind: 'legacy', gasPriceWei: '1000000000', gasLimit: '25000' }
      })
    ).toEqual({
      type: 'network/transfer', chain: 'evm', action: 'prepare',
      intent: transferIntent,
      feeSelection: { kind: 'legacy', gasPriceWei: '1000000000', gasLimit: '25000' }
    })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'prepare',
        intent: transferIntent,
        feeSelection: { kind: 'custom', maxPriorityFeePerGasWei: '0' }
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'prepare',
        intent: transferIntent,
        feeSelection: { kind: 'tier', tier: 'fast', forged: true }
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'prepare',
        intent: transferIntent,
        nearIntentsBinding
      })
    ).toEqual({ type: 'network/transfer', chain: 'evm', action: 'prepare', intent: transferIntent, nearIntentsBinding })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'prepare',
        intent: transferIntent,
        nearIntentsBinding: 'forged'
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'pending',
        transactionId: 'transaction:evm:1'
      })
    ).toEqual({ type: 'network/transfer', chain: 'evm', action: 'pending', transactionId: 'transaction:evm:1' })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'approve',
        transactionId: 'transaction:evm:1',
        payloadFingerprint: 'a'.repeat(64)
      })
    ).toMatchObject({ type: 'network/transfer', chain: 'evm', action: 'approve', transactionId: 'transaction:evm:1' })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'reject',
        transactionId: 'transaction:evm:1'
      })
    ).toEqual({ type: 'network/transfer', chain: 'evm', action: 'reject', transactionId: 'transaction:evm:1' })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'resume',
        transactionId: 'transaction:evm:1'
      })
    ).toEqual({ type: 'network/transfer', chain: 'evm', action: 'resume', transactionId: 'transaction:evm:1' })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'approve',
        transactionId: 'transaction:evm:1',
        payloadFingerprint: `0x${'a'.repeat(64)}`
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'prepare',
        intent: transferIntent,
        chainAccountId: 'forged'
      })
    ).toThrow(/schema/i)
    const bitcoinQuoteIntent = {
      recipient: 'bc1qdestination',
      amount: { mode: 'exact', valueSats: '1000' }
    }
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'bitcoin', action: 'prepare',
        intent: bitcoinQuoteIntent,
        nearIntentsBinding,
        feeTier: 'low',
        bitcoinAddressType: 'p2tr'
      })
    ).toEqual({
      type: 'network/transfer', chain: 'bitcoin', action: 'prepare',
      intent: bitcoinQuoteIntent,
      nearIntentsBinding,
      feeTier: 'low',
      bitcoinAddressType: 'p2tr'
    })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'bitcoin', action: 'prepare',
        intent: bitcoinQuoteIntent,
        feeTier: 'economy'
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'bitcoin', action: 'prepare',
        intent: bitcoinQuoteIntent,
        bitcoinAddressType: 'p2wsh'
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'bitcoin', action: 'prepare',
        intent: bitcoinQuoteIntent,
        nearIntentsBinding: null
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'account/remove',
        walletId: 'wallet-1',
        accountId: 'account-1'
      })
    ).toMatchObject({
      type: 'account/remove',
      walletId: 'wallet-1',
      accountId: 'account-1'
    })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'account/remove',
        walletId: 'wallet-1'
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'account/rename',
        walletId: 'wallet-1',
        accountId: 'account-1',
        displayName: 'Trading Account'
      })
    ).toEqual({
      type: 'account/rename',
      walletId: 'wallet-1',
      accountId: 'account-1',
      displayName: 'Trading Account'
    })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'account/pin',
        walletId: 'wallet-1',
        accountId: 'account-1',
        pinned: true
      })
    ).toMatchObject({ type: 'account/pin', pinned: true })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'account/hide',
        walletId: 'wallet-1',
        accountId: 'account-1',
        hidden: false
      })
    ).toMatchObject({ type: 'account/hide', hidden: false })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'account/pin',
        walletId: 'wallet-1',
        accountId: 'account-1',
        pinned: 'true'
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'wallet/rename',
        walletId: 'wallet-1',
        displayName: 'Daily Hardware'
      })
    ).toEqual({
      type: 'wallet/rename',
      walletId: 'wallet-1',
      displayName: 'Daily Hardware'
    })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'wallet/rename',
        walletId: 'wallet-1',
        displayName: 'Daily Hardware',
        password: 'must-not-cross-runtime'
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'wallet/reset',
        walletId: 'wallet-1'
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'credentials/password', action: 'change',
        currentPassword: 'old-password',
        newPassword: 'new-password'
      })
    ).toMatchObject({ type: 'credentials/password', action: 'change' })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'credentials/password', action: 'change',
        currentPassword: 'old-password',
        newPassword: 'new-password',
        walletId: 'forged-wallet'
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'wallet/unlock',
        password: 'x'.repeat(4_097)
      })
    ).toMatchObject({ type: 'wallet/unlock' })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'wallet/unlock',
        password: 'x'.repeat(1024 * 1024 + 1)
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'platform/log', action: 'worker',
        level: 'trace',
        message: 'forged level'
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'platform/log', action: 'forward',
        payload: { level: 'warn', walletId: 'wallet-1', message: 'diagnostic' }
      })
    ).toMatchObject({ type: 'platform/log', action: 'forward' })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'platform/log', action: 'forward',
        payload: { level: 'warn', walletId: 'wallet-1', message: 'diagnostic', args: [] }
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'FORWARD_LOG',
        payload: { level: 'log', args: [] }
      })
    ).toThrow(/unsupported/i)
  })

  test('accepts only bounded Noir events emitted by the service worker', () => {
    expect(
      parseNoirRuntimeEventMessage({
        type: 'dapp/event',
        chainId: 'zcash',
        eventName: 'accountsChanged',
        data: [{ accountId: 'account-1' }]
      })
    ).toMatchObject({ chainId: 'zcash', eventName: 'accountsChanged' })
    expect(
      parseNoirRuntimeEventMessage({
        type: 'dapp/event',
        chainId: 'evm',
        eventName: 'connect',
        data: { chainId: '0x1' }
      })
    ).toMatchObject({ chainId: 'evm', eventName: 'connect' })
    expect(() =>
      parseNoirRuntimeEventMessage({
        type: 'dapp/event',
        chainId: 'zcash',
        eventName: 'privateKeyChanged',
        data: null
      })
    ).toThrow(/invalid/i)
    expect(() =>
      parseNoirRuntimeEventMessage({
        type: 'dapp/event',
        chainId: 'zcash',
        eventName: 'chainChanged',
        data: null,
        origin: 'https://forged.example'
      })
    ).toThrow(/invalid/i)
    let nested = {}
    for (let depth = 0; depth < 20; depth += 1) nested = { nested }
    expect(() =>
      parseNoirRuntimeEventMessage({
        type: 'dapp/event',
        chainId: 'zcash',
        eventName: 'accountsChanged',
        data: nested
      })
    ).toThrow(/limits/i)
  })

  test('binds approval and hardware results to one request shape', () => {
    expect(
      parseDAppApprovalResultMessage(
        {
          type: 'dapp/approval-result',
          requestId: 'request-1',
          success: true,
          marginalFeeZats: 5000,
          feeQuoteId: 'quote-1',
          feeTier: 'standard',
          feeZats: 10000,
          transferPrivacyRevision: 0
        },
        'request-1'
      )
    ).toMatchObject({
      feeQuoteId: 'quote-1',
      feeTier: 'standard',
      marginalFeeZats: 5000,
      transferPrivacyRevision: 0
    })
    for (const transferPrivacyRevision of [-1, 0.5, '1']) {
      expect(() =>
        parseDAppApprovalResultMessage(
          {
            type: 'dapp/approval-result',
            requestId: 'request-1',
            success: true,
            transferPrivacyRevision
          },
          'request-1'
        )
      ).toThrow(/revision/i)
    }
    expect(
      parseDAppApprovalResultMessage(
        {
          type: 'dapp/approval-result',
          requestId: 'request-1',
          success: true,
          selectedIds: ['account-1']
        },
        'request-1'
      )
    ).toMatchObject({ success: true, selectedIds: ['account-1'] })
    expect(() =>
      parseDAppApprovalResultMessage(
        {
          type: 'dapp/approval-result',
          requestId: 'request-1',
          success: false,
          selectedIds: ['account-1']
        },
        'request-1'
      )
    ).toThrow(/rejected/i)
    expect(() =>
      parseDAppApprovalResultMessage(
        {
          type: 'dapp/approval-result',
          requestId: 'request-1',
          success: false,
          feeQuoteId: 'quote-1'
        },
        'request-1'
      )
    ).toThrow(/rejected/i)
    expect(() =>
      parseDAppApprovalResultMessage(
        {
          type: 'dapp/approval-result',
          requestId: 'request-2',
          success: true
        },
        'request-1'
      )
    ).toThrow(/invalid/i)

    expect(
      parseHardwareSignResultMessage(
        {
          type: 'hardware/sign-result',
          requestId: 'request-1',
          success: true,
          txHash: 'tx-hash'
        },
        'request-1'
      )
    ).toMatchObject({ success: true, txHash: 'tx-hash' })
    expect(() =>
      parseHardwareSignResultMessage(
        {
          type: 'hardware/sign-result',
          requestId: 'request-1',
          success: true,
          txHash: 'tx-hash',
          error: 'forged'
        },
        'request-1'
      )
    ).toThrow(/invalid/i)
  })

  test('admits a cross-chain Withdraw quote through the extension-page runtime gate', () => {
    const message = {
      type: 'swap/quote', action: 'rhea',
      purpose: 'private-cross-chain-withdraw',
      request: {
        fromChain: '8453',
        toChain: '1',
        tokenIn: {
          chain: '8453',
          address: 'nep141:base.omft.near',
          symbol: 'ETH',
          decimals: 18,
          isNative: true
        },
        tokenOut: {
          chain: '1',
          address: `0x${'0'.repeat(40)}`,
          symbol: 'ETH',
          decimals: 18,
          isNative: true
        },
        amountIn: '10000000000000',
        slippageBps: 100,
        sender: `0x${'1'.repeat(40)}`,
        recipient: `0x${'2'.repeat(40)}`,
        confidentiality: 'basic'
      }
    }
    expect(parseTrustedExtensionRuntimeMessage(message)).toEqual(message)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({ ...message, purpose: `${message.purpose}-other` })
    ).toThrow(/schema/i)
    expect(
      isTrustedRuntimeMessageSender(
        message.type,
        { id: extensionId, url: `chrome-extension://${extensionId}/index.html` },
        extensionId
      )
    ).toBe(true)
    expect(
      isTrustedRuntimeMessageSender(
        message.type,
        { id: extensionId, url: 'https://example.test', tab: { id: 1 } },
        extensionId
      )
    ).toBe(false)
  })

  test('accepts only bounded extension-page RHEA Swap requests', () => {
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'swap/rhea-tokens',
        direction: 'from',
        tokenListChainIds: [1, 900010]
      })
    ).toEqual({
      type: 'swap/rhea-tokens',
      direction: 'from',
      tokenListChainIds: [1, 900010]
    })

    const request = {
      fromChain: 'zcash',
      toChain: '1',
      tokenIn: { chain: 'zcash', address: 'nep141:zec.omft.near' },
      tokenOut: { chain: '1', address: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48' },
      amountIn: '100000000',
      slippageBps: 100,
      sender: 't1Sender',
      recipient: '0x1111111111111111111111111111111111111111'
    }
    expect(parseTrustedExtensionRuntimeMessage({ type: 'swap/quote', action: 'rhea', request })).toEqual({
      type: 'swap/quote', action: 'rhea',
      request
    })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'swap/quote', action: 'rhea',
        request,
        purpose: 'wallet-swap',
        zcashFundingSource: 'shielded'
      })
    ).toMatchObject({ zcashFundingSource: 'shielded' })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'swap/quote', action: 'rhea',
        request,
        purpose: 'wallet-swap',
        zcashFundingSource: 'private'
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'swap/quote', action: 'rhea',
        request,
        purpose: 'private-swap'
      })
    ).toMatchObject({ purpose: 'private-swap' })
    for (const purpose of ['private-transfer', 'private-cross-chain-send', 'public-private-send']) {
      expect(
        parseTrustedExtensionRuntimeMessage({ type: 'swap/quote', action: 'rhea', request, purpose })
      ).toMatchObject({ purpose })
    }
    expect(() =>
      parseTrustedExtensionRuntimeMessage({ type: 'swap/quote', action: 'rhea', request, purpose: 'transfer' })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'swap/quote', action: 'prepare',
        quoteHandle: 'rhea-quote:session_1'
      })
    ).toMatchObject({ type: 'swap/quote', action: 'prepare' })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'swap/evm', action: 'plan',
        quoteHandle: 'rhea-quote:session_1'
      })
    ).toMatchObject({ type: 'swap/evm', action: 'plan' })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'swap/signature', action: 'plan', chain: 'evm',
        quoteHandle: 'rhea-quote:session_1'
      })
    ).toMatchObject({ type: 'swap/signature', action: 'plan', chain: 'evm' })
    const rheaSwapBinding = {
      schemaVersion: 1,
      provider: 'rhea-cross-chain-dex',
      kind: 'swap',
      quoteHandle: 'rhea-quote:session_1',
      executionId: 'execution-one',
      router: 'one-inch',
      sourceTarget: '0x1111111111111111111111111111111111111111',
      sender: '0x1111111111111111111111111111111111111111',
      originAmountRaw: '1000',
      expiresAt: 2_000,
      isCrossChain: true,
      origin: {
        chainId: 'eip155:1',
        assetId: 'eip155:1/slip44:60',
        protocolChainId: '1',
        protocolAssetId: 'native'
      },
      destination: {
        chainId: 'zcash:mainnet',
        assetId: 'zcash:mainnet/slip44:133',
        protocolChainId: 'zcash',
        protocolAssetId: 'nep141:zec.omft.near',
        recipient: 'u1destination',
        expectedAmountRaw: '900',
        minimumAmountRaw: '850'
      }
    }
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'swap/signature', action: 'prepare', chain: 'evm',
        quoteHandle: 'rhea-quote:session_1',
        binding: rheaSwapBinding
      })
    ).toMatchObject({ type: 'swap/signature', action: 'prepare', chain: 'evm', binding: rheaSwapBinding })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'swap/signature', action: 'confirm', chain: 'evm',
        quoteHandle: 'rhea-quote:session_1',
        payloadFingerprint: 'a'.repeat(64)
      })
    ).toMatchObject({ type: 'swap/signature', action: 'confirm', chain: 'evm' })
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'swap/signature', action: 'cancel', chain: 'evm',
        quoteHandle: 'rhea-quote:session_1'
      })
    ).toMatchObject({ type: 'swap/signature', action: 'cancel', chain: 'evm' })
    for (const family of ['solana', 'near']) {
      expect(
        parseTrustedExtensionRuntimeMessage({
          type: `swap/${family}`,
          action: 'prepare',
          quoteHandle: 'rhea-quote:session_1',
          binding: rheaSwapBinding
        })
      ).toMatchObject({ type: `swap/${family}`, action: 'prepare' })
      expect(
        parseTrustedExtensionRuntimeMessage({
          type: `swap/${family}`,
          action: 'confirm',
          quoteHandle: 'rhea-quote:session_1',
          payloadFingerprint: 'b'.repeat(64)
        })
      ).toMatchObject({ type: `swap/${family}`, action: 'confirm' })
      expect(
        parseTrustedExtensionRuntimeMessage({
          type: `swap/${family}`,
          action: 'cancel',
          quoteHandle: 'rhea-quote:session_1'
        })
      ).toMatchObject({ type: `swap/${family}`, action: 'cancel' })
    }
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'SUBMIT_RHEA_SWAP_ORDER',
        quoteHandle: 'rhea-quote:session_1',
        signature: `0x${'ab'.repeat(65)}`
      })
    ).toThrow(/unsupported/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'swap/signature', action: 'prepare', chain: 'evm',
        quoteHandle: 'rhea-quote:session_1',
        binding: { ...rheaSwapBinding, sourceTarget: '0x2222222222222222222222222222222222222222' },
        signature: `0x${'ab'.repeat(65)}`
      })
    ).toThrow(/schema/i)
    expect(
      parseTrustedExtensionRuntimeMessage({
        type: 'network/transfer', chain: 'evm', action: 'prepare-contract',
        intent: {},
        rheaSwapBinding: {},
        feeTier: 'standard'
      })
    ).toMatchObject({ type: 'network/transfer', chain: 'evm', action: 'prepare-contract' })
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'swap/rhea-tokens',
        direction: 'from',
        tokenListChainIds: [1, 1]
      })
    ).toThrow(/schema/i)
    expect(() =>
      parseTrustedExtensionRuntimeMessage({
        type: 'swap/quote', action: 'rhea',
        request: { ...request, appFees: [{ recipient: 'forged', fee: 20 }] }
      })
    ).toThrow(/schema/i)
  })
})

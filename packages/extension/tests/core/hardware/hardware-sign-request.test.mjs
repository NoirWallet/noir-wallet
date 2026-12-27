import { test } from 'node:test'
import { expect } from '@playwright/test'
import { bindHardwareAdapters, signingAdapter } from '../../../src/background/hardware/registry.ts'
import {
  bindHardwarePcztSubmission as bindSubmission,
  signedPcztAdapter
} from '../../../src/infrastructure/keyring/zcash-device-adapter.ts'
import { testDevice } from './test-device.mjs'
import { buildHardwarePczt, proveHardwarePczt } from '../../../src/infrastructure/keyring/hardware-pczt.ts'

import {
  consumePreparedHardwareSignRequest,
  isHardwareSignRequestFresh,
  openHardwareSignTab,
  parsePreparedHardwareSignRequest,
  parseHardwareSignRequest,
  readHardwareSignRequest,
  writePreparedHardwareSignRequest
} from '../../../src/lib/hardware-tab.ts'

const device = bindHardwareAdapters({
  ledger: signingAdapter('ledger'),
  keystone: signingAdapter('keystone'),
  [testDevice.vendor]: {
    zcash: {
      ...signedPcztAdapter,
      bindSubmission(message) {
        if (
          message.type !== 'SUBMIT_HARDWARE_PCZT' ||
          !message.signedPcztBase64.startsWith('TEST:')
        )
          return
        return () => async () => message.signedPcztBase64.slice(5)
      }
    }
  }
})
const resolve = vendor => device(vendor)?.zcash
const bindHardwarePcztSubmission = (message, prepared) => bindSubmission(message, prepared, resolve)

test('PCZT failures retain their stage and never submit an unparsed or uncombined transaction', async () => {
  for (const [failedStage, code] of [
    ['parse-wallet', 'HW-PCZT-01'],
    ['parse-device', 'HW-PCZT-02'],
    ['combine', 'HW-PCZT-03'],
    ['prove-send', 'HW-PCZT-04'],
    [null, null]
  ]) {
    let sent = 0
    const freed = []
    const original = 'Invalid(DeserializeUnexpectedEnd)'
    const failAt = stage => {
      if (stage === failedStage) throw original
    }
    const combined = {
      free: () => {
        throw new Error('WASM already owns this object')
      }
    }
    const full = {
      free: () => freed.push('wallet'),
      combine: () => {
        failAt('combine')
        return combined
      }
    }
    const signed = { free: () => freed.push('device') }
    const handoff = bindHardwarePcztSubmission(
      { type: 'SUBMIT_HARDWARE_PCZT', signedPcztBase64: 'TEST:aWprbA==' },
      parsePreparedHardwareSignRequest({
        vendor: testDevice.vendor,
        fullPcztBase64: 'YWJjZA==',
        request: {
          kind: 'send',
          walletId: 'wallet-1',
          accountId: 'account-1',
          to: 'u1recipient',
          amount: '1',
          fundingSource: 'shielded',
          createdAt: 1000
        }
      })
    )
    expect(handoff.vendor).toBe(testDevice.vendor)
    const submitted = await handoff.prepareSignature()({})
    const submission = proveHardwarePczt({
      readFull: () => {
        expect(handoff.prepared.fullPcztBase64).toBe('YWJjZA==')
        failAt('parse-wallet')
        return full
      },
      readSigned: () => {
        expect(submitted).toBe('aWprbA==')
        failAt('parse-device')
        return signed
      },
      proveAndSend: async value => {
        expect(value).toBe(combined)
        sent += 1
        failAt('prove-send')
        return 'synthetic-transaction-id'
      }
    })
    if (failedStage) await expect(submission).rejects.toThrow(`[${code}] ${original}`)
    else await expect(submission).resolves.toBe('synthetic-transaction-id')
    expect(sent).toBe(failedStage === null || failedStage === 'prove-send' ? 1 : 0)
    expect(freed).toEqual(
      failedStage === 'parse-wallet'
        ? []
        : failedStage === 'parse-device'
          ? ['wallet']
          : ['device', 'wallet']
    )
  }
})

test('hardware PCZT build requires a real fee before opening signing', async () => {
  const pair = { full: 'full-pczt', redacted: 'redacted-pczt' }
  const base = {
    walletId: 'wallet-1',
    accountId: 'account-1',
    to: 'u1recipient',
    amount: '1',
    marginalFeeZats: 20_000,
    feeQuoteId: 'quote-1'
  }
  for (const scenario of [
    { keySource: 'keystone', kind: 'send', maxTransfer: false },
    { keySource: 'ledger', kind: 'send', maxTransfer: true },
    { keySource: 'ledger', kind: 'shield', maxTransfer: false }
  ]) {
    const walletCore = {
      pcztCreate: async () => pair,
      pcztShieldCreate: async () => pair,
      pcztLedgerPayload: async () => ({ signingPayload: 'test' }),
      estimateMaxTransfer: async () => ({ maxAmountZats: '100000000', feeZats: '25000' }),
      estimateTransferFee: async () => {
        throw new Error('fee estimate unavailable')
      },
      estimateShieldFee: async () => {
        throw new Error('fee estimate unavailable')
      }
    }
    await expect(
      buildHardwarePczt(
        walletCore,
        {
          ...base,
          kind: scenario.kind,
          fundingSource: scenario.kind === 'shield' ? 'transparent' : 'shielded',
          maxTransfer: scenario.maxTransfer
        },
        scenario.keySource,
        0,
        resolve
      )
    ).rejects.toThrow('fee estimate unavailable')
  }
  for (const vendor of ['keystone', testDevice.vendor]) {
    const result = await buildHardwarePczt(
      { pcztCreate: async () => pair, estimateTransferFee: async () => ({ feeZats: '37500' }) },
      { ...base, kind: 'send', fundingSource: 'shielded' },
      vendor,
      0,
      resolve
    )
    expect(result.prepared).toMatchObject({ vendor, fullPcztBase64: pair.full })
    expect(result.review).toMatchObject({ vendor, feeZats: '37500', redacted: pair.redacted })
    expect(result.review).not.toHaveProperty('fullPcztBase64')
  }
})

test.describe('Hardware sign request handoff', () => {
  test('binds Ledger signatures to a redacted PCZT and a transparent funding request', async () => {
    const request = parseHardwareSignRequest({
      kind: 'send',
      walletId: 'ledger-wallet',
      accountId: 'ledger-account',
      to: 'u1recipient',
      amount: '1',
      memo: 'Private memo',
      fundingSource: 'transparent',
      maxTransfer: true,
      marginalFeeZats: 20_000,
      feeQuoteId: 'quote-1',
      feeTier: 'fast',
      createdAt: 1_000
    })
    expect(request.fundingSource).toBe('transparent')
    expect(request.maxTransfer).toBe(true)
    expect(request.memo).toBe('Private memo')
    expect(request.feeQuoteId).toBe('quote-1')
    expect(request.feeTier).toBe('fast')
    const prepared = parsePreparedHardwareSignRequest({
      request,
      fullPcztBase64: 'YWJjZA==',
      redactedPcztBase64: 'ZWZnaA==',
      vendor: 'ledger'
    })
    expect(prepared).toMatchObject({ vendor: 'ledger', request })
    const signatures = { orchard: [], transparentInputSigs: [], ironwood: [] }
    const ledger = { type: 'SUBMIT_LEDGER_SIGNATURES', signatures }
    const keystone = { type: 'SUBMIT_HARDWARE_PCZT', signedPcztBase64: 'aWprbA==' }
    const binding = bindHardwarePcztSubmission(ledger, prepared)
    expect(binding.retryable).toBe(false)
    const resolveSigned = binding.prepareSignature(7)
    await expect(
      resolveSigned({
        async pcztApplyLedgerSignatures(redacted, index, received) {
          expect(redacted).toBe(prepared.redactedPcztBase64)
          expect(index).toBe(7)
          expect(received).toEqual(signatures)
          return 'signed-pczt'
        }
      })
    ).resolves.toBe('signed-pczt')
    expect(bindHardwarePcztSubmission(keystone, prepared)).toMatchObject({
      error: expect.any(Error),
      retryable: false
    })
    const legacy = {
      request: { ...request, fundingSource: 'shielded' },
      fullPcztBase64: 'YWJjZA=='
    }
    expect(bindHardwarePcztSubmission(ledger, legacy)).toMatchObject({
      error: expect.any(Error),
      retryable: true
    })
    const direct = bindHardwarePcztSubmission(keystone, legacy)
    expect(
      bindHardwarePcztSubmission(keystone, { ...legacy, vendor: testDevice.vendor }).error
    ).toBeDefined()
    expect(bindSubmission(keystone, legacy, () => undefined).error).toBeDefined()
    const independent = bindHardwarePcztSubmission(
      { ...keystone, signedPcztBase64: 'TEST:' + keystone.signedPcztBase64 },
      {
        ...legacy,
        vendor: testDevice.vendor
      }
    )
    expect(independent.vendor).toBe(testDevice.vendor)
    await expect(independent.prepareSignature()()).resolves.toBe(keystone.signedPcztBase64)
    expect(
      bindHardwarePcztSubmission(ledger, { ...legacy, vendor: testDevice.vendor }).error
    ).toBeDefined()
    expect(direct.vendor).toBe('keystone')
    await expect(direct.prepareSignature(7)({})).resolves.toBe(keystone.signedPcztBase64)
    expect(() =>
      parsePreparedHardwareSignRequest({
        request,
        fullPcztBase64: 'YWJjZA==',
        vendor: 'ledger'
      })
    ).toThrow('Invalid redacted hardware PCZT')
    expect(() =>
      parseHardwareSignRequest({ ...request, kind: 'shield', maxTransfer: undefined })
    ).toThrow('Invalid hardware funding source')
    expect(() => parseHardwareSignRequest({ ...request, maxTransfer: 'true' })).toThrow(
      'Invalid hardware maximum transfer'
    )
    expect(() => parseHardwareSignRequest({ ...request, feeQuoteId: '' })).toThrow()
  })
  test('consumes one prepared session request and full PCZT exactly once', async () => {
    const originalChrome = globalThis.chrome
    const createdAt = Date.now()
    const request = {
      kind: 'send',
      walletId: 'wallet-1',
      accountId: 'account-1',
      to: 'u1recipient',
      amount: '1',
      createdAt
    }
    const storage = new Map([
      ['hw_sign_request-1', request],
      [
        'hw_sign_prepared_request-1',
        {
          request,
          fullPcztBase64: 'YWJjZA=='
        }
      ]
    ])
    globalThis.chrome = {
      storage: {
        session: {
          get: async keys =>
            Object.fromEntries(
              (Array.isArray(keys) ? keys : [keys]).map(key => [key, storage.get(key)])
            ),
          remove: async key => {
            for (const item of Array.isArray(key) ? key : [key]) storage.delete(item)
          }
        }
      }
    }

    try {
      await expect(consumePreparedHardwareSignRequest('request-1')).resolves.toMatchObject({
        request: { walletId: 'wallet-1', accountId: 'account-1' },
        fullPcztBase64: 'YWJjZA=='
      })
      await expect(consumePreparedHardwareSignRequest('request-1')).resolves.toBeNull()
      await expect(readHardwareSignRequest('request-1')).resolves.toBeNull()
    } finally {
      if (originalChrome === undefined) delete globalThis.chrome
      else globalThis.chrome = originalChrome
    }
  })

  test('does not return a prepared request when session removal fails', async () => {
    const originalChrome = globalThis.chrome
    const createdAt = Date.now()
    const prepared = {
      request: {
        kind: 'send',
        walletId: 'wallet-1',
        accountId: 'account-1',
        to: 'u1recipient',
        amount: '1',
        createdAt
      },
      fullPcztBase64: 'YWJjZA=='
    }
    globalThis.chrome = {
      storage: {
        session: {
          get: async keys =>
            Object.fromEntries(
              (Array.isArray(keys) ? keys : [keys]).map(key => [
                key,
                key.startsWith('hw_sign_prepared_') ? prepared : prepared.request
              ])
            ),
          remove: async () => {
            throw new Error('session write failed')
          }
        }
      }
    }

    try {
      await expect(consumePreparedHardwareSignRequest('request-1')).rejects.toThrow(
        'session write failed'
      )
    } finally {
      if (originalChrome === undefined) delete globalThis.chrome
      else globalThis.chrome = originalChrome
    }
  })

  test('stores the full PCZT only in the prepared Background binding', async () => {
    const originalChrome = globalThis.chrome
    const stored = new Map()
    const createdAt = Date.now()
    globalThis.chrome = {
      storage: {
        session: {
          set: async values => {
            for (const [key, value] of Object.entries(values)) stored.set(key, value)
          }
        }
      }
    }

    try {
      await writePreparedHardwareSignRequest('request-1', {
        request: {
          kind: 'send',
          walletId: 'wallet-1',
          accountId: 'account-1',
          to: 'u1recipient',
          amount: '1',
          createdAt
        },
        fullPcztBase64: 'YWJjZA=='
      })
      expect(stored.get('hw_sign_prepared_request-1')).toMatchObject({
        fullPcztBase64: 'YWJjZA=='
      })
    } finally {
      if (originalChrome === undefined) delete globalThis.chrome
      else globalThis.chrome = originalChrome
    }
  })

  test('removes a request when its signing tab cannot be created', async () => {
    const originalChrome = globalThis.chrome
    const removed = []
    globalThis.chrome = {
      runtime: {
        getURL: path => `chrome-extension://wallet/${path}`
      },
      storage: {
        session: {
          set: async () => {},
          remove: async keys => removed.push(keys)
        }
      },
      tabs: {
        create: async () => {
          throw new Error('tab creation failed')
        }
      }
    }

    try {
      await expect(
        openHardwareSignTab({
          kind: 'send',
          walletId: 'wallet-1',
          accountId: 'account-1',
          to: 'u1recipient',
          amount: '1'
        })
      ).rejects.toThrow('tab creation failed')
      expect(removed).toHaveLength(1)
      expect(removed[0]).toHaveLength(2)
      expect(removed[0][0]).toMatch(/^hw_sign_/)
      expect(removed[0][1]).toMatch(/^hw_sign_prepared_/)
    } finally {
      if (originalChrome === undefined) delete globalThis.chrome
      else globalThis.chrome = originalChrome
    }
  })

  test('rejects malformed, cross-kind, and future session requests', () => {
    const request = {
      kind: 'send',
      walletId: 'wallet-1',
      accountId: 'account-1',
      to: 'u1recipient',
      amount: '1',
      createdAt: 1_000
    }
    expect(parseHardwareSignRequest(request)).toEqual(request)
    expect(() => parseHardwareSignRequest({ ...request, unknown: true })).toThrow(
      'Invalid hardware signing request'
    )
    expect(() => parseHardwareSignRequest({ ...request, kind: 'shield' })).toThrow(
      'Invalid hardware signing request fields'
    )
    expect(() => parseHardwareSignRequest({ ...request, dappRequestId: 'request-1' })).toThrow(
      'Invalid hardware dApp request binding'
    )
    expect(isHardwareSignRequestFresh(request, 1_001)).toBe(true)
    expect(isHardwareSignRequestFresh(request, 999)).toBe(false)
  })

  test('preserves the Confidential order and its deadline in the hardware signing request', () => {
    const order = {
      depositAddress: 't1deposit',
      viewer: {
        chainFamily: 'evm',
        walletAddress: '0x0000000000000000000000000000000000000001',
        signingMode: 'public'
      }
    }
    const request = {
      kind: 'swap',
      walletId: 'wallet-1',
      accountId: 'account-1',
      amount: '1',
      to: order.depositAddress,
      fundingSource: 'transparent',
      createdAt: 1_000,
      quoteBinding: {
        provider: 'near-intents',
        userAction: 'swap',
        recipientType: 'CONFIDENTIAL_INTENTS',
        fundingSource: 'transparent',
        depositAddress: order.depositAddress,
        oneClickOrder: order,
        deadline: 2_000
      }
    }
    const parsed = parsePreparedHardwareSignRequest({
      request: parseHardwareSignRequest(request),
      fullPcztBase64: 'YWJjZA=='
    }).request
    expect(parsed.quoteBinding.oneClickOrder).toEqual(order)
    expect(isHardwareSignRequestFresh(parsed, 1_999)).toBe(true)
    expect(isHardwareSignRequestFresh(parsed, 2_000)).toBe(false)
    expect(() =>
      parseHardwareSignRequest({
        ...request,
        quoteBinding: {
          ...request.quoteBinding,
          oneClickOrder: { ...order, depositAddress: 't1different' }
        }
      })
    ).toThrow('Invalid hardware 1Click order binding')
  })

  test('accepts only the supported field combinations for every Zcash flow', () => {
    const base = { walletId: 'wallet-1', accountId: 'account-1', amount: '1', createdAt: 1_000 }
    expect(parseHardwareSignRequest({ ...base, kind: 'shield' })).toMatchObject({ kind: 'shield' })
    expect(
      parseHardwareSignRequest({ ...base, kind: 'unshield', to: 't1transparent' })
    ).toMatchObject({ kind: 'unshield', to: 't1transparent' })
    expect(() => parseHardwareSignRequest({ ...base, kind: 'unshield' })).toThrow(
      'Invalid hardware signing request fields'
    )
    const send = {
      ...base,
      kind: 'send',
      to: 'u1recipient',
      memo: '',
      dappRequestId: 'dapp-request-1',
      origin: 'https://dapp.example',
      authorizationRevision: 7
    }
    expect(parseHardwareSignRequest(send)).toEqual(send)
    expect(() => parseHardwareSignRequest({ ...send, authorizationRevision: undefined })).toThrow(
      'Invalid hardware dApp request binding'
    )
    expect(() =>
      parseHardwareSignRequest({ ...send, origin: JSON.stringify([send.origin, send.origin]) })
    ).toThrow(/origin/i)
    expect(
      parseHardwareSignRequest({
        ...base,
        kind: 'swap',
        to: 'u1deposit',
        displayTo: '0xrecipient',
        quoteBinding: {
          provider: 'rhea-cross-chain-dex',
          userAction: 'transfer',
          depositAddress: 'u1deposit',
          originAsset: 'nep141:zec',
          destinationAsset: 'nep141:eth',
          minAmountOut: '0.1',
          deadline: 2_000
        },
        monitorParams: {
          depositAddress: 'u1deposit',
          tokenInSymbol: 'ZEC',
          tokenOutSymbol: 'ETH',
          amountOut: '0.1',
          actionName: 'Swap'
        }
      })
    ).toMatchObject({
      kind: 'swap',
      displayTo: '0xrecipient',
      quoteBinding: { userAction: 'transfer' }
    })
  })

  test('deletes corrupted prepared session state instead of returning it', async () => {
    const originalChrome = globalThis.chrome
    const removed = []
    globalThis.chrome = {
      storage: {
        session: {
          get: async keys => {
            const createdAt = Date.now()
            const request = {
              kind: 'send',
              walletId: 'wallet-1',
              accountId: 'account-1',
              to: 'u1recipient',
              amount: '1',
              createdAt
            }
            return Object.fromEntries(
              (Array.isArray(keys) ? keys : [keys]).map(key => [
                key,
                key.startsWith('hw_sign_prepared_')
                  ? {
                      request: { ...request, substituted: true },
                      fullPcztBase64: 'YWJjZA=='
                    }
                  : request
              ])
            )
          },
          remove: async keys => removed.push(keys)
        }
      }
    }

    try {
      await expect(consumePreparedHardwareSignRequest('request-1')).resolves.toBeNull()
      expect(removed).toHaveLength(1)
      expect(removed[0]).toEqual(['hw_sign_request-1', 'hw_sign_prepared_request-1'])
    } finally {
      if (originalChrome === undefined) delete globalThis.chrome
      else globalThis.chrome = originalChrome
    }
  })

  test('consumes a prepared dApp request only for the original site, authorization and payment', async () => {
    const originalChrome = globalThis.chrome
    const removed = []
    const frame = 'https://dapp.example'
    const originalRequest = {
      kind: 'send',
      origin: JSON.stringify(['https://host.example', frame]),
      dappRequestId: 'dapp-request-1',
      authorizationRevision: 7,
      walletId: 'wallet-1',
      accountId: 'account-1',
      to: 'u1original',
      amount: '1',
      createdAt: Date.now()
    }
    let prepared = originalRequest
    globalThis.chrome = {
      storage: {
        session: {
          get: async keys =>
            Object.fromEntries(
              keys.map(key => [
                key,
                key.startsWith('hw_sign_prepared_')
                  ? {
                      request: prepared,
                      fullPcztBase64: 'YWJjZA=='
                    }
                  : originalRequest
              ])
            ),
          remove: async keys => removed.push(keys)
        }
      }
    }

    try {
      await expect(consumePreparedHardwareSignRequest('request-1')).resolves.toMatchObject({
        request: originalRequest
      })
      for (const change of [
        { to: 'u1substituted' },
        { accountId: 'account-2' },
        { authorizationRevision: 8 },
        { origin: frame },
        { origin: JSON.stringify(['https://other.example', frame]) }
      ]) {
        prepared = { ...originalRequest, ...change }
        removed.length = 0
        await expect(consumePreparedHardwareSignRequest('request-1')).resolves.toBeNull()
        expect(removed).toEqual([['hw_sign_request-1', 'hw_sign_prepared_request-1']])
      }
    } finally {
      if (originalChrome === undefined) delete globalThis.chrome
      else globalThis.chrome = originalChrome
    }
  })

  test('deletes a future original request instead of returning it', async () => {
    const originalChrome = globalThis.chrome
    const removed = []
    globalThis.chrome = {
      storage: {
        session: {
          get: async key => ({
            [key]: {
              kind: 'send',
              walletId: 'wallet-1',
              accountId: 'account-1',
              to: 'u1recipient',
              amount: '1',
              createdAt: Date.now() + 60_000
            }
          }),
          remove: async keys => removed.push(keys)
        }
      }
    }

    try {
      await expect(readHardwareSignRequest('request-1')).resolves.toBeNull()
      expect(removed).toEqual([['hw_sign_request-1', 'hw_sign_prepared_request-1']])
    } finally {
      if (originalChrome === undefined) delete globalThis.chrome
      else globalThis.chrome = originalChrome
    }
  })

  test('allows origin result reporting only for extension initiated signing requests', () => {
    const base = {
      kind: 'send',
      walletId: 'wallet-1',
      accountId: 'account-1',
      to: 'u1recipient',
      amount: '1',
      createdAt: 1_000
    }
    expect(parseHardwareSignRequest({ ...base, reportToOrigin: true })).toMatchObject({
      reportToOrigin: true
    })
    expect(() => parseHardwareSignRequest({ ...base, reportToOrigin: 'true' })).toThrow(
      'Invalid hardware dApp request binding'
    )
    expect(() =>
      parseHardwareSignRequest({
        ...base,
        reportToOrigin: true,
        dappRequestId: 'dapp-request-1',
        authorizationRevision: 7,
        origin: 'https://dapp.example'
      })
    ).toThrow('Invalid hardware dApp request binding')
  })
})

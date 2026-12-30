import { test } from 'node:test'
import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { canInjectDappProvider } from '../../../src/core/dapp/access-policy.ts'
import { isProviderEvent } from '../../../src/core/dapp/provider-events.ts'

const { rdns: NOIR_WALLET_RDNS } = JSON.parse(
  readFileSync(new URL('../../../../sdk/package.json', import.meta.url), 'utf8')
)

const providerSource = readFileSync(
  new URL('../../../src/content-script/inject-provider.ts', import.meta.url),
  'utf-8'
)
const walletStandardSource = readFileSync(
  new URL('../../../src/content-script/solana-wallet-standard.ts', import.meta.url),
  'utf-8'
)
const nearConnectWalletSource = readFileSync(
  new URL('../../../src/content-script/near-connect-wallet.ts', import.meta.url),
  'utf-8'
)
const providerBrandSource = readFileSync(
  new URL('../../../src/content-script/provider-brand.ts', import.meta.url),
  'utf-8'
)
const providerIconDataUrl = `data:image/png;base64,${readFileSync(
  new URL('../../../public/icons/icon128.png', import.meta.url)
).toString('base64')}`

function withoutImport(source, moduleName) {
  return source.replace(
    new RegExp(
      `import[\\s\\S]*?from '${moduleName.replaceAll('.', '\\.').replaceAll('/', '\\/')}'\\n`
    ),
    ''
  )
}

const providerBody = [
  '@/core/dapp/access-policy',
  '@/core/dapp/provider-events',
  './solana-wallet-standard',
  './near-connect-wallet',
  './provider-brand'
].reduce(withoutImport, providerSource)
const executableProviderSource = `${providerBrandSource
  .replace('import.meta.env.NOIR_PROVIDER_ICON_DATA_URL', JSON.stringify(providerIconDataUrl))
  .replaceAll(
    'export ',
    ''
  )}\n${withoutImport(walletStandardSource, './provider-brand').replaceAll('export ', '')}\n${withoutImport(nearConnectWalletSource, './provider-brand').replaceAll('export ', '')}\n${providerBody}`
  .replace('import.meta.env.NOIR_APP_VERSION', '__APP_VERSION__')
  .replace('import.meta.env.NOIR_WALLET_RDNS', JSON.stringify(NOIR_WALLET_RDNS))
  .replace('import.meta.env.NOIR_ENABLED_CHAIN_FEATURE_FLAGS', '__ENABLED_CHAIN_FEATURE_FLAGS__')
const compiledProvider = ts.transpileModule(executableProviderSource, {
  compilerOptions: {
    module: ts.ModuleKind.None,
    target: ts.ScriptTarget.ES2022
  }
}).outputText

class TestEvent {
  constructor(type) {
    this.type = type
  }
}

class TestCustomEvent extends TestEvent {
  constructor(type, init = {}) {
    super(type)
    this.detail = init.detail
  }
}

function createHarness(
  enabledChainFeatureFlags = ['chain.evm'],
  authorizedEvmAccounts = [],
  includeExistingEthereum = true,
  nearOverride = {},
  runtimeNetwork = 'mainnet'
) {
  const listeners = new Map()
  const announcements = []
  const standardWallets = []
  const nearConnectWallets = []
  const pageRequests = []
  let deferMethod = null
  let deferredResponse
  let activeEvmChainId = '0x1'
  let activeEvmAccounts = authorizedEvmAccounts
  let nearAccounts = []
  const existingEthereum = Object.freeze({ name: 'Existing wallet' })
  const windowMock = {
    ...(includeExistingEthereum ? { ethereum: existingEthereum } : {}),
    location: { origin: 'https://dapp.example' },
    addEventListener(type, listener) {
      const entries = listeners.get(type) ?? []
      entries.push(listener)
      listeners.set(type, entries)
    },
    removeEventListener(type, listener) {
      listeners.set(
        type,
        (listeners.get(type) ?? []).filter(candidate => candidate !== listener)
      )
    },
    dispatchEvent(event) {
      if (event.type === 'eip6963:announceProvider') announcements.push(event.detail)
      if (event.type === 'wallet-standard:register-wallet') {
        event.detail({ register: wallet => standardWallets.push(wallet) })
      }
      if (event.type === 'near-wallet-injected') nearConnectWallets.push(event.detail)
      for (const listener of [...(listeners.get(event.type) ?? [])]) listener(event)
      return true
    },
    postMessage(message) {
      if (message.target !== 'noir-content-script') return
      if (message.type === 'NOIR_REQUEST') pageRequests.push(message)
      const method = message.payload?.method ?? message.type
      if (method === 'connect' && message.chainId === 'near') {
        nearAccounts = ['named-account.near']
      }
      const response =
        method === 'NOIR_GET_NETWORK_MODE'
          ? {
              target: 'noir-provider',
              requestId: message.requestId,
              result: runtimeNetwork
            }
          : method === 'wallet_createSession'
            ? {
                target: 'noir-provider',
                requestId: message.requestId,
                result: { scopes: message.payload.params.scopes }
              }
            : method === 'wallet_getSession'
              ? {
                  target: 'noir-provider',
                  requestId: message.requestId,
                  result: null
                }
              : method === 'personal_sign'
                ? {
                    target: 'noir-provider',
                    requestId: message.requestId,
                    error: { code: 4001, message: 'User rejected the signature request.' }
                  }
                : method === 'connect'
                  ? {
                      target: 'noir-provider',
                      requestId: message.requestId,
                      result:
                        message.chainId === 'solana'
                          ? { address: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk' }
                          : {
                              address: 'named-account.near',
                              publicKey: nearOverride.publicKey ?? `ed25519:${'1'.repeat(32)}`
                            }
                    }
                  : method === 'getAccounts' && message.chainId === 'near'
                    ? {
                        target: 'noir-provider',
                        requestId: message.requestId,
                        result: nearAccounts
                      }
                    : method === 'getNetwork' && message.chainId === 'near'
                      ? {
                          target: 'noir-provider',
                          requestId: message.requestId,
                          result: `near:${runtimeNetwork}`
                        }
                      : method === 'getDelegateActionSupport' && message.chainId === 'near'
                        ? {
                            target: 'noir-provider',
                            requestId: message.requestId,
                            result: nearOverride.delegateActionSupport === true
                          }
                        : method === 'signDelegateActions' && message.chainId === 'near'
                          ? {
                              target: 'noir-provider',
                              requestId: message.requestId,
                              result: nearOverride.signDelegateActions ?? {
                                signedDelegateActions: ['signed-delegate']
                              }
                            }
                          : method === 'getAccounts' && message.chainId === 'near'
                            ? {
                                target: 'noir-provider',
                                requestId: message.requestId,
                                result: ['named-account.near']
                              }
                            : method === 'signMessage' && message.chainId === 'near'
                              ? {
                                  target: 'noir-provider',
                                  requestId: message.requestId,
                                  result: nearOverride.signMessage
                                }
                              : method === 'signAndSendTransaction'
                                ? {
                                    target: 'noir-provider',
                                    requestId: message.requestId,
                                    result:
                                      message.chainId === 'near'
                                        ? {
                                            transaction: { hash: 'near-hash' },
                                            status: { SuccessValue: '' }
                                          }
                                        : '1'.repeat(64)
                                  }
                                : {
                                    target: 'noir-provider',
                                    requestId: message.requestId,
                                    result:
                                      method === 'eth_chainId'
                                        ? activeEvmChainId
                                        : method === 'wallet_switchEthereumChain'
                                          ? null
                                          : method === 'eth_accounts' ||
                                              method === 'eth_requestAccounts'
                                            ? authorizedEvmAccounts
                                            : []
                                  }
      const sendResponse = () => {
        for (const listener of [...(listeners.get('message') ?? [])]) {
          listener({ source: windowMock, data: response })
        }
      }
      if (method === deferMethod) {
        deferredResponse = sendResponse
        deferMethod = null
      } else {
        sendResponse()
      }
    },
    setTimeout,
    clearTimeout
  }

  vm.runInNewContext(compiledProvider, {
    window: windowMock,
    canInjectDappProvider,
    isProviderEvent,
    crypto,
    TextDecoder,
    TextEncoder,
    Uint8Array,
    atob,
    btoa,
    Event: TestEvent,
    CustomEvent: TestCustomEvent,
    queueMicrotask,
    setTimeout,
    clearTimeout,
    console: { log() {}, error() {} },
    __APP_VERSION__: '1.0.30',
    __ENABLED_CHAIN_FEATURE_FLAGS__: enabledChainFeatureFlags
  })
  windowMock.dispatchEvent(new TestEvent('noirwallet#bridgeReady'))

  return {
    windowMock,
    existingEthereum,
    announcements,
    pageRequests,
    reportEvmState(eventName, data) {
      if (eventName === 'accountsChanged') activeEvmAccounts = data
      if (eventName === 'chainChanged') activeEvmChainId = data
      windowMock.dispatchEvent({
        type: 'message',
        source: windowMock,
        data: { target: 'noir-provider', type: 'NOIR_EVENT', chainId: 'evm', eventName, data }
      })
    },
    setEvmChainId(chainId) {
      activeEvmChainId = chainId
    },
    deferNextResponse(method) {
      deferMethod = method
    },
    releaseResponse() {
      const respond = deferredResponse
      if (!respond) throw new Error('No deferred provider response')
      deferredResponse = undefined
      respond()
    },
    standardWallets,
    nearConnectWallets
  }
}

test.describe('EIP-6963 provider injection', () => {
  test('keeps the new chain after an older eth_chainId request resolves', async () => {
    const harness = createHarness()
    await new Promise(resolve => setImmediate(resolve))
    const provider = harness.windowMock.noirwallet.ethereum
    expect(provider.chainId).toBe('0x1')

    harness.deferNextResponse('eth_chainId')
    const oldChainRequest = provider.request({ method: 'eth_chainId' })
    await new Promise(resolve => setImmediate(resolve))
    harness.reportEvmState('chainChanged', '0xa4b1')
    expect(provider.chainId).toBe('0xa4b1')

    harness.releaseResponse()
    expect(await oldChainRequest).toBe('0xa4b1')
    expect(provider.chainId).toBe('0xa4b1')
  })

  test('updates chainId from an approved switch when the event is delayed', async () => {
    const harness = createHarness()
    await new Promise(resolve => setImmediate(resolve))
    const provider = harness.windowMock.noirwallet.ethereum
    expect(provider.chainId).toBe('0x1')
    const changes = []
    provider.on('chainChanged', chainId => changes.push(chainId))

    harness.setEvmChainId('0xa4b1')
    await provider.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: '0xA4B1' }]
    })
    expect(provider.chainId).toBe('0xa4b1')
    expect(changes).toEqual(['0xa4b1'])

    harness.reportEvmState('chainChanged', '0xa4b1')
    expect(changes).toEqual(['0xa4b1'])

    harness.deferNextResponse('wallet_switchEthereumChain')
    const oldSwitch = provider.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: '0xa4b1' }]
    })
    await new Promise(resolve => setImmediate(resolve))
    harness.reportEvmState('chainChanged', '0x38')
    harness.releaseResponse()
    expect(await oldSwitch).toBeNull()
    expect(provider.chainId).toBe('0x38')
    expect(changes).toEqual(['0xa4b1', '0x38'])
  })

  for (const [method, nextAccounts] of [
    ['eth_accounts', [`0x${'2'.repeat(40)}`]],
    ['eth_requestAccounts', []]
  ]) {
    test(`${method} cannot restore accounts after the wallet changes or revokes them`, async () => {
      const harness = createHarness(['chain.evm'], [`0x${'1'.repeat(40)}`])
      await new Promise(resolve => setImmediate(resolve))
      const provider = harness.windowMock.noirwallet.ethereum
      const changes = []
      provider.on('accountsChanged', accounts => {
        changes.push({ accounts, selectedAddress: provider.selectedAddress })
      })

      harness.deferNextResponse(method)
      const oldRequest = provider.request({ method })
      await new Promise(resolve => setImmediate(resolve))
      harness.reportEvmState('accountsChanged', nextAccounts)
      harness.releaseResponse()
      expect(await oldRequest).toEqual(nextAccounts)
      harness.reportEvmState('accountsChanged', nextAccounts)
      expect(changes).toEqual([
        { accounts: nextAccounts, selectedAddress: nextAccounts[0] ?? null }
      ])
    })
  }

  test('keeps the EVM provider absent when the build feature is disabled', async () => {
    const harness = createHarness([])
    await new Promise(resolve => setImmediate(resolve))

    expect(harness.windowMock.ethereum).toBe(harness.existingEthereum)
    expect(harness.windowMock.noirwallet.ethereum).toBeUndefined()
    expect(harness.announcements).toEqual([])

    harness.windowMock.dispatchEvent(new TestEvent('eip6963:requestProvider'))
    expect(harness.announcements).toEqual([])
  })

  test('exposes CAIP-25 on the root wallet and multichain provider', async () => {
    const harness = createHarness([])
    const request = {
      scopes: {
        'bip122:00040fe8ec8471911baa1db1266ea15d': {
          methods: ['zcash_getAccounts'],
          notifications: ['wallet_sessionChanged']
        }
      }
    }
    await harness.windowMock.noirwallet.request({
      method: 'wallet_createSession',
      params: request
    })
    await harness.windowMock.noirwallet.multichain.getSession()

    expect(harness.pageRequests.slice(-2)).toMatchObject([
      {
        chainId: 'multichain',
        payload: { method: 'wallet_createSession', params: request }
      },
      {
        chainId: 'multichain',
        payload: { method: 'wallet_getSession' }
      }
    ])
  })

  test('announces Noir Wallet synchronously without replacing the existing provider', async () => {
    const harness = createHarness()

    expect(harness.windowMock.ethereum).toBe(harness.existingEthereum)
    expect(harness.windowMock.noirwallet.ethereum.isNoirWallet).toBe(true)
    expect(harness.announcements).toHaveLength(1)
    expect(harness.announcements[0].info).toMatchObject({
      name: 'Noir Wallet',
      rdns: NOIR_WALLET_RDNS
    })
    expect(harness.announcements[0].info.icon).toBe(providerIconDataUrl)
    expect(harness.announcements[0].provider).toBe(harness.windowMock.noirwallet.ethereum)

    await new Promise(resolve => setImmediate(resolve))
    harness.windowMock.dispatchEvent(new TestEvent('eip6963:requestProvider'))
    expect(harness.announcements).toHaveLength(2)
  })

  test('allows a later wallet to replace the legacy fallback without hiding Noir Wallet', async () => {
    const harness = createHarness(['chain.evm'], [], false)
    await new Promise(resolve => setImmediate(resolve))

    const noirProvider = harness.windowMock.noirwallet.ethereum
    expect(harness.windowMock.ethereum).toBe(noirProvider)
    expect(Object.getOwnPropertyDescriptor(harness.windowMock, 'ethereum')).toMatchObject({
      writable: true,
      configurable: true
    })

    const metaMaskProvider = Object.freeze({ isMetaMask: true })
    expect(Reflect.set(harness.windowMock, 'ethereum', metaMaskProvider)).toBe(true)
    expect(harness.windowMock.ethereum).toBe(metaMaskProvider)
    expect(harness.windowMock.noirwallet.ethereum).toBe(noirProvider)

    harness.windowMock.dispatchEvent(new TestEvent('eip6963:requestProvider'))
    expect(harness.announcements.at(-1).provider).toBe(noirProvider)
  })

  test('restores an authorized EVM account after reload and emits it on reconnect', async () => {
    const account = '0x1111111111111111111111111111111111111111'
    const harness = createHarness(['chain.evm'], [account])
    const provider = harness.windowMock.noirwallet.ethereum
    const accountEvents = []
    provider.on('accountsChanged', accounts => accountEvents.push(accounts))

    await new Promise(resolve => setImmediate(resolve))

    expect(provider.isConnected()).toBe(true)
    expect(provider.chainId).toBe('0x1')
    expect(provider.selectedAddress).toBe(account)

    await provider.request({ method: 'eth_requestAccounts' })

    expect(provider.selectedAddress).toBe(account)
    expect(accountEvents).toEqual([[account]])
  })

  test('exposes structured EIP-1193 errors to the page', async () => {
    const harness = createHarness()
    await new Promise(resolve => setImmediate(resolve))

    let rejection
    try {
      await harness.windowMock.noirwallet.ethereum.request({
        method: 'personal_sign',
        params: ['0x48656c6c6f', '0x1111111111111111111111111111111111111111']
      })
    } catch (error) {
      rejection = error
    }
    expect({
      name: rejection?.name,
      code: rejection?.code,
      message: rejection?.message
    }).toEqual({
      name: 'ProviderRpcError',
      code: 4001,
      message: 'User rejected the signature request.'
    })
    expect(harness.pageRequests.at(-1).chainId).toBe('evm')
  })

  test('exposes Bitcoin only under the Noir namespace without impersonating another wallet', async () => {
    const disabled = createHarness(['chain.evm'])
    expect(disabled.windowMock.noirwallet.bitcoin).toBeUndefined()

    const enabled = createHarness(['chain.evm', 'chain.bitcoin'])
    expect(enabled.windowMock.noirwallet.bitcoin).toBeDefined()
    expect(enabled.windowMock.unisat).toBeUndefined()
    await enabled.windowMock.noirwallet.bitcoin.getAccounts()
    expect(enabled.pageRequests.find(request => request.chainId === 'bitcoin')).toMatchObject({
      chainId: 'bitcoin',
      payload: { method: 'getAccounts', params: [] }
    })
  })

  test('exposes every injected V2 provider through the public dApp SDK', async () => {
    const harness = createHarness(['chain.evm', 'chain.bitcoin'])
    const previousWindow = globalThis.window
    globalThis.window = harness.windowMock
    try {
      const { detectBitcoinProvider, detectEvmProvider, getNoirWallet, ZcashAPI, ZcashClient } =
        await import('../../../../sdk/src/index.ts')
      const wallet = getNoirWallet()
      expect(ZcashAPI).toBe(ZcashClient)
      expect(wallet?.zcash).toBeInstanceOf(ZcashClient)
      expect(wallet?.ethereum).toBe(harness.windowMock.noirwallet.ethereum)
      expect(wallet?.bitcoin).toBe(harness.windowMock.noirwallet.bitcoin)
      await expect(detectEvmProvider()).resolves.toBe(harness.windowMock.noirwallet.ethereum)
      await expect(detectBitcoinProvider()).resolves.toBe(harness.windowMock.noirwallet.bitcoin)
    } finally {
      if (previousWindow === undefined) delete globalThis.window
      else globalThis.window = previousWindow
    }
  })

  test('registers Solana Wallet Standard and exposes the OKX-compatible NEAR surface', async () => {
    const harness = createHarness(['chain.solana', 'chain.near'])
    await new Promise(resolve => setImmediate(resolve))

    expect(harness.standardWallets).toHaveLength(1)
    expect(harness.standardWallets[0]).toMatchObject({
      name: 'Noir Wallet',
      icon: providerIconDataUrl,
      chains: ['solana:mainnet'],
      features: {
        'standard:connect': { version: '1.0.0' },
        'standard:events': { version: '1.0.0' },
        'solana:signTransaction': { version: '1.0.0' },
        'solana:signAndSendTransaction': { version: '1.0.0' },
        'solana:signMessage': { version: '1.0.0' }
      }
    })
    expect(harness.windowMock.noirwallet.solana).toMatchObject({
      isNoirWallet: true,
      getAccounts: expect.any(Function),
      signTransaction: expect.any(Function),
      signAllTransactions: expect.any(Function),
      signAndSendTransaction: expect.any(Function),
      signMessage: expect.any(Function)
    })
    expect(harness.windowMock.noirwallet.solana.getBalance).toBeUndefined()
    expect(harness.windowMock.noirwallet.near).toMatchObject({
      requestSignIn: expect.any(Function),
      getAccounts: expect.any(Function),
      getNetwork: expect.any(Function),
      signOut: expect.any(Function),
      signTransaction: expect.any(Function),
      requestSignTransactions: expect.any(Function),
      signAndSendTransaction: expect.any(Function),
      signMessage: expect.any(Function)
    })
    expect(await harness.windowMock.noirwallet.near.getNetwork()).toBe('near:mainnet')
    expect(harness.pageRequests.at(-1)).toMatchObject({
      chainId: 'near',
      payload: { method: 'getNetwork', params: [] }
    })
    expect(harness.windowMock.noirwallet.near.getBalance).toBeUndefined()
    expect(harness.windowMock.noirwallet.near.signDelegateActions).toBeUndefined()
    expect(harness.windowMock.noirwallet.near.getDelegateActionSupport).toBeUndefined()

    expect(harness.nearConnectWallets).toHaveLength(1)
    harness.windowMock.dispatchEvent(new TestEvent('near-selector-ready'))
    expect(harness.nearConnectWallets).toHaveLength(2)
    expect(harness.nearConnectWallets[1]).toBe(harness.nearConnectWallets[0])
    expect(harness.nearConnectWallets[0]).toMatchObject({
      manifest: {
        id: 'noir-wallet',
        name: 'Noir Wallet',
        icon: providerIconDataUrl,
        type: 'injected',
        features: {
          signMessage: true,
          signInWithoutAddKey: true,
          signAndSendTransaction: true,
          signAndSendTransactions: true,
          mainnet: true,
          testnet: false
        }
      },
      signIn: expect.any(Function),
      getAccounts: expect.any(Function),
      signOut: expect.any(Function),
      signMessage: expect.any(Function)
    })
    expect(harness.nearConnectWallets[0].manifest.icon).toBe(harness.standardWallets[0].icon)

    const solanaConnection = await harness.windowMock.noirwallet.solana.connect()
    expect(solanaConnection.publicKey.toString()).toBe(
      'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk'
    )
    expect(harness.windowMock.noirwallet.solana.publicKey.toString()).toBe(
      'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk'
    )
    expect(harness.pageRequests.at(-1)).toMatchObject({
      chainId: 'solana',
      payload: { method: 'connect', params: [] }
    })

    const nearConnection = await harness.windowMock.noirwallet.near.requestSignIn()
    expect(nearConnection.accountId).toBe('named-account.near')
    expect(nearConnection.accessKey.publicKey).toBe(`ed25519:${'1'.repeat(32)}`)
    expect(harness.pageRequests.at(-1)).toMatchObject({
      chainId: 'near',
      payload: { method: 'connect', params: [] }
    })

    const nearConnectAccounts = await harness.nearConnectWallets[0].signIn()
    expect(nearConnectAccounts).toEqual([
      {
        accountId: 'named-account.near',
        publicKey: `ed25519:${'1'.repeat(32)}`
      }
    ])

    const nearConnectResult = await harness.nearConnectWallets[0].signAndSendTransaction({
      receiverId: 'x.rhea.near',
      actions: [
        {
          enum: 'functionCall',
          functionCall: {
            methodName: 'stake',
            args: Uint8Array.of(123, 125),
            gas: 300000000000000n,
            deposit: 0n
          }
        }
      ]
    })
    expect(nearConnectResult).toEqual({
      transaction: { hash: 'near-hash' },
      status: { SuccessValue: '' }
    })
    expect(harness.pageRequests.at(-1)).toMatchObject({
      chainId: 'near',
      payload: {
        method: 'signAndSendTransaction',
        params: [
          {
            actions: [
              {
                functionCall: {
                  args: [123, 125],
                  gas: '300000000000000',
                  deposit: '0'
                }
              }
            ]
          }
        ]
      }
    })

    await harness.windowMock.noirwallet.solana.signAndSendTransaction(Uint8Array.of(1), {
      preflightCommitment: 'processed',
      minContextSlot: 42,
      commitment: 'finalized',
      skipPreflight: true,
      maxRetries: 7
    })
    expect(harness.pageRequests.at(-1)).toMatchObject({
      chainId: 'solana',
      payload: {
        method: 'signAndSendTransaction',
        params: [
          'AQ==',
          {
            preflightCommitment: 'processed',
            minContextSlot: 42,
            commitment: 'finalized',
            skipPreflight: true,
            maxRetries: 7
          }
        ]
      }
    })

    await harness.standardWallets[0].features['standard:disconnect'].disconnect()
    expect(harness.pageRequests.at(-1)).toMatchObject({
      chainId: 'solana',
      payload: { method: 'disconnect', params: [] }
    })
  })
})

test('registers both wallets on Testnet after the runtime responds, with EVM available immediately', async () => {
  const harness = createHarness(
    ['chain.evm', 'chain.solana', 'chain.near'],
    [],
    false,
    {},
    'testnet'
  )
  harness.deferNextResponse('NOIR_GET_NETWORK_MODE')
  harness.windowMock.dispatchEvent(new TestEvent('near-selector-ready'))
  expect(harness.announcements).toHaveLength(1)
  expect(harness.windowMock.ethereum).toBe(harness.windowMock.noirwallet.ethereum)

  await new Promise(resolve => setImmediate(resolve))
  expect(harness.standardWallets).toHaveLength(0)
  expect(harness.nearConnectWallets).toHaveLength(0)

  harness.releaseResponse()
  await new Promise(resolve => setImmediate(resolve))
  expect(harness.standardWallets).toHaveLength(1)
  expect(harness.standardWallets[0].chains).toEqual(['solana:devnet'])
  expect(harness.nearConnectWallets).toHaveLength(1)
  const [wallet] = harness.nearConnectWallets
  expect(wallet.manifest.features).toMatchObject({ mainnet: false, testnet: true })
  expect(await wallet.getAccounts({ network: 'testnet' })).toEqual([])
  await assert.rejects(() => wallet.getAccounts({ network: 'mainnet' }), /using NEAR testnet/)
})

test('leaves both wallet registries empty when the runtime network is unavailable', async () => {
  const harness = createHarness(['chain.solana', 'chain.near'], [], true, {}, null)
  harness.windowMock.dispatchEvent(new TestEvent('near-selector-ready'))
  await new Promise(resolve => setImmediate(resolve))
  expect(harness.standardWallets).toHaveLength(0)
  expect(harness.nearConnectWallets).toHaveLength(0)
})

test('NEAR Connect exposes a dynamic signDelegateActions feature without changing the public provider', async () => {
  const unsupported = createHarness(['chain.near'])
  unsupported.windowMock.dispatchEvent(new TestEvent('near-selector-ready'))
  await new Promise(resolve => setImmediate(resolve))
  expect(unsupported.nearConnectWallets[0].manifest.features.signDelegateActions).toBe(false)
  expect(unsupported.windowMock.noirwallet.near.signDelegateActions).toBeUndefined()

  const supported = createHarness(['chain.near'], [], true, { delegateActionSupport: true })
  supported.windowMock.dispatchEvent(new TestEvent('near-selector-ready'))
  await new Promise(resolve => setImmediate(resolve))
  await supported.nearConnectWallets[0].signIn()
  expect(supported.nearConnectWallets[0].manifest.features.signDelegateActions).toBe(true)
  expect(
    await supported.nearConnectWallets[0].signDelegateActions({
      signerId: 'named-account.near',
      delegateActions: []
    })
  ).toEqual({ signedDelegateActions: ['signed-delegate'] })
  expect(supported.pageRequests.at(-1)).toMatchObject({
    chainId: 'near',
    payload: { method: 'signDelegateActions' }
  })
  expect(supported.windowMock.noirwallet.near.signDelegateActions).toBeUndefined()

  supported.windowMock.dispatchEvent({
    type: 'message',
    source: supported.windowMock,
    data: {
      target: 'noir-provider',
      type: 'NOIR_EVENT',
      chainId: 'near',
      eventName: 'accountsChanged',
      data: ['named-account.near']
    }
  })
  await new Promise(resolve => setImmediate(resolve))
  expect(
    supported.pageRequests.some(request => request.payload.method === 'getDelegateActionSupport')
  ).toBe(true)
})

test('NEAR Connect emits accountsChanged and signedOut from injected account lists', async () => {
  const harness = createHarness(['chain.near'])
  harness.windowMock.dispatchEvent(new TestEvent('near-selector-ready'))
  await new Promise(resolve => setImmediate(resolve))
  const wallet = harness.nearConnectWallets[0]
  const accountEvents = []
  const signedOutEvents = []
  const removedEvents = []
  const onAccountsChanged = payload => accountEvents.push(payload)
  const onSignedOut = payload => signedOutEvents.push(payload)
  const onRemoved = payload => removedEvents.push(payload)
  wallet.on('accountsChanged', onAccountsChanged)
  wallet.on('signedOut', onSignedOut)
  wallet.on('accountsChanged', onRemoved)
  wallet.removeListener('accountsChanged', onRemoved)

  const reportNearAccounts = data => {
    harness.windowMock.dispatchEvent({
      type: 'message',
      source: harness.windowMock,
      data: {
        target: 'noir-provider',
        type: 'NOIR_EVENT',
        chainId: 'near',
        eventName: 'accountsChanged',
        data
      }
    })
  }

  reportNearAccounts(['named-account.near'])
  await new Promise(resolve => setImmediate(resolve))
  expect(accountEvents).toEqual([{ accounts: [{ accountId: 'named-account.near' }] }])
  expect(signedOutEvents).toEqual([])
  expect(removedEvents).toEqual([])

  reportNearAccounts([])
  await new Promise(resolve => setImmediate(resolve))
  expect(accountEvents).toEqual([
    { accounts: [{ accountId: 'named-account.near' }] },
    { accounts: [] }
  ])
  expect(signedOutEvents).toEqual([null])
  expect(removedEvents).toEqual([])
})

test('NEAR sign-in and signMessage accept an ML-DSA-65 public key', async () => {
  const alphabet = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
  const bytes = new Uint8Array(1952).fill(2)
  let number = 0n
  for (const byte of bytes) number = (number << 8n) | BigInt(byte)
  let encoded = ''
  while (number > 0n) {
    encoded = alphabet[Number(number % 58n)] + encoded
    number /= 58n
  }
  const publicKey = `ml-dsa-65:${encoded}`
  const signature = 'A'.repeat(Math.ceil(3309 / 3) * 4)
  const harness = createHarness(['chain.near'], [], true, {
    publicKey,
    signMessage: {
      accountId: 'named-account.near',
      publicKey,
      signature
    }
  })
  const connection = await harness.windowMock.noirwallet.near.requestSignIn()
  expect(connection.accessKey.publicKey).toBe(publicKey)
  const signed = await harness.windowMock.noirwallet.near.signMessage({
    message: 'hello',
    recipient: 'app.near',
    nonce: new Uint8Array(32)
  })
  expect(signed).toMatchObject({ accountId: 'named-account.near', publicKey, signature })

  const shortKey = createHarness(['chain.near'], [], true, {
    publicKey: `ml-dsa-65:${'1'.repeat(32)}`
  })
  await assert.rejects(
    () => shortKey.windowMock.noirwallet.near.requestSignIn(),
    /invalid NEAR access key/
  )

  const longSignature = createHarness(['chain.near'], [], true, {
    publicKey,
    signMessage: {
      accountId: 'named-account.near',
      publicKey,
      signature: `${signature}A`
    }
  })
  await assert.rejects(
    () =>
      longSignature.windowMock.noirwallet.near.signMessage({
        message: 'hello',
        recipient: 'app.near',
        nonce: new Uint8Array(32)
      }),
    /invalid NEAR message signature/
  )
})

test('NEAR batch signing accepts Wallet Selector extras and posts the internal schema', async () => {
  const harness = createHarness(['chain.near'])
  harness.windowMock.dispatchEvent(new TestEvent('near-selector-ready'))
  await new Promise(resolve => setImmediate(resolve))
  await harness.nearConnectWallets[0].signIn()

  const transactions = [
    {
      receiverId: 'wrap.near',
      actions: [
        {
          type: 'FunctionCall',
          params: {
            methodName: 'near_deposit',
            args: {},
            gas: '50000000000000',
            deposit: '1'
          }
        }
      ]
    }
  ]

  await harness.nearConnectWallets[0].signAndSendTransactions({
    network: 'mainnet',
    signerId: 'named-account.near',
    callbackUrl: undefined,
    transactions
  })
  expect(harness.pageRequests.at(-1)).toMatchObject({
    chainId: 'near',
    payload: {
      method: 'signAndSendTransactions',
      params: [{ transactions }]
    }
  })
  expect(harness.pageRequests.at(-1).payload.params[0]).toEqual({ transactions })

  await harness.windowMock.noirwallet.near.signAndSendTransactions({
    signerId: 'named-account.near',
    callbackUrl: undefined,
    transactions
  })
  expect(harness.pageRequests.at(-1).payload.params[0]).toEqual({ transactions })

  const signedBatchRequests = () =>
    harness.pageRequests.filter(request => request.payload.method === 'signAndSendTransactions')
  const batchesBeforeMismatch = signedBatchRequests().length
  await assert.rejects(
    () =>
      harness.nearConnectWallets[0].signAndSendTransactions({
        network: 'mainnet',
        signerId: 'other.near',
        transactions
      }),
    /signer/
  )
  expect(signedBatchRequests()).toHaveLength(batchesBeforeMismatch)
})

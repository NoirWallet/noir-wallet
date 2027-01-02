import type { BrowserContext, Page, Worker } from '@playwright/test'
import { decodeFunctionData, encodeFunctionResult, multicall3Abi, toHex } from 'viem'
import { getDefaultEvmRpcEndpoint } from '../../src/config/rpc-endpoints'
import {
  expect,
  terminateExtensionServiceWorker,
  test,
  waitForBackgroundWalletInitialization
} from '../helpers/extension-fixtures'

const ethereumMainnetRpcHost = new URL(getDefaultEvmRpcEndpoint('mainnet', 'eip155:1').url).host
const ethereumMainnetRpcRoute = (url: URL) => url.host === ethereumMainnetRpcHost

async function getExtensionWorker(context: BrowserContext): Promise<Worker> {
  return context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'))
}

async function getActivityNotifications(page: Page): Promise<string[]> {
  return page.evaluate(async () =>
    Object.keys(await chrome.notifications.getAll()).filter(id =>
      id.startsWith('activity-transaction:')
    )
  )
}

test('persists V2 transaction graphs, events, indexes, and CAS across reloads', async ({
  popup,
  extensionId
}) => {
  const databaseName = `transaction-v2-e2e-${crypto.randomUUID()}`
  await popup.goto(
    `chrome-extension://${extensionId}/tests/extension/transaction-repository-integration.html`
  )
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)

  const initialized = await popup.evaluate(name => {
    return window.transactionRepositoryIntegration!.initialize(name)
  }, databaseName)
  expect(initialized).toEqual({
    createStatuses: ['created', 'already-exists', 'id-conflict'],
    eventStatuses: ['applied', 'duplicate-event', 'event-conflict', 'ignored-stale'],
    raceStatuses: ['applied', 'revision-conflict']
  })

  await popup.reload()
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  const persisted = await popup.evaluate(name => {
    return window.transactionRepositoryIntegration!.inspect(name)
  }, databaseName)
  expect(persisted).toEqual({
    all: ['transaction:eth', 'transaction:main', 'transaction:race'],
    ethereum: ['transaction:eth'],
    broadcastMainIncluded: true,
    mainStatus: 'broadcast',
    crossAccountVisible: false,
    hasBroadcastEvent: true
  })

  await expect(
    popup.evaluate(
      name => window.transactionRepositoryIntegration!.deleteAccount(name),
      databaseName
    )
  ).resolves.toEqual({ deleted: 3, accountOne: 0, accountTwo: 1 })
  await popup.evaluate(name => window.transactionRepositoryIntegration!.reset(name), databaseName)
})

test('deletes only an unsigned Gas Station Activity placeholder from IndexedDB', async ({
  popup,
  extensionId
}) => {
  const databaseName = `transaction-v2-gas-station-${crypto.randomUUID()}`
  await popup.goto(
    `chrome-extension://${extensionId}/tests/extension/transaction-repository-integration.html`
  )
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  await expect(
    popup.evaluate(
      name => window.transactionRepositoryIntegration!.deleteUnsignedGasStationPlaceholder(name),
      databaseName
    )
  ).resolves.toEqual({
    refusedSigned: false,
    signedKept: 'transaction:signed',
    deletedPlaceholder: true,
    placeholderGone: true,
    secondDelete: false
  })
  await popup.evaluate(name => window.transactionRepositoryIntegration!.reset(name), databaseName)
})

test('invalidates affected Portfolio chains only after durable transaction changes', async ({
  popup,
  extensionId
}) => {
  const databaseName = `transaction-portfolio-invalidation-${crypto.randomUUID()}`
  await popup.goto(
    `chrome-extension://${extensionId}/tests/extension/transaction-repository-integration.html`
  )
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  await expect(
    popup.evaluate(
      name =>
        window.transactionRepositoryIntegration!.inspectTransactionPortfolioInvalidations(name),
      databaseName
    )
  ).resolves.toEqual({
    statuses: ['created', 'applied', 'duplicate-event', 'applied', 'applied', 'created'],
    committedBeforeNotification: 'broadcast',
    waitedForNotification: true,
    events: [
      {
        network: 'mainnet',
        keyDomainId: 'key-domain:1',
        accountId: 'account:1',
        chainIds: ['eip155:1']
      },
      {
        network: 'mainnet',
        keyDomainId: 'key-domain:1',
        accountId: 'account:1',
        chainIds: ['eip155:1']
      }
    ],
    persistedStatus: 'confirming'
  })
})

test('finds an older Confidential graph through the MV3 IndexedDB repository', async ({
  popup,
  extensionId
}) => {
  const databaseName = `transaction-v2-confidential-${crypto.randomUUID()}`
  await popup.goto(
    `chrome-extension://${extensionId}/tests/extension/transaction-repository-integration.html`
  )
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  await expect(
    popup.evaluate(
      name => window.transactionRepositoryIntegration!.inspectOlderConfidentialGraph(name),
      databaseName
    )
  ).resolves.toEqual({
    hiddenFromRecent: true,
    confidentialIds: ['transaction:confidential-old']
  })
})

test('persists and replaces generation-bound Portfolio cache records', async ({
  popup,
  extensionId
}) => {
  const databaseName = `portfolio-v2-e2e-${crypto.randomUUID()}`
  await popup.goto(
    `chrome-extension://${extensionId}/tests/extension/transaction-repository-integration.html`
  )
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  await expect(
    popup.evaluate(name => {
      return window.transactionRepositoryIntegration!.initializePortfolioCache(name)
    }, databaseName)
  ).resolves.toMatchObject({
    cachedAt: 2_200,
    source: { status: 'loading', balances: [{ totalRaw: '2' }] }
  })

  await popup.reload()
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  await expect(
    popup.evaluate(name => {
      return window.transactionRepositoryIntegration!.inspectPortfolioCache(name)
    }, databaseName)
  ).resolves.toEqual({
    records: [{ cachedAt: 2_200, status: 'loading', totalRaw: '2', errorCode: undefined }],
    deleted: 1,
    remaining: 0
  })
  await popup.evaluate(name => window.transactionRepositoryIntegration!.reset(name), databaseName)
})

test('reuses only matching Portfolio balances across account switch generations in IndexedDB', async ({
  popup,
  extensionId
}) => {
  const databaseName = `portfolio-account-switch-e2e-${crypto.randomUUID()}`
  await popup.goto(
    `chrome-extension://${extensionId}/tests/extension/transaction-repository-integration.html`
  )
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  await popup.evaluate(
    name => window.transactionRepositoryIntegration!.initializeAccountSwitchPortfolioCache(name),
    databaseName
  )

  await popup.reload()
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  await expect(
    popup.evaluate(
      name => window.transactionRepositoryIntegration!.inspectAccountSwitchPortfolioCache(name),
      databaseName
    )
  ).resolves.toEqual({
    exact: {
      generationId: 'metadata:portfolio:account-switch:1',
      cachedAt: 2_900,
      status: 'ready',
      totalRaw: '1',
      balanceUpdatedAt: 2_000,
      errorCode: undefined
    },
    fallback: {
      generationId: 'metadata:portfolio:account-switch:2',
      cachedAt: 3_100,
      status: 'loading',
      totalRaw: '2',
      balanceUpdatedAt: 2_000,
      errorCode: undefined
    },
    historicalError: {
      generationId: 'metadata:portfolio:account-switch:2',
      cachedAt: 3_200,
      status: 'error',
      totalRaw: '7',
      balanceUpdatedAt: 2_000,
      errorCode: 'rate-limited'
    },
    changedIdentity: null,
    unrelatedAccount: null
  })
  await popup.evaluate(name => window.transactionRepositoryIntegration!.reset(name), databaseName)
})

test('resumes scoped Portfolio invalidations and preserves a newer revision', async ({
  popup,
  extensionId
}) => {
  const databaseName = `portfolio-invalidations-e2e-${crypto.randomUUID()}`
  await popup.goto(
    `chrome-extension://${extensionId}/tests/extension/transaction-repository-integration.html`
  )
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  const old = await popup.evaluate(
    name => window.transactionRepositoryIntegration!.initializePortfolioInvalidations(name),
    databaseName
  )
  if (!old) throw new Error('Portfolio invalidation marker was not persisted')

  await popup.reload()
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  const result = await popup.evaluate(
    ({ name, marker }) =>
      window.transactionRepositoryIntegration!.inspectPortfolioInvalidations(name, marker),
    { name: databaseName, marker: old }
  )
  expect(result.resumed).toEqual(
    expect.arrayContaining([
      { chainId: 'eip155:1', domain: 'chain', revision: 1, invalidatedAt: 3_000 },
      { chainId: 'near:mainnet', domain: 'confidential', revision: 1, invalidatedAt: 3_100 }
    ])
  )
  expect(result.resumed).toHaveLength(2)
  expect(result.afterOldAcknowledgement).toEqual(
    expect.arrayContaining([
      { chainId: 'eip155:1', domain: 'chain', revision: 2, invalidatedAt: 3_200 },
      { chainId: 'near:mainnet', domain: 'confidential', revision: 1, invalidatedAt: 3_100 }
    ])
  )
  expect(result.afterOldAcknowledgement).toHaveLength(2)
  expect(result).toMatchObject({ deleted: 2, remaining: [] })
  await popup.evaluate(name => window.transactionRepositoryIntegration!.reset(name), databaseName)
})

for (const response of ['valid', 'invalid']) {
  test(`refreshes the active EVM Portfolio through MV3 when Multicall returns ${response} data`, async ({
    context,
    popup,
    extensionId
  }) => {
    await checkEvmPortfolio(context, popup, extensionId, response === 'valid')
  })
}

async function checkEvmPortfolio(
  context: BrowserContext,
  popup: Page,
  extensionId: string,
  validBatch: boolean
) {
  await waitForBackgroundWalletInitialization(popup)
  const rpcMethods: string[] = []
  const multicall = '0xca11bde05977b3631167028862be2a173976ca11'
  const tokenBalances = new Map([
    [multicall, 1_000_000_000_000_000_000n],
    ['0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48', 2_000_000n],
    ['0xdac17f958d2ee523a2206206994597c13d831ec7', 3_000_000n]
  ])
  await context.route(ethereumMainnetRpcRoute, async route => {
    const request = route.request().postDataJSON() as {
      id: number
      method: string
      params: [{ to: string; data: `0x${string}` }?]
    }
    const call = request.method === 'eth_call' ? request.params[0] : undefined
    const isBatch = call?.to.toLowerCase() === multicall
    rpcMethods.push(isBatch ? 'aggregate3' : request.method)
    let result: string | null = null
    if (isBatch) {
      const decoded = decodeFunctionData({ abi: multicall3Abi, data: call.data })
      if (decoded.functionName !== 'aggregate3') throw new Error('Expected a balance batch')
      result = validBatch
        ? encodeFunctionResult({
            abi: multicall3Abi,
            functionName: 'aggregate3',
            result: decoded.args[0].map(({ target }) => ({
              success: true,
              returnData: toHex(tokenBalances.get(target.toLowerCase())!, { size: 32 })
            }))
          })
        : '0x'
    } else if (call) {
      result = toHex(tokenBalances.get(call.to.toLowerCase())!, { size: 32 })
    } else if (request.method === 'eth_chainId') {
      result = '0x1'
    } else if (request.method === 'eth_getBalance') {
      result = toHex(tokenBalances.get(multicall)!)
    }
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ jsonrpc: '2.0', id: request.id, result })
    })
  })

  await popup.goto(
    `chrome-extension://${extensionId}/tests/extension/transaction-repository-integration.html`
  )
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  await expect(
    popup.evaluate(() =>
      window.transactionRepositoryIntegration!.initializeProductionEvmPortfolio()
    )
  ).resolves.toBe('committed')

  await popup.goto(`chrome-extension://${extensionId}/index.html`)
  const requestPortfolio = (action: 'read' | 'refresh') =>
    popup.evaluate(requestedAction => {
      return chrome.runtime.sendMessage({
        type: 'GET_EVM_PORTFOLIO',
        action: requestedAction
      })
    }, action)

  await expect(requestPortfolio('read')).resolves.toMatchObject({
    result: { status: 'loading', chains: [{ status: 'loading', assets: [] }] }
  })
  await expect(requestPortfolio('refresh')).resolves.toMatchObject({
    result: {
      status: 'ready',
      assets: [
        { metadata: { symbol: 'ETH' }, balance: { totalRaw: '1000000000000000000' } },
        { metadata: { symbol: 'USDC' }, balance: { totalRaw: '2000000' } },
        { metadata: { symbol: 'USDT' }, balance: { totalRaw: '3000000' } }
      ]
    }
  })
  await expect(requestPortfolio('read')).resolves.toMatchObject({
    result: {
      status: 'ready',
      assets: [{ freshness: 'fresh' }, { freshness: 'fresh' }, { freshness: 'fresh' }]
    }
  })
  if (validBatch) {
    expect(rpcMethods).toEqual(['eth_chainId', 'aggregate3'])
  } else {
    expect(rpcMethods.sort()).toEqual([
      'aggregate3',
      'eth_call',
      'eth_call',
      'eth_chainId',
      'eth_getBalance'
    ])
  }

  await popup.goto(
    `chrome-extension://${extensionId}/tests/extension/transaction-repository-integration.html`
  )
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  await expect(
    popup.evaluate(() =>
      window.transactionRepositoryIntegration!.inspectProductionEvmPortfolioCache()
    )
  ).resolves.toEqual({
    generationId: 'metadata:portfolio:production-e2e',
    status: 'ready',
    balances: [
      { assetId: 'eip155:1/slip44:60', totalRaw: '1000000000000000000' },
      {
        assetId: 'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
        totalRaw: '2000000'
      },
      {
        assetId: 'eip155:1/erc20:0xdac17f958d2ee523a2206206994597c13d831ec7',
        totalRaw: '3000000'
      }
    ]
  })
  await popup.evaluate(() => window.transactionRepositoryIntegration!.resetProductionEvmPortfolio())
}

test('reads unified Activity through the real MV3 service worker', async ({
  context,
  popup,
  extensionId
}) => {
  await waitForBackgroundWalletInitialization(popup)
  await context.route('https://history-proxy.zknoir.com/**', async route => {
    const capabilities = new URL(route.request().url()).pathname === '/v1/history/capabilities'
    await route.fulfill({
      json: capabilities ? { version: 1, chainIds: ['eip155:1'] } : { version: 1, items: [] }
    })
  })
  await popup.goto(
    `chrome-extension://${extensionId}/tests/extension/transaction-repository-integration.html`
  )
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  await popup.evaluate(() =>
    window.transactionRepositoryIntegration!.initializeProductionActivity()
  )

  await popup.goto(`chrome-extension://${extensionId}/index.html`)
  await expect(
    popup.evaluate(() => chrome.runtime.sendMessage({ type: 'GET_ACTIVITY' }))
  ).resolves.toMatchObject({
    result: {
      scope: {
        keyDomainId: 'key-domain:portfolio',
        accountId: 'account:portfolio'
      },
      partialItemCount: 0,
      items: [
        {
          id: 'zcash-v1:activity:production-e2e',
          source: 'zcash-v1',
          status: 'final',
          snapshot: {
            direction: 'incoming',
            primaryAmount: { amountRaw: '50000000' }
          }
        },
        {
          id: 'transaction:activity:production-e2e',
          source: 'wallet-v2',
          status: 'signed',
          snapshot: {
            direction: 'outgoing',
            primaryAmount: {
              assetId: 'eip155:1/slip44:60',
              amountRaw: '1000000000000000000'
            }
          }
        }
      ]
    }
  })
  expect(await getActivityNotifications(popup)).toEqual([])

  await popup.goto(
    `chrome-extension://${extensionId}/tests/extension/transaction-repository-integration.html`
  )
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  await popup.evaluate(() => window.transactionRepositoryIntegration!.resetProductionActivity())
})

test('defers an external receipt until the wallet reopens', async ({
  context,
  popup,
  extensionId
}) => {
  test.skip(
    !process.env.ENABLED_CHAIN_FEATURE_FLAGS?.split(',').includes('chain.evm'),
    'Requires a build with the EVM Activity history source enabled'
  )
  test.setTimeout(180_000)
  const worker = await getExtensionWorker(context)
  await waitForBackgroundWalletInitialization(popup)
  await worker.evaluate(() => {
    const create = chrome.notifications.create.bind(chrome.notifications)
    chrome.notifications.create = ((
      id: string,
      options: chrome.notifications.NotificationOptions
    ) => {
      Object.assign(globalThis, {
        lastActivityNotification: { title: options.title, message: options.message }
      })
      return create(id, options)
    }) as typeof chrome.notifications.create
  })
  const baselineKey =
    'activity-notifications:["mainnet","wallet:retained-v1-e2e","account:retained-v1-e2e:0"]'
  const incoming = (timestamp: number, character: string) => ({
    chainId: 'eip155:1',
    transactionHash: `0x${character.repeat(64)}`,
    blockHash: `0x${'b'.repeat(64)}`,
    blockHeight: 100,
    from: `0x${'2'.repeat(40)}`,
    valueRaw: '100000000000000000',
    gasPriceRaw: '2',
    gasUsed: '21000',
    nonce: '1',
    timestamp,
    failed: false,
    input: '0x'
  })
  const transactions = [incoming(Date.now() - 86_400_000, 'a')]
  let historyAvailable = false
  let mainAddress: string | undefined
  let failedRequests = 0
  const requestedChains: string[][] = []
  await context.route('https://history-proxy.zknoir.com/**', async route => {
    const path = new URL(route.request().url()).pathname
    if (path === '/v1/history/capabilities') {
      await route.fulfill({
        json: { version: 1, chainIds: ['eip155:1', 'eip155:11155111', 'eip155:999999'] }
      })
      return
    }
    if (!historyAvailable || path !== '/v1/history') {
      if (path === '/v1/history') failedRequests++
      await route.fulfill({ status: 503 })
      return
    }
    const request = route.request().postDataJSON() as {
      kind: string
      chainIds: string[]
      address: string
    }
    requestedChains.push(request.chainIds)
    await route.fulfill({
      json: {
        version: 1,
        items:
          request.kind === 'transactions' &&
          request.chainIds.includes('eip155:1') &&
          request.address === mainAddress
            ? transactions.map(item => ({ ...item, to: request.address }))
            : []
      }
    })
  })
  const walletUrl = `chrome-extension://${extensionId}/index.html`
  const password = 'production-v1-unlock-password'
  await popup.goto(
    `chrome-extension://${extensionId}/tests/extension/credential-repository-integration.html`
  )
  await popup.evaluate(
    password => window.credentialRepositoryIntegration!.prepareProductionV1Migration(password),
    password
  )
  await popup.evaluate(() =>
    chrome.storage.local.set({
      wallet_settings: JSON.stringify({ state: { balancesHidden: true }, version: 0 })
    })
  )
  await popup.goto(walletUrl)
  await waitForBackgroundWalletInitialization(popup)
  await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'REFRESH_ACTIVE_WALLET' }))
  expect(
    await worker.evaluate(async key => (await chrome.storage.local.get(key))[key], baselineKey)
  ).toBeUndefined()
  expect(
    await popup.evaluate(
      password => chrome.runtime.sendMessage({ type: 'WALLET_UNLOCK', password }),
      password
    )
  ).toMatchObject({ success: true })
  await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'REFRESH_ACTIVE_WALLET' }))
  expect(
    await popup.evaluate(() =>
      chrome.runtime.sendMessage({
        type: 'SET_ACCOUNT_NETWORK_SELECTION',
        walletId: 'wallet:retained-v1-e2e',
        accountId: 'account:retained-v1-e2e:0',
        families: ['evm'],
        chainIds: ['eip155:1']
      })
    )
  ).toMatchObject({ success: true })
  await popup.goto(walletUrl)
  await expect.poll(() => failedRequests, { timeout: 15_000 }).toBeGreaterThan(0)
  await popup.evaluate(() => chrome.runtime.sendMessage({ type: 'REFRESH_ACTIVE_WALLET' }))
  await expect
    .poll(
      () =>
        worker.evaluate(async key => {
          const baselines = (await chrome.storage.local.get(key))[key]?.receiptBaselines
          return baselines && Object.keys(baselines).filter(source => source.startsWith('eip155:'))
        }, baselineKey),
      { timeout: 35_000 }
    )
    .toEqual([])
  transactions.push(incoming(Date.now(), 'd'))
  const fixture = await context.newPage()
  await fixture.goto(
    `chrome-extension://${extensionId}/tests/extension/credential-repository-integration.html`
  )
  mainAddress = await fixture.evaluate(async () => {
    const snapshot = await window.credentialRepositoryIntegration!.inspectProductionV2Provisioning()
    return snapshot.chainAccounts
      .find(chain => chain.chainId === 'eip155:1')
      ?.identity.toLowerCase()
  })
  expect(mainAddress).toBeDefined()
  historyAvailable = true
  await fixture.goto(
    `chrome-extension://${extensionId}/tests/extension/transaction-repository-integration.html`
  )
  const expire = () =>
    fixture.evaluate(() =>
      window.transactionRepositoryIntegration!.expireProductionActivityHistory()
    )
  await expire()
  await popup.bringToFront()
  await popup.reload()
  await expect.poll(() => requestedChains.length, { timeout: 15_000 }).toBeGreaterThan(0)
  await expect
    .poll(
      () =>
        worker.evaluate(
          async key =>
            (await chrome.storage.local.get(key))[key]?.receiptBaselines?.['eip155:1:main'],
          baselineKey
        ),
      { timeout: 35_000 }
    )
    .toEqual(expect.any(Number))
  for (const chainIds of requestedChains) expect(chainIds).toEqual(['eip155:1'])
  expect(await getActivityNotifications(popup)).toEqual([])
  await popup.close()
  await expire()
  transactions.push(incoming(Math.ceil(Date.now() / 1000) * 1000, 'c'))
  const alarms = await worker.evaluate(async () =>
    (await chrome.alarms.getAll()).map(alarm => alarm.name)
  )
  expect(alarms).not.toContain('activity-receipts')
  expect(alarms).not.toContain('swap-token-catalog-refresh')
  expect(await getActivityNotifications(fixture)).toEqual([])
  const reopened = await context.newPage()
  await reopened.goto(walletUrl)
  await expect
    .poll(
      () =>
        worker.evaluate(async () =>
          Object.keys(await chrome.notifications.getAll()).filter(id =>
            id.startsWith('activity-transaction:')
          )
        ),
      { timeout: 35_000 }
    )
    .toHaveLength(1)
  expect(await worker.evaluate(() => Reflect.get(globalThis, 'lastActivityNotification'))).toEqual({
    title: 'Transaction update',
    message: 'Open Activity for details.'
  })

  const [noticeId] = await getActivityNotifications(fixture)
  expect(noticeId).toBeTruthy()
  const target = await fixture.evaluate(
    id => window.transactionRepositoryIntegration!.openProductionActivityNotification(id),
    noticeId
  )
  const query = new URL(target, fixture.url()).searchParams
  expect(query.get('tab')).toBe('activity')
  expect(query.get('transactionId')).toBe(`rpc:evm:eip155:1:0x${'c'.repeat(64)}:native`)
  expect(await getActivityNotifications(fixture)).toEqual([])
})

test('runs the persisted EVM receipt monitor inside the real MV3 service worker', async ({
  context,
  popup,
  extensionId
}) => {
  await waitForBackgroundWalletInitialization(popup)
  const transactionHash = `0x${'a'.repeat(64)}`
  const blockHash = `0x${'b'.repeat(64)}`
  await context.route(ethereumMainnetRpcRoute, async route => {
    const request = route.request().postDataJSON() as {
      id: number
      method: string
    }
    const result =
      request.method === 'eth_chainId'
        ? '0x1'
        : request.method === 'eth_getTransactionReceipt'
          ? {
              transactionHash,
              blockHash,
              blockNumber: '0x65',
              status: '0x1',
              logs: []
            }
          : request.method === 'eth_getBlockByNumber'
            ? { number: '0x65' }
            : null
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ jsonrpc: '2.0', id: request.id, result })
    })
  })

  await popup.goto(
    `chrome-extension://${extensionId}/tests/extension/transaction-repository-integration.html`
  )
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  await expect(
    popup.evaluate(hash => {
      return window.transactionRepositoryIntegration!.initializeProductionEvmMonitor(hash)
    }, transactionHash)
  ).resolves.toBe('created')

  await popup.goto(`chrome-extension://${extensionId}/index.html`)
  const receiptPoll = await popup.evaluate(() =>
    chrome.runtime.sendMessage({
      type: 'WORKER_RPC',
      method: 'evm.conformance-poll',
      payload: { scopes: [{ keyDomainId: 'key-domain:1', accountId: 'account:1' }] }
    })
  )
  expect(receiptPoll).toMatchObject({ result: { errors: 0 } })
  expect(receiptPoll.result.checked).toBeLessThanOrEqual(1)
  expect(receiptPoll.result.applied + receiptPoll.result.unchanged).toBe(receiptPoll.result.checked)
  await popup.goto(
    `chrome-extension://${extensionId}/tests/extension/transaction-repository-integration.html`
  )
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  await expect(
    popup.evaluate(() => window.transactionRepositoryIntegration!.inspectProductionEvmMonitor())
  ).resolves.toEqual({
    rootStatus: 'final',
    segmentStatus: 'final',
    blockHash,
    blockHeight: 101
  })
  await expect.poll(() => getActivityNotifications(popup)).toHaveLength(1)
  await popup.evaluate(() => window.transactionRepositoryIntegration!.resetProductionEvmMonitor())
})

test('resumes the persisted EVM receipt monitor after service worker reconstruction', async ({
  context,
  popup,
  extensionId
}) => {
  const transactionHash = `0x${'c'.repeat(64)}`
  const blockHash = `0x${'d'.repeat(64)}`
  let receiptAvailable = false
  const rpcMethods: string[] = []
  await context.route(ethereumMainnetRpcRoute, async route => {
    const request = route.request().postDataJSON() as { id: number; method: string }
    rpcMethods.push(request.method)
    const result =
      request.method === 'eth_chainId'
        ? '0x1'
        : request.method === 'eth_getTransactionReceipt' && receiptAvailable
          ? {
              transactionHash,
              blockHash,
              blockNumber: '0x65',
              status: '0x1',
              logs: []
            }
          : request.method === 'eth_getBlockByNumber'
            ? { number: '0x65' }
            : null
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ jsonrpc: '2.0', id: request.id, result })
    })
  })

  await popup.goto(
    `chrome-extension://${extensionId}/tests/extension/transaction-repository-integration.html`
  )
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  await expect(
    popup.evaluate(hash => {
      return window.transactionRepositoryIntegration!.initializeProductionEvmMonitor(hash)
    }, transactionHash)
  ).resolves.toBe('created')

  await popup.goto(`chrome-extension://${extensionId}/index.html`)
  await terminateExtensionServiceWorker(context, popup)
  receiptAvailable = true
  await expect
    .poll(() =>
      popup.evaluate(async () => {
        try {
          return await chrome.runtime.sendMessage({ type: 'GET_WALLET_SESSION_STATE' })
        } catch (error) {
          if (
            error instanceof Error &&
            error.message === 'Could not establish connection. Receiving end does not exist.'
          )
            return null
          throw error
        }
      })
    )
    .toEqual({ active: false })
  await popup.goto(
    `chrome-extension://${extensionId}/tests/extension/transaction-repository-integration.html`
  )
  await expect
    .poll(() => popup.evaluate(() => Boolean(window.transactionRepositoryIntegration)))
    .toBe(true)
  await expect
    .poll(
      () =>
        popup.evaluate(() =>
          window.transactionRepositoryIntegration!.inspectProductionEvmMonitor()
        ),
      { timeout: 20_000 }
    )
    .toMatchObject({
      rootStatus: 'final',
      segmentStatus: 'final',
      blockHash,
      blockHeight: 101
    })
  expect(rpcMethods).toContain('eth_getTransactionReceipt')
  await expect.poll(() => getActivityNotifications(popup)).toHaveLength(1)
  await terminateExtensionServiceWorker(context, popup)
  await popup.reload()
  expect(await getActivityNotifications(popup)).toHaveLength(1)
  await popup.evaluate(() => window.transactionRepositoryIntegration!.resetProductionEvmMonitor())
})

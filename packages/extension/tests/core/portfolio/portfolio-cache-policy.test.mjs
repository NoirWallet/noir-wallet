import { test } from 'node:test'
import { expect } from '@playwright/test'
import { createBalanceTransport } from '../../../src/services/balance/transport.ts'
import { createChainReads } from '../../../src/services/chains/chain-reads.ts'
import { portfolioChainRefreshAt } from '../../../src/core/portfolio/refresh-policy.ts'
import { getChainEndpointRuntimeKey } from '../../../src/core/chains/chain-endpoint-settings.ts'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions
} from '../../../src/core/chains/registry/index.ts'
import { buildPortfolioReadModel } from '../../../src/core/portfolio/index.ts'
import { userEvmAssetToDefinition } from '../../../src/core/chains/user-assets/index.ts'
import { SOLANA_NETWORKS } from '../../../src/config/networks.ts'

const chainId = 'eip155:1'
const from = '0x1111111111111111111111111111111111111111'
const customContract = '0x3333333333333333333333333333333333333333'
const customAssetId = `${chainId}/erc20:${customContract}`

function customPortfolioEnvelope(accountId = 'account:evm', includeNative = false) {
  const userAsset = Object.freeze({
    assetId: customAssetId,
    chainId,
    contractAddress: customContract,
    metadata: { name: 'Example Token', symbol: 'USDC', decimals: 18 },
    addedAt: 10
  })
  const chains = createInitialProductChainRegistry('mainnet')
  const assets = createAssetRegistry(chains, [
    ...getBundledInitialProductAssetDefinitions('mainnet'),
    userEvmAssetToDefinition(userAsset)
  ])
  const scope = { keyDomainId: 'key-domain:evm', accountId }
  const model = buildPortfolioReadModel(
    scope,
    [
      {
        chainAccount: {
          id: 'chain-account:evm:portfolio',
          scope: { ...scope, chainId },
          derivation: { scheme: 'bip44', path: "m/44'/60'/0'/0/0" },
          identity: { kind: 'account-identifier', value: from },
          createdAt: 1
        },
        status: 'ready',
        balances: [
          {
            assetId: customAssetId,
            totalRaw: '1000000000000000000',
            spendableRaw: '1000000000000000000',
            availableRaw: '1000000000000000000',
            pendingRaw: '0',
            updatedAt: 10
          },
          ...(includeNative
            ? [
                {
                  assetId: `${chainId}/slip44:60`,
                  totalRaw: '1',
                  spendableRaw: '1',
                  availableRaw: '1',
                  pendingRaw: '0',
                  updatedAt: 10
                }
              ]
            : [])
        ]
      }
    ],
    chains,
    assets
  )
  return { result: { model, userAssets: [userAsset], detectedAssets: [], protocolAssets: [] } }
}

function solanaProtocolPortfolioEnvelope() {
  const chainId = SOLANA_NETWORKS.mainnet.chainId
  const mint = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
  const assetId = `${chainId}/token:${mint}`
  const protocolAsset = Object.freeze({
    chainId,
    namespace: 'token',
    reference: mint,
    kind: 'token',
    metadata: { name: 'USDC', symbol: 'USDC', decimals: 6 },
    source: 'protocol',
    verification: 'trusted'
  })
  const chains = createInitialProductChainRegistry('mainnet')
  const assets = createAssetRegistry(chains, [
    ...getBundledInitialProductAssetDefinitions('mainnet'),
    protocolAsset
  ])
  const scope = { keyDomainId: 'key-domain:solana', accountId: 'account:solana' }
  const model = buildPortfolioReadModel(
    scope,
    [
      {
        chainAccount: {
          id: 'chain-account:solana:portfolio',
          scope: { ...scope, chainId },
          derivation: { scheme: 'slip10', path: "m/44'/501'/0'/0'" },
          identity: {
            kind: 'account-identifier',
            value: 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk'
          },
          createdAt: 1
        },
        status: 'ready',
        balances: [
          {
            assetId,
            totalRaw: '2500000',
            spendableRaw: '2500000',
            availableRaw: '2500000',
            pendingRaw: '0',
            updatedAt: 10
          }
        ]
      }
    ],
    chains,
    assets
  )
  return { result: { model, userAssets: [], detectedAssets: [], protocolAssets: [protocolAsset] } }
}

function evmProtocolPortfolioEnvelope() {
  const protocolAsset = Object.freeze({
    chainId,
    namespace: 'erc20',
    reference: customContract,
    kind: 'token',
    metadata: { name: 'RHEA', symbol: 'RHEA', decimals: 18 },
    source: 'protocol',
    verification: 'trusted'
  })
  const chains = createInitialProductChainRegistry('mainnet')
  const assets = createAssetRegistry(chains, [
    ...getBundledInitialProductAssetDefinitions('mainnet'),
    protocolAsset
  ])
  const scope = { keyDomainId: 'key-domain:evm', accountId: 'account:evm' }
  const model = buildPortfolioReadModel(
    scope,
    [
      {
        chainAccount: {
          id: 'chain-account:evm:portfolio',
          scope: { ...scope, chainId },
          derivation: { scheme: 'bip44', path: "m/44'/60'/0'/0/0" },
          identity: { kind: 'account-identifier', value: from },
          createdAt: 1
        },
        status: 'ready',
        balances: [
          {
            assetId: customAssetId,
            totalRaw: '0',
            spendableRaw: '0',
            availableRaw: '0',
            pendingRaw: '0',
            mainRaw: '0',
            privateRaw: '0',
            updatedAt: 10
          }
        ]
      }
    ],
    chains,
    assets
  )
  return { result: { model, userAssets: [], detectedAssets: [], protocolAssets: [protocolAsset] } }
}

test('atomically validates a custom Token inventory with its Portfolio model', async () => {
  const messages = []
  const client = createBalanceTransport(async message => {
    messages.push(message)
    return customPortfolioEnvelope()
  })

  await expect(client.getPortfolio('refresh')).resolves.toMatchObject({
    status: 'ready',
    assets: [
      {
        asset: { id: customAssetId },
        metadata: { name: 'Example Token', symbol: 'USDC', decimals: 18 },
        balance: { availableRaw: '1000000000000000000' }
      }
    ]
  })
  await expect(client.getPortfolio('refresh', { forceDiscovery: true })).resolves.toMatchObject({
    status: 'ready'
  })
  await expect(client.getPortfolio('refresh', { chainIds: ['eip155:1'] })).resolves.toMatchObject({
    status: 'ready'
  })
  expect(messages).toEqual([
    { type: 'GET_PORTFOLIO', action: 'refresh' },
    { type: 'GET_PORTFOLIO', action: 'refresh', forceDiscovery: true },
    { type: 'GET_PORTFOLIO', action: 'refresh', chainIds: ['eip155:1'] }
  ])

  const substituted = customPortfolioEnvelope()
  substituted.result.userAssets = []
  const invalid = createBalanceTransport(async () => substituted)
  await expect(invalid.getPortfolio('read')).rejects.toMatchObject({ code: 'invalid-response' })
})

test('atomically validates protocol Solana Tokens with the Portfolio model', async () => {
  const envelope = solanaProtocolPortfolioEnvelope()
  const client = createBalanceTransport(async () => envelope)

  await expect(client.getPortfolio('refresh')).resolves.toMatchObject({
    status: 'ready',
    assets: [
      {
        metadata: { symbol: 'USDC', decimals: 6 },
        balance: { availableRaw: '2500000' }
      }
    ]
  })

  const substituted = solanaProtocolPortfolioEnvelope()
  substituted.result.protocolAssets = []
  const invalid = createBalanceTransport(async () => substituted)
  await expect(invalid.getPortfolio('read')).rejects.toMatchObject({ code: 'invalid-response' })
})

test('atomically validates protocol EVM Tokens with the Portfolio model', async () => {
  const client = createBalanceTransport(async () => evmProtocolPortfolioEnvelope())
  await expect(client.getPortfolio('read')).resolves.toMatchObject({
    status: 'ready',
    assets: [{ asset: { id: customAssetId }, metadata: { symbol: 'RHEA' } }]
  })

  const substituted = evmProtocolPortfolioEnvelope()
  substituted.result.protocolAssets = []
  const invalid = createBalanceTransport(async () => substituted)
  await expect(invalid.getPortfolio('read')).rejects.toMatchObject({ code: 'invalid-response' })
})

const emptyStorage = { get: async () => ({}) }

test('chain balance reads bind the request and exclude foreign accounts and chains', async t => {
  const previousChrome = globalThis.chrome
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.zcash', 'chain.evm']
  t.after(() => {
    globalThis.chrome = previousChrome
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  })
  let response = customPortfolioEnvelope('account:evm', true)
  const messages = []
  globalThis.chrome = {
    runtime: {
      sendMessage: async message => {
        messages.push(message)
        return response
      }
    }
  }
  const scope = { chainId, walletId: 'key-domain:evm', accountId: 'account:evm', mode: 'main' }
  const { balance } = createChainReads(scope)
  expect(messages).toEqual([])
  await expect(balance.getBalance()).resolves.toMatchObject({
    assetId: `${chainId}/slip44:60`,
    totalRaw: '1'
  })
  await expect(balance.getTokenBalances()).resolves.toMatchObject([{ assetId: customAssetId }])
  expect(messages[0]).toEqual({
    type: 'GET_PORTFOLIO',
    action: 'read',
    chainIds: [chainId],
    expectedWalletId: scope.walletId,
    expectedAccountId: scope.accountId
  })

  await expect(
    createChainReads({ ...scope, chainId: 'eip155:42161' }).balance.getTokenBalances()
  ).resolves.toEqual([])
  response = customPortfolioEnvelope('account:other', true)
  await expect(balance.getBalance()).resolves.toBeNull()
  await expect(balance.getTokenBalances()).resolves.toEqual([])
})

test('isolates Zcash snapshot reads across account switches and keeps newer pushes', async t => {
  const previousChrome = globalThis.chrome
  const listeners = new Set()
  const replies = []
  const extensionId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  globalThis.chrome = {
    storage: { local: emptyStorage, session: emptyStorage },
    runtime: {
      id: extensionId,
      onMessage: {
        addListener: listener => listeners.add(listener),
        removeListener: listener => listeners.delete(listener)
      },
      sendMessage(message) {
        expect(message.type).toBe('GET_SYNC_STATE')
        const reply = Promise.withResolvers()
        replies.push(reply)
        return reply.promise
      }
    }
  }
  const { useWalletStore } = await import('../../../src/store/wallet-store.ts')
  const { useAccountDataStore } = await import('../../../src/store/account-data-store.ts')
  const store = await import('../../../src/store/balance/index.ts')
  const client = await import('../../../src/services/balance/index.ts')
  const previousWallet = useWalletStore.getState()
  const previousAccountData = useAccountDataStore.getState()
  const walletStorage = useWalletStore.persist.getOptions().storage
  const accountDataStorage = useAccountDataStore.persist.getOptions().storage
  const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
  useWalletStore.persist.setOptions({ storage })
  useAccountDataStore.persist.setOptions({ storage })
  t.after(() => {
    useWalletStore.setState(previousWallet)
    useAccountDataStore.setState(previousAccountData)
    useWalletStore.persist.setOptions({ storage: walletStorage })
    useAccountDataStore.persist.setOptions({ storage: accountDataStorage })
    if (previousChrome === undefined) delete globalThis.chrome
    else globalThis.chrome = previousChrome
  })

  const network = previousWallet.currentNetwork
  const accountId = 'zcash-account'
  const sender = {
    id: extensionId,
    url: `chrome-extension://${extensionId}/service-worker-loader.js`
  }
  for (const oldReplyFails of [false, true]) {
    const walletId = oldReplyFails ? 'zcash-wallet-rejected' : 'zcash-wallet-resolved'
    const scope = { network, walletId, accountId }
    const { setCurrentAccount } = useWalletStore.getState()
    const read = () => client.retryZcashBalanceRead(network, walletId, accountId)
    useWalletStore.setState({ wallets: [{ id: walletId, accounts: [{ id: accountId }] }] })
    setCurrentAccount(walletId, accountId)
    const firstReply = replies.length
    const unwatchSync = client.watchZcashSyncProgress()
    const unwatch = client.watchZcashBalance(network, walletId, accountId)
    try {
      const oldRead = read()
      await new Promise(resolve => setImmediate(resolve))
      expect(replies).toHaveLength(firstReply + 1)
      setCurrentAccount(walletId, 'other-account')
      setCurrentAccount(walletId, accountId)
      const currentRead = read()
      await new Promise(resolve => setImmediate(resolve))
      expect(replies).toHaveLength(firstReply + 2)

      if (oldReplyFails) {
        replies[firstReply].reject(new Error('Old read failed'))
        await oldRead
        expect(store.getZcashSyncStatus().status).toBe('loading')
        expect(store.getZcashBalanceStatus().status).toBe('loading')
        expect(read()).toBe(currentRead)
      }

      const push = oldReplyFails
        ? { accountId, balance: { total: '3' } }
        : { isSyncing: false, currentHeight: 100, lastPersistedHeight: 80 }
      for (const listener of listeners)
        listener({ type: 'SYNC_PROGRESS', network, walletId, ...push }, sender)
      replies[firstReply + 1].resolve({
        ...scope,
        isSyncing: true,
        currentHeight: 90,
        lastPersistedHeight: 70,
        balance: { total: '2' }
      })
      await currentRead

      if (!oldReplyFails) {
        replies[firstReply].resolve({
          ...scope,
          isSyncing: true,
          currentHeight: 10,
          lastPersistedHeight: 9,
          balance: { total: '1' }
        })
        await oldRead
      }
      expect(store.readZcashBalance(network, walletId, accountId)?.total).toBe(
        oldReplyFails ? '3' : '2'
      )
      expect(
        useAccountDataStore.getState().getWalletSyncState(network, walletId).currentHeight
      ).toBe(oldReplyFails ? 90 : 100)
      expect(
        useAccountDataStore.getState().getWalletSyncState(network, walletId).lastPersistedHeight
      ).toBe(oldReplyFails ? 70 : 80)

      const nextRead = read()
      await new Promise(resolve => setImmediate(resolve))
      expect(replies).toHaveLength(firstReply + 3)
      replies[firstReply + 2].resolve({
        ...scope,
        isSyncing: false,
        lastPersistedHeight: null,
        balance: { total: '4' }
      })
      await nextRead
      expect(store.readZcashBalance(network, walletId, accountId)?.total).toBe('4')
      expect(
        useAccountDataStore.getState().getWalletSyncState(network, walletId).lastPersistedHeight
      ).toBeUndefined()
    } finally {
      unwatch()
      unwatchSync()
    }
  }
})

async function registerScope(walletId, accountId) {
  const [store, client, { useSettingsStore }, { useWalletStore }] = await Promise.all([
    import('../../../src/store/balance/index.ts'),
    import('../../../src/services/balance/index.ts'),
    import('../../../src/store/settings-store.ts'),
    import('../../../src/store/wallet-store.ts')
  ])
  const scope = {
    network: useWalletStore.getState().currentNetwork,
    walletId,
    accountId,
    endpointRuntimeKey: getChainEndpointRuntimeKey(
      useSettingsStore.getState().chainEndpointSettings
    )
  }
  const key = store.portfolioSnapshotKey(scope)
  store.getPortfolioSnapshot(key, scope)
  return { store, client, key, scope }
}

test('recovers a cold visible Portfolio and reuses only the active account cache', async t => {
  const previousChrome = globalThis.chrome
  const previousDocument = globalThis.document
  const cached = customPortfolioEnvelope()
  const { keyDomainId: walletId, accountId } = cached.result.model.scope
  const empty = { result: { ...cached.result, model: null } }
  let activeReply = empty
  const other = customPortfolioEnvelope('account:other')
  let refreshAvailable = false
  const sendMessage = t.mock.fn(async message => {
    if (message.expectedAccountId === accountId) return activeReply
    if (refreshAvailable && message.action === 'refresh' && message.automatic) return other
    if (refreshAvailable || message.action === 'refresh') throw new Error('Cache unavailable')
    return cached
  })
  globalThis.chrome = {
    storage: { local: emptyStorage, session: emptyStorage },
    runtime: {
      onMessage: { addListener() {}, removeListener() {} },
      connect: () => ({
        onDisconnect: { addListener() {} },
        postMessage() {},
        disconnect() {}
      }),
      sendMessage
    }
  }
  const { store, client, key, scope } = await registerScope(walletId, accountId)
  const { useWalletStore } = await import('../../../src/store/wallet-store.ts')
  const walletState = useWalletStore.getState()
  const walletStorage = useWalletStore.persist.getOptions().storage
  useWalletStore.persist.setOptions({ storage: { setItem() {} } })
  t.after(() => {
    useWalletStore.setState(walletState)
    useWalletStore.persist.setOptions({ storage: walletStorage })
    if (previousChrome === undefined) delete globalThis.chrome
    else globalThis.chrome = previousChrome
    if (previousDocument === undefined) delete globalThis.document
    else globalThis.document = previousDocument
  })
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const document = new EventTarget()
  document.visibilityState = 'visible'
  globalThis.document = document
  const { setCurrentAccount } = walletState
  setCurrentAccount(walletId, accountId)
  const unsubscribe = client.subscribePortfolioSnapshot(key, () => {}, {
    autoRefresh: false,
    refreshConfidential: false
  })
  try {
    await expect(client.readPortfolioSnapshot(key)).resolves.toBeNull()
    expect(store.getPortfolioSnapshot(key)).toMatchObject({ model: null, status: 'loading' })
    activeReply = cached
    t.mock.timers.tick(1_000)
    await new Promise(setImmediate)
    const warm = store.getPortfolioSnapshot(key)
    expect(warm).toMatchObject({ model: { assets: [{ asset: { id: customAssetId } }] } })
    t.mock.timers.tick(30_000)
    expect(sendMessage.mock.callCount()).toBe(2)

    const lateReply = Promise.withResolvers()
    activeReply = lateReply.promise
    const lateRead = client.readPortfolioSnapshot(key)
    const otherScope = { ...scope, accountId: other.result.model.scope.accountId }
    const otherKey = store.portfolioSnapshotKey(otherScope)
    setCurrentAccount(walletId, otherScope.accountId)
    expect(store.getPortfolioSnapshot(key).model).toBeNull()
    expect(store.getPortfolioSwitchPreview(walletId, accountId)).toBe(warm)
    expect(store.getPortfolioSwitchPreview(walletId, otherScope.accountId).model).toBeNull()
    expect(store.getPortfolioSnapshot(otherKey, otherScope).model).toBeNull()
    await expect(client.readPortfolioSnapshot(otherKey)).resolves.toBeNull()
    expect(store.getPortfolioSnapshot(otherKey).model).toBeNull()

    const stop = client.subscribePortfolioSnapshot(otherKey, () => {}, {
      autoRefresh: true,
      refreshConfidential: false
    })
    try {
      await new Promise(setImmediate)
      expect(store.getPortfolioSnapshot(otherKey)).toMatchObject({ status: 'error', model: null })
      refreshAvailable = true
      t.mock.timers.tick(1_000)
      await new Promise(setImmediate)
      expect(store.getPortfolioSnapshot(otherKey)).toMatchObject({
        status: 'ready',
        model: other.result.model
      })
    } finally {
      stop()
    }

    setCurrentAccount(walletId, accountId)
    expect(store.getPortfolioSnapshot(key)).toBe(warm)
    activeReply = empty
    await expect(client.readPortfolioSnapshot(key)).resolves.toBeNull()
    lateReply.resolve(cached)
    await expect(lateRead).resolves.toBeNull()
    expect(store.getPortfolioSnapshot(key)).toBe(warm)
  } finally {
    unsubscribe()
  }
})

test('deduplicates a cold-cache automatic refresh without broadening its selected chains', async () => {
  const previousChrome = globalThis.chrome
  const messages = []
  globalThis.chrome = {
    storage: { local: emptyStorage, session: emptyStorage },
    runtime: {
      sendMessage: async message => {
        messages.push(message)
        throw new Error('Network unavailable')
      }
    }
  }
  try {
    const {
      client: { refreshPortfolioSnapshot },
      key
    } = await registerScope('cold-wallet', 'cold-account')
    await expect(
      Promise.all([
        refreshPortfolioSnapshot(key, false, { chainIds: ['eip155:1'] }),
        refreshPortfolioSnapshot(key, false, { chainIds: ['eip155:1', 'eip155:1'] })
      ])
    ).resolves.toEqual([false, false])
    expect(messages).toEqual([
      {
        type: 'GET_PORTFOLIO',
        action: 'refresh',
        chainIds: ['eip155:1'],
        automatic: true,
        expectedWalletId: 'cold-wallet',
        expectedAccountId: 'cold-account'
      }
    ])
    await expect(refreshPortfolioSnapshot(key, false, { chainIds: ['eip155:1'] })).resolves.toBe(
      false
    )
    expect(messages).toHaveLength(2)
  } finally {
    if (previousChrome === undefined) delete globalThis.chrome
    else globalThis.chrome = previousChrome
  }
})

test('shares the automatic Confidential balance failure across subscribers without authorizing hardware', async () => {
  const previousChrome = globalThis.chrome
  const messages = []
  globalThis.chrome = {
    storage: { local: emptyStorage, session: emptyStorage },
    runtime: {
      onMessage: { addListener() {}, removeListener() {} },
      sendMessage: async message => {
        messages.push(message)
        return message.action === 'read'
          ? { result: { model: null, userAssets: [], detectedAssets: [], protocolAssets: [] } }
          : {
              error: 'Shield account requires authorization',
              balanceErrorCode: 'authorization_required'
            }
      }
    }
  }
  const subscriptions = []
  try {
    const {
      store: { getPortfolioSnapshot },
      client: { refreshConfidentialSnapshot, subscribePortfolioSnapshot },
      key
    } = await registerScope('shield-wallet', 'shield-account')
    const options = { autoRefresh: false, refreshConfidential: false, confidentialAuthorize: false }
    subscriptions.push(subscribePortfolioSnapshot(key, () => {}, options))
    subscriptions.push(subscribePortfolioSnapshot(key, () => {}, options))
    await expect
      .poll(() => getPortfolioSnapshot(key).confidential.failure)
      .toEqual({
        message: 'Connect your Shield account to load balances.',
        code: 'authorization_required'
      })
    expect(messages.filter(message => message.action === 'refresh')).toEqual([
      {
        type: 'GET_PORTFOLIO',
        action: 'refresh',
        channel: 'confidential',
        authorize: false,
        automatic: true,
        expectedWalletId: 'shield-wallet',
        expectedAccountId: 'shield-account'
      }
    ])
    await expect(refreshConfidentialSnapshot(key, { authorize: true })).resolves.toBe(false)
    expect(messages.at(-1)).toMatchObject({
      channel: 'confidential',
      authorize: true,
      automatic: false
    })
  } finally {
    subscriptions.forEach(unsubscribe => unsubscribe())
    if (previousChrome === undefined) delete globalThis.chrome
    else globalThis.chrome = previousChrome
  }
})

test('keeps a missing Shield login key visible instead of rewriting it as an unavailable account', async () => {
  const previousChrome = globalThis.chrome
  const keyMessage = 'The derived NEAR access key is not registered on the sender account'
  globalThis.chrome = {
    storage: { local: emptyStorage, session: emptyStorage },
    runtime: {
      onMessage: { addListener() {}, removeListener() {} },
      sendMessage: async message =>
        message.action === 'read'
          ? { result: { model: null, userAssets: [], detectedAssets: [], protocolAssets: [] } }
          : {
              error: keyMessage,
              balanceErrorCode: 'access_key_unavailable'
            }
    }
  }
  const subscriptions = []
  try {
    const {
      store: { getPortfolioSnapshot },
      client: { subscribePortfolioSnapshot },
      key
    } = await registerScope('shield-wallet-key', 'shield-account-key')
    subscriptions.push(
      subscribePortfolioSnapshot(key, () => {}, {
        autoRefresh: false,
        refreshConfidential: false,
        confidentialAuthorize: true
      })
    )
    await expect
      .poll(() => getPortfolioSnapshot(key).confidential.failure)
      .toEqual({
        message: keyMessage,
        code: 'access_key_unavailable'
      })
  } finally {
    subscriptions.forEach(unsubscribe => unsubscribe())
    if (previousChrome === undefined) delete globalThis.chrome
    else globalThis.chrome = previousChrome
  }
})

test('Bitcoin consumers share reads and reject stale or unrelated balance notifications', async t => {
  const previousChrome = globalThis.chrome
  const listeners = new Set()
  let activeAddressType = 'p2wpkh'
  let unblockRead
  let deferRead = false
  const catalog = () => ({
    result: {
      walletId: 'bitcoin-wallet',
      accountId: 'bitcoin-account',
      accountIndex: 0,
      accountDerivationPath: "m/84'/0'/0'/0/0",
      chainId: 'bip122:000000000019d6689c085ae165831e93',
      updatedAt: 123,
      activeAddressType,
      confirmedRaw: '0',
      availableRaw: '0',
      pendingRaw: '0',
      addresses: []
    }
  })
  const sendMessage = t.mock.fn(async message => {
    if (message.type === 'SET_ACTIVE_BITCOIN_ADDRESS_TYPE') activeAddressType = message.addressType
    const snapshot = catalog()
    if (deferRead && message.type === 'GET_BITCOIN_ADDRESS_BALANCES') {
      deferRead = false
      await new Promise(resolve => {
        unblockRead = resolve
      })
    }
    return snapshot
  })
  const extensionId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  globalThis.chrome = {
    storage: { local: emptyStorage, session: emptyStorage },
    runtime: {
      id: extensionId,
      onMessage: {
        addListener: listener => listeners.add(listener),
        removeListener: listener => listeners.delete(listener)
      },
      sendMessage
    }
  }
  t.after(() => {
    if (previousChrome === undefined) delete globalThis.chrome
    else globalThis.chrome = previousChrome
  })
  const { store, client, scope } = await registerScope('bitcoin-wallet', 'bitcoin-account')
  const detailUpdates = []
  const sendUpdates = []
  const unsubscribeDetail = client.subscribeBitcoinBalance(scope, () => {
    detailUpdates.push(store.getBitcoinBalance(scope)?.activeAddressType)
  })
  const unsubscribeSend = client.subscribeBitcoinBalance(scope, () => {
    sendUpdates.push(store.getBitcoinBalance(scope)?.activeAddressType)
  })
  const serviceWorker = {
    id: extensionId,
    url: `chrome-extension://${extensionId}/service-worker-loader.js`
  }
  const update = {
    type: 'PORTFOLIO_UPDATED',
    walletId: 'bitcoin-wallet',
    accountId: 'bitcoin-account',
    network: scope.network,
    channel: 'bitcoin',
    epoch: 1,
    revision: 1
  }
  const dispatch = (message, sender = serviceWorker) => {
    for (const listener of listeners) listener(message, sender)
  }
  try {
    await expect.poll(() => sendUpdates).toEqual(['p2wpkh'])
    expect(sendMessage.mock.callCount()).toBe(1)
    dispatch(update, { ...serviceWorker, url: `chrome-extension://${extensionId}/index.html` })
    dispatch({ ...update, accountId: 'other-account' })
    dispatch({ ...update, network: scope.network === 'mainnet' ? 'testnet' : 'mainnet' })
    dispatch({ ...update, channel: 'confidential' })
    await Promise.resolve()
    expect(sendMessage.mock.callCount()).toBe(1)

    deferRead = true
    dispatch(update)
    dispatch(update)
    await expect.poll(() => Boolean(unblockRead)).toBe(true)
    expect(sendMessage.mock.callCount()).toBe(2)
    await client.setBitcoinBalanceAddressType(scope, 'p2tr')
    unblockRead()
    await expect.poll(() => sendMessage.mock.callCount()).toBe(4)
    expect(detailUpdates).toEqual(sendUpdates)
    expect(sendUpdates[0]).toBe('p2wpkh')
    expect(sendUpdates.slice(1)).toEqual(expect.arrayContaining(['p2tr']))
    expect(sendUpdates.slice(1)).not.toContain('p2wpkh')
  } finally {
    unsubscribeDetail()
    unsubscribeSend()
  }
  expect(listeners.size).toBe(0)
})

test('uses the oldest public balance deadline unless a source already needs recovery', () => {
  const asset = { freshness: 'fresh', updatedAt: 9_500 }
  const chain = {
    chain: { family: 'solana' },
    status: 'ready',
    assets: [asset, { ...asset, updatedAt: 8_000 }]
  }
  expect(portfolioChainRefreshAt(chain, 1_000)).toBe(9_000)
  expect(portfolioChainRefreshAt({ ...chain, status: 'partial', assets: [asset] }, 1_000)).toBe(
    10_500
  )
  expect(portfolioChainRefreshAt({ ...chain, assets: [{ ...asset, freshness: 'stale' }] })).toBe(0)
  expect(portfolioChainRefreshAt({ ...chain, status: 'loading', assets: [] })).toBe(0)
  expect(portfolioChainRefreshAt({ ...chain, status: 'error' })).toBe(0)
  expect(portfolioChainRefreshAt({ ...chain, assets: [] })).toBe(Infinity)
})

test('leaves Zcash refresh scheduling to the Zcash sync runtime', () => {
  expect(portfolioChainRefreshAt({ chain: { family: 'zcash' }, status: 'error', assets: [] })).toBe(
    Infinity
  )
})

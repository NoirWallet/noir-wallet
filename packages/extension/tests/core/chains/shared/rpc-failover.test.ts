import { test } from 'node:test'
import { expect } from '@playwright/test'
import { isRpcEndpointError } from '../../../../src/lib/errors'
import { resolveZcashExplorer } from '../../../../src/lib/block-explorer-preferences'
import {
  ensureBonsaiEnabled,
  ensureRpcEndpointPreferencesLoaded,
  getPreferredRpcEndpointOption,
  getRpcEndpointOptions,
  getZcashRpcUrlsForNetwork,
  isBonsaiEnabled,
  refreshRpcEndpointRegistry,
  syncActiveRpcEndpointPreferencesFromStorage
} from '../../../../src/infrastructure/chains/rpc-endpoints'
import {
  getManagedRpcEndpointOptions,
  parseRpcRegistryDocument,
  setActiveRpcRegistryDocument
} from '../../../../src/infrastructure/chains/rpc-registry-client'
import {
  getEvmRpcEndpointOptions,
  resolveBitcoinRpcEndpointOptions,
  resolveNearRpcEndpointOptions,
  resolveSolanaRpcEndpointOptions
} from '../../../../src/infrastructure/chains/managed-rpc-endpoints'
import { getBitcoinChainId } from '../../../../src/core/chains/registry'
import { SOLANA_NETWORKS } from '../../../../src/config/networks'
import { broadcastTransaction } from '../../../../src/infrastructure/chains/transaction-broadcast'

test('broadcast starts at most five distinct providers together and stops at first acceptance', async () => {
  const attempts: string[] = []
  const stopped: string[] = []
  const accepted = broadcastTransaction(
    [
      'us.rpc.test',
      'eu.rpc.test',
      'second.test',
      'third.test',
      'fourth.test',
      'fifth.test',
      'sixth.test'
    ],
    async (host, signal) => {
      attempts.push(host)
      if (host === 'fifth.test') return 'accepted'
      return new Promise<never>((_, reject) => {
        signal.addEventListener(
          'abort',
          () => {
            stopped.push(host)
            reject(signal.reason)
          },
          { once: true }
        )
      })
    },
    { url: host => `https://${host}` }
  )
  await Promise.resolve()
  expect(attempts).toEqual([
    'us.rpc.test',
    'second.test',
    'third.test',
    'fourth.test',
    'fifth.test'
  ])
  await expect(accepted).resolves.toBe('accepted')
  expect(stopped).toEqual(['us.rpc.test', 'second.test', 'third.test', 'fourth.test'])
})

test('broadcast fills spare slots with distinct regional hosts and cancels all on abort', async () => {
  const controller = new AbortController()
  const attempts = new Map<string, AbortSignal>()
  const pending = broadcastTransaction(
    ['us.rpc.test', 'us.rpc.test/path', 'eu.rpc.test', 'sg.rpc.test', 'other.test'],
    async (host, signal) => {
      attempts.set(host, signal)
      return new Promise<never>((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      )
    },
    { signal: controller.signal, url: host => `https://${host}` }
  )
  await Promise.resolve()
  controller.abort()
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' })
  expect([...attempts.keys()]).toEqual(['us.rpc.test', 'other.test', 'eu.rpc.test', 'sg.rpc.test'])
  for (const signal of attempts.values()) expect(signal.aborted).toBe(true)
})

test('bundles the primary Zcash endpoint and a fallback before the registry is loaded', () => {
  expect(getRpcEndpointOptions('zcash').map(option => option.id)).toEqual([
    'zec-rocks',
    'deltarpc-web'
  ])
})

test('bundles NEAR failover endpoints before the registry is loaded', () => {
  setActiveRpcRegistryDocument(null)
  expect(resolveNearRpcEndpointOptions('mainnet').map(option => option.id)).toEqual([
    'fastnear',
    'delta',
    'official'
  ])
  expect(resolveNearRpcEndpointOptions('testnet').map(option => option.id)).toEqual([
    'official',
    'fastnear'
  ])
})

test('validates the versioned multi-chain RPC registry at the extension boundary', () => {
  const registry = parseRpcRegistryDocument({
    version: 1,
    updatedAt: '2026-09-07T00:00:00.000Z',
    chains: [
      {
        id: 'zcash-mainnet',
        chain: 'zcash',
        network: 'mainnet',
        label: 'Zcash',
        iconChain: 'zec',
        probe: 'zcash-lightwalletd-grpc-web',
        explorers: [{ label: 'Unsafe', baseUrl: 'http://localhost', transactionPath: 'tx' }],
        endpoints: [{ id: 'primary', label: 'Primary', url: 'https://rpc.example.com/' }]
      },
      {
        id: 'bip122:000000000019d6689c085ae165831e93',
        chain: 'bitcoin',
        network: 'mainnet',
        label: 'Bitcoin',
        iconChain: 'btc',
        probe: 'bitcoin-esplora',
        endpoints: [
          { id: 'btc-primary', label: 'BTC Primary', url: 'https://btc.example.com/api/' }
        ]
      }
    ]
  })

  expect(registry?.chains).toHaveLength(2)
  expect(registry?.chains[0].explorers).toBeUndefined()
  expect(registry?.chains[0].endpoints[0].url).toBe('https://rpc.example.com')
  expect(registry?.chains[1].endpoints[0].url).toBe('https://btc.example.com/api/')
  expect(
    parseRpcRegistryDocument({
      version: 1,
      updatedAt: '2026-09-07T00:00:00.000Z',
      chains: [
        {
          id: 'zcash-mainnet',
          chain: 'zcash',
          network: 'mainnet',
          label: 'Zcash',
          iconChain: 'zec',
          probe: 'zcash-lightwalletd-grpc-web',
          endpoints: [{ id: 'unsafe', label: 'Unsafe', url: 'http://rpc.example.com' }]
        }
      ]
    })
  ).toBeNull()
})

test('scopes remote RPC endpoints by chain, network, and protocol', () => {
  const bonsaiDefault = resolveZcashExplorer('testnet')
  const explorer = { label: 'Managed', baseUrl: 'https://explorer.example', transactionPath: 'tx' }
  const document = parseRpcRegistryDocument({
    version: 1,
    updatedAt: '2026-09-30T00:00:00.000Z',
    chains: [
      ...['mainnet', 'testnet'].map(network => ({
        id: `zcash-${network}`,
        chain: 'zcash',
        network,
        label: 'Zcash',
        iconChain: 'zec',
        probe: 'zcash-lightwalletd-grpc-web',
        explorers: [explorer],
        endpoints: getRpcEndpointOptions('zcash')
      })),
      {
        id: 'eip155:1',
        chain: 'eip155',
        network: 'mainnet',
        label: 'Ethereum',
        iconChain: 'eth',
        probe: 'evm-json-rpc',
        endpoints: [
          { id: 'primary', label: 'Primary', url: 'https://rpc.example.com/eth' },
          { id: 'secondary', label: 'Secondary', url: 'https://backup.example.com/eth' }
        ]
      }
    ]
  })
  expect(document).not.toBeNull()
  if (!document) return
  setActiveRpcRegistryDocument(document)

  try {
    expect(resolveZcashExplorer('mainnet')).toEqual(explorer)
    expect(resolveZcashExplorer('testnet')).toEqual(bonsaiDefault)
    expect(getManagedRpcEndpointOptions('eip155:1', 'mainnet', 'evm-json-rpc')[0].url).toBe(
      'https://rpc.example.com/eth'
    )
    expect(getEvmRpcEndpointOptions('mainnet', 'eip155:1').map(endpoint => endpoint.id)).toEqual([
      'primary',
      'secondary'
    ])
    expect(getManagedRpcEndpointOptions('eip155:1', 'testnet', 'evm-json-rpc')).toEqual([])
    expect(getManagedRpcEndpointOptions('eip155:42161', 'mainnet', 'evm-json-rpc')).toEqual([])
    expect(getManagedRpcEndpointOptions('eip155:1', 'mainnet', 'near-json-rpc')).toEqual([])
  } finally {
    setActiveRpcRegistryDocument(null)
  }
})

test('uses managed Bitcoin, Solana, and NEAR endpoints only for their matching networks', () => {
  const document = parseRpcRegistryDocument({
    version: 1,
    updatedAt: '2026-09-30T00:00:00.000Z',
    chains: [
      {
        id: getBitcoinChainId('mainnet'),
        chain: 'bitcoin',
        network: 'mainnet',
        label: 'Bitcoin',
        iconChain: 'btc',
        probe: 'bitcoin-esplora',
        endpoints: [{ id: 'managed-btc', label: 'Managed BTC', url: 'https://btc.example.com' }]
      },
      {
        id: SOLANA_NETWORKS.mainnet.chainId,
        chain: 'solana',
        network: 'mainnet',
        label: 'Solana',
        iconChain: 'sol',
        probe: 'solana-json-rpc',
        endpoints: [{ id: 'managed-sol', label: 'Managed SOL', url: 'https://sol.example.com' }]
      },
      {
        id: 'near:mainnet',
        chain: 'near',
        network: 'mainnet',
        label: 'NEAR',
        iconChain: 'near',
        probe: 'near-json-rpc',
        endpoints: [{ id: 'managed-near', label: 'Managed NEAR', url: 'https://near.example.com' }]
      }
    ]
  })
  expect(document).not.toBeNull()
  if (!document) return
  setActiveRpcRegistryDocument(document)

  try {
    expect(resolveBitcoinRpcEndpointOptions('mainnet')[0]).toEqual({
      id: 'managed-btc',
      baseUrl: 'https://btc.example.com/'
    })
    expect(resolveSolanaRpcEndpointOptions('mainnet')[0].id).toBe('managed-sol')
    expect(resolveNearRpcEndpointOptions('mainnet')[0].id).toBe('managed-near')
    expect(resolveBitcoinRpcEndpointOptions('testnet')[0].id).not.toBe('managed-btc')
    expect(resolveSolanaRpcEndpointOptions('devnet')[0].id).not.toBe('managed-sol')
    expect(resolveNearRpcEndpointOptions('testnet')[0].id).not.toBe('managed-near')
  } finally {
    setActiveRpcRegistryDocument(null)
  }
})

test('counts endpoint connectivity errors but ignores local worker timeouts', () => {
  expect(isRpcEndpointError('gRPC transport error: UNAVAILABLE')).toBe(true)
  expect(isRpcEndpointError('NetworkError when attempting to fetch resource.')).toBe(true)
  expect(isRpcEndpointError('Failed to resolve chain height from network and wallet summary')).toBe(
    true
  )
  expect(isRpcEndpointError('Offscreen RPC timeout: wallet.getWalletSummary')).toBe(false)
  expect(isRpcEndpointError('WALLET_DIRTY')).toBe(false)
})

test('mainnet Bonsai keeps the last valid channel flag through registry refresh failures', async context => {
  const originalChrome = globalThis.chrome
  const store = {
    id: 'mfoghjbpfanobmnoemoepenjjcmfpmdn',
    installType: 'normal'
  }
  let installation: { id: string; installType: string; updateUrl?: string } | undefined = store
  let now = Date.now()
  context.mock.method(Date, 'now', () => now)
  const endpoints = getRpcEndpointOptions('zcash')
  const load = async (bonsaiEnabled: unknown, successAt: unknown = now, network = 'mainnet') => {
    const cache = {
      rpc_registry_refresh_v1: { successAt },
      rpc_registry_cache_v1: {
        version: 1,
        updatedAt: '2026-12-12',
        chains: [
          {
            id: `zcash-${network}`,
            chain: 'zcash',
            network,
            label: 'Zcash',
            iconChain: 'zec',
            probe: 'zcash-lightwalletd-grpc-web',
            bonsaiEnabled,
            endpoints
          }
        ]
      }
    }
    globalThis.chrome = {
      management: { getSelf: async () => installation },
      storage: {
        local: {
          get: async () => cache,
          set: async (changes: Record<string, unknown>) => {
            Object.assign(cache, changes)
          }
        }
      }
    } as typeof chrome
    await syncActiveRpcEndpointPreferencesFromStorage()
  }
  context.after(() => {
    if (originalChrome === undefined) Reflect.deleteProperty(globalThis, 'chrome')
    else globalThis.chrome = originalChrome
    setActiveRpcRegistryDocument(null)
  })
  const storeOnly = { chromeStore: true, nonStore: false }
  const previewOnly = { chromeStore: false, nonStore: true }
  for (const flag of [undefined, true, { chromeStore: 'true' }, previewOnly]) {
    await load(flag)
    expect(isBonsaiEnabled('mainnet')).toBe(false)
  }
  await load(storeOnly, now, 'testnet')
  expect(isBonsaiEnabled('mainnet')).toBe(false)
  await load(storeOnly, null)
  expect(isBonsaiEnabled('mainnet')).toBe(false)
  for (const official of [store, { ...store, updateUrl: 'https://updates.example.com/crx' }]) {
    installation = official
    await load(storeOnly)
    expect(await ensureBonsaiEnabled('mainnet')).toBe(true)
  }
  now += 30 * 60_000
  expect(isBonsaiEnabled('mainnet')).toBe(true)
  const fetchRegistry = context.mock.method(globalThis, 'fetch', async () => {
    throw new Error('Registry offline')
  })
  expect(await ensureBonsaiEnabled('mainnet')).toBe(true)
  expect(fetchRegistry.mock.callCount()).toBe(1)
  await syncActiveRpcEndpointPreferencesFromStorage()
  expect(isBonsaiEnabled('mainnet')).toBe(true)
  await load(previewOnly)
  expect(isBonsaiEnabled('mainnet')).toBe(false)
  for (const ambiguous of [
    { ...store, id: 'dhcnpphejngcaacmaeaakadfdihicohd' },
    { ...store, installType: 'admin' }
  ]) {
    installation = ambiguous
    await load({ chromeStore: true, nonStore: true })
    expect(isBonsaiEnabled('mainnet')).toBe(false)
  }
  installation = { ...store, installType: 'development' }
  await load(storeOnly)
  expect(isBonsaiEnabled('mainnet')).toBe(false)
  await load(previewOnly)
  expect(isBonsaiEnabled('mainnet')).toBe(true)
  await load({ nonStore: false })
  expect(isBonsaiEnabled('mainnet')).toBe(false)
  installation = undefined
  await load({ chromeStore: true, nonStore: true })
  expect(isBonsaiEnabled('mainnet')).toBe(false)
  expect(isBonsaiEnabled('testnet')).toBe(true)
})

test('uses the full ordered registry pool for Zcash Auto', async () => {
  const originalEndpoints = getRpcEndpointOptions('zcash')
  const additionalEndpoints = Array.from({ length: 7 }, (_, index) => ({
    id: `backup-${index + 2}`,
    label: `Backup ${index + 2}`,
    url: `https://backup-${index + 2}.example.com`
  }))
  const cachedRegistry = parseRpcRegistryDocument({
    version: 1,
    updatedAt: '2026-09-30T00:00:00.000Z',
    chains: [
      {
        id: 'zcash-mainnet',
        chain: 'zcash',
        network: 'mainnet',
        label: 'Zcash',
        iconChain: 'zec',
        probe: 'zcash-lightwalletd-grpc-web',
        endpoints: [
          { id: 'preferred', label: 'Preferred', url: 'https://preferred.example.com' },
          { id: 'fallback', label: 'Fallback', url: 'https://fallback.example.com' },
          { id: 'duplicate', label: 'Duplicate', url: 'https://fallback.example.com/' },
          ...additionalEndpoints,
          { id: 'retired', label: 'Retired', url: 'https://zcash-mainnet.chainsafe.dev' }
        ]
      }
    ]
  })
  expect(cachedRegistry).not.toBeNull()
  if (!cachedRegistry) return
  const storedSettings = {
    state: { rpcEndpointPreferences: { zcash: 'fallback' } },
    version: 0
  }
  const writes: unknown[] = []
  let cachedValue: unknown = cachedRegistry
  let refreshedValue: typeof cachedRegistry | undefined
  const registryRequests: string[] = []
  const originalChrome = globalThis.chrome
  const originalFetch = globalThis.fetch
  globalThis.chrome = {
    storage: {
      local: {
        get: async (key: string) =>
          key === 'wallet_settings'
            ? { wallet_settings: storedSettings }
            : { rpc_registry_cache_v1: cachedValue },
        set: async (value: unknown) => {
          writes.push(value)
        }
      }
    }
  } as typeof chrome
  globalThis.fetch = async input => {
    registryRequests.push(String(input))
    if (refreshedValue) return Response.json(refreshedValue)
    throw new Error('Registry offline')
  }

  try {
    cachedValue = parseRpcRegistryDocument({
      ...cachedRegistry,
      chains: cachedRegistry.chains.map(chain => ({
        ...chain,
        endpoints: chain.endpoints.filter(endpoint => endpoint.id === 'fallback')
      }))
    })
    await expect(syncActiveRpcEndpointPreferencesFromStorage()).resolves.toEqual({
      zcash: 'fallback'
    })
    expect(getPreferredRpcEndpointOption('zcash').id).toBe('fallback')
    expect(getRpcEndpointOptions('zcash').map(option => option.id)).toEqual(['fallback'])
    expect(writes).toEqual([])

    cachedValue = cachedRegistry
    await expect(syncActiveRpcEndpointPreferencesFromStorage()).resolves.toEqual({
      zcash: 'preferred'
    })
    expect(getPreferredRpcEndpointOption('zcash').id).toBe('preferred')
    await expect(ensureRpcEndpointPreferencesLoaded()).resolves.toEqual({ zcash: 'preferred' })
    expect(getZcashRpcUrlsForNetwork('mainnet', 'unused')).toEqual([
      'https://preferred.example.com',
      'https://fallback.example.com',
      ...additionalEndpoints.map(endpoint => endpoint.url)
    ])
    await expect(refreshRpcEndpointRegistry()).resolves.toEqual({ zcash: 'preferred' })
    expect(writes).toEqual([{ rpc_registry_refresh_v1: { attemptAt: expect.any(Number) } }])
    expect(registryRequests).toHaveLength(1)
    expect(registryRequests[0]).toContain('/v1/rpc-endpoints')

    refreshedValue = {
      ...cachedRegistry,
      chains: cachedRegistry.chains.map(chain => ({
        ...chain,
        endpoints: chain.endpoints.toReversed()
      }))
    }
    await expect(refreshRpcEndpointRegistry()).resolves.toEqual({ zcash: 'backup-8' })
    expect(getZcashRpcUrlsForNetwork('mainnet', 'unused')).toEqual([
      ...additionalEndpoints.toReversed().map(endpoint => endpoint.url),
      'https://fallback.example.com',
      'https://preferred.example.com'
    ])
    expect(registryRequests).toHaveLength(2)
    expect(writes).not.toContainEqual(
      expect.objectContaining({ wallet_settings: expect.anything() })
    )

    cachedValue = parseRpcRegistryDocument({
      ...cachedRegistry,
      chains: cachedRegistry.chains.map(chain => ({
        ...chain,
        endpoints: chain.endpoints.filter(endpoint => endpoint.id === 'preferred')
      }))
    })
    await syncActiveRpcEndpointPreferencesFromStorage()
    expect(getRpcEndpointOptions('zcash').map(option => option.id)).toEqual(['preferred'])
  } finally {
    // The Zcash runtime pool is separate from the shared managed registry.
    cachedValue = {
      ...cachedRegistry,
      chains: cachedRegistry.chains.map(chain => ({ ...chain, endpoints: originalEndpoints }))
    }
    await syncActiveRpcEndpointPreferencesFromStorage()
    setActiveRpcRegistryDocument(null)
    globalThis.fetch = originalFetch
    if (originalChrome === undefined) delete globalThis.chrome
    else globalThis.chrome = originalChrome
  }
})

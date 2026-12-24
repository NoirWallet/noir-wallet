import { test } from 'node:test'
import { expect } from '@playwright/test'

import { getEvmNetworkConfigs } from '../../../src/config/networks.ts'
import { createInitialProductChainRegistry } from '../../../src/core/chains/registry/index.ts'
import {
  createDetectedEvmAssetRecord,
  detectedEvmAssetToDefinition,
  parseDetectedEvmAssetRecord
} from '../../../src/core/chains/user-assets/index.ts'
import {
  ChromeDetectedEvmAssetCatalogRepository,
  EvmTokenDiscoveryClient,
  getDetectedEvmAssetCatalogStorageKey
} from '../../../src/infrastructure/chains/evm/index.ts'
import { EvmTokenDiscoverySchedule } from '../../../src/infrastructure/chains/evm/evm-token-discovery-schedule.ts'
import {
  ChromeTokenVisibilityRepository,
  getTokenVisibilityStorageKey
} from '../../../src/infrastructure/portfolio/chrome-token-visibility.ts'
import {
  DetectedEvmAssetCoordinator,
  incomingEvmTokenReceipts
} from '../../../src/services/tokens/detected-evm-asset-coordinator.ts'
import { TokenTradabilityService } from '../../../src/services/tokens/token-tradability.ts'
import {
  getPancakeSwapTokenIcon,
  readPancakeSwapTokens
} from '../../../src/services/tokens/pancakeswap.ts'

const NOW = 1_800_000_000_000
const ADDRESS = `0x${'1'.repeat(40)}`
const CONTRACT = `0x${'2'.repeat(40)}`
const ASSET_ID = `eip155:1/erc20:${CONTRACT}`

function memoryChrome() {
  const storage = new Map()
  return {
    storage,
    chrome: {
      storage: {
        local: {
          get: async key => {
            const keys = Array.isArray(key) ? key : [key]
            return Object.fromEntries(
              keys
                .filter(candidate => storage.has(candidate))
                .map(candidate => [candidate, storage.get(candidate)])
            )
          },
          set: async values => {
            for (const [key, value] of Object.entries(values)) storage.set(key, value)
          },
          remove: async key => {
            for (const candidate of Array.isArray(key) ? key : [key]) storage.delete(candidate)
          }
        }
      }
    }
  }
}

test('strictly represents auto-detected Tokens without promoting them to trusted assets', () => {
  const chains = createInitialProductChainRegistry('mainnet')
  const record = createDetectedEvmAssetRecord(chains, {
    chainId: 'eip155:1',
    contractAddress: CONTRACT,
    metadata: { name: 'Tether USD', symbol: 'USDT', decimals: 6 },
    detectedAt: NOW,
    lastSeenAt: NOW
  })
  expect(parseDetectedEvmAssetRecord(chains, record)).toEqual(record)
  expect(detectedEvmAssetToDefinition(record)).toMatchObject({
    source: 'discovered',
    verification: 'unverified',
    reference: CONTRACT
  })
  expect(() => parseDetectedEvmAssetRecord(chains, { ...record, lastSeenAt: NOW - 1 })).toThrow(
    /timestamps/
  )
})

test('strictly parses the credential-free discovery proxy response', async () => {
  const chains = createInitialProductChainRegistry('mainnet')
  const requests = []
  let partial = false
  const client = new EvmTokenDiscoveryClient({
    chains,
    origin: 'https://history.example',
    fetch: async input => {
      requests.push(String(input))
      return new Response(
        JSON.stringify({
          version: 1,
          partial,
          assets: [
            {
              chainId: 'eip155:1',
              contractAddress: CONTRACT,
              balanceRawInteger: '1000000',
              metadata: {
                name: 'Ignored Hint',
                symbol: 'USDT',
                decimals: 6,
                iconUrl:
                  'https://history.example/token-icon?source=https%3A%2F%2Fassets-cdn.trustwallet.com%2Fblockchains%2Fethereum%2Fassets%2Ftoken%2Flogo.png'
              }
            }
          ]
        }),
        { headers: { 'Content-Type': 'application/json' } }
      )
    }
  })
  const candidates = await client.discover(ADDRESS, ['eip155:1'])
  expect(candidates).toEqual([
    {
      assetId: ASSET_ID,
      chainId: 'eip155:1',
      contractAddress: CONTRACT,
      iconUrl:
        'https://history.example/token-icon?source=https%3A%2F%2Fassets-cdn.trustwallet.com%2Fblockchains%2Fethereum%2Fassets%2Ftoken%2Flogo.png'
    }
  ])
  expect(requests).toEqual([`https://history.example/balances?address=${ADDRESS}&chainIds=1`])
  partial = true
  await expect(client.discover(ADDRESS, ['eip155:1'])).resolves.toEqual(candidates)
  await expect(client.discover(ADDRESS, ['eip155:56'])).rejects.toThrow(/does not match/)
  partial = 'true'
  await expect(client.discover(ADDRESS, ['eip155:1'])).rejects.toThrow(/Invalid token discovery/)
})

function tokenCandidate(chain, contractAddress = CONTRACT) {
  return {
    assetId: `eip155:${chain}/erc20:${contractAddress}`,
    chainId: `eip155:${chain}`,
    contractAddress
  }
}

function tradabilityResponse(tokens) {
  return Response.json({ code: 0, data: { tokens } })
}

const mainnetEvmNetworks = getEvmNetworkConfigs('mainnet')

function intentsCatalogToken(candidate) {
  return {
    rheaChainId: candidate.chainId.slice('eip155:'.length),
    rheaAddress: candidate.contractAddress,
    sources: ['nearintents']
  }
}

test('uses the Intents catalog first and persists chain-specific whitelist decisions', async () => {
  const storage = memoryChrome().chrome.storage.local
  const known = tokenCandidate(56, `0x${'a'.repeat(40)}`)
  const bnb = tokenCandidate(56)
  const ethereum = tokenCandidate(1)
  const requests = []
  let catalog = []
  const discovery = {
    evmNetworks: mainnetEvmNetworks,
    refreshCatalog: async () => {
      catalog = [intentsCatalogToken(known)]
    }
  }
  const options = {
    readCatalog: () => catalog,
    storage,
    now: () => NOW,
    fetch: async (url, init) => {
      requests.push({
        url,
        method: init.method,
        credentials: init.credentials,
        body: JSON.parse(init.body)
      })
      return tradabilityResponse({ 56: [CONTRACT], 1: [] })
    }
  }
  const service = new TokenTradabilityService('mainnet', options)
  expect((await service.filter([known], discovery)).candidates).toEqual([known])
  expect(requests).toEqual([])

  const candidates = [known, bnb, ethereum]
  const concurrent = await Promise.all([
    service.filter(candidates, discovery),
    service.filter([bnb], discovery)
  ])
  expect(concurrent.map(result => result.candidates)).toEqual([[known, bnb], [bnb]])
  expect(requests).toEqual([
    {
      url: 'https://api.zknoir.com/v1/token/tradable',
      method: 'POST',
      credentials: 'omit',
      body: { tokens: { 1: [CONTRACT], 56: [CONTRACT] } }
    }
  ])

  const restarted = new TokenTradabilityService('mainnet', options)
  const visibility = { evmNetworks: mainnetEvmNetworks, detectedAssets: [bnb, ethereum] }
  expect(await restarted.readAllowedAssetIds({ ...visibility, detectedAssets: [] })).toEqual(
    new Set([known.assetId])
  )
  expect(await restarted.readAllowedAssetIds(visibility)).toEqual(
    new Set([known.assetId, bnb.assetId])
  )
  expect((await restarted.filter(candidates, discovery)).candidates).toEqual([known, bnb])
  const testnet = new TokenTradabilityService('testnet', options)
  expect((await testnet.filter([ethereum], discovery)).candidates).toEqual([ethereum])
  expect(await testnet.readAllowedAssetIds(visibility)).toEqual(new Set())
  expect(requests).toHaveLength(1)
})

test('rechecks expired whitelist decisions without replacing them on a failed batch', async () => {
  const storage = memoryChrome().chrome.storage.local
  const known = tokenCandidate(56, `0x${'a'.repeat(40)}`)
  const bnb = tokenCandidate(56)
  const ethereum = tokenCandidate(1)
  const candidates = [known, bnb, ethereum]
  const catalog = [intentsCatalogToken(known)]
  const discovery = { evmNetworks: mainnetEvmNetworks }
  const requests = []
  let now = NOW
  let respond = () => tradabilityResponse({ 56: [CONTRACT], 1: [] })
  const service = new TokenTradabilityService('mainnet', {
    readCatalog: () => catalog,
    storage,
    now: () => now,
    fetch: async (_url, init) => {
      requests.push(JSON.parse(init.body))
      return respond()
    }
  })
  await service.filter(candidates, discovery)

  const hour = 60 * 60 * 1000
  now += hour
  respond = () => tradabilityResponse({ 1: [] })
  expect((await service.filter(candidates, discovery)).candidates).toEqual([known, bnb])
  expect(requests.at(-1)).toEqual({ tokens: { 1: [CONTRACT] } })

  now = NOW + 24 * hour
  for (const failure of [
    () => new Response(null, { status: 503 }),
    () => Response.json({ code: 1, data: { tokens: { 56: [], 1: [] } } }),
    () => tradabilityResponse({ 56: [] }),
    () => tradabilityResponse({ 56: [], 137: [] }),
    () => tradabilityResponse({ 56: [], 1: [known.contractAddress] })
  ]) {
    respond = failure
    expect(await service.filter(candidates, discovery)).toEqual({
      candidates: [known, bnb],
      visibilityChanged: false
    })
    expect(requests.at(-1)).toEqual({ tokens: { 1: [CONTRACT], 56: [CONTRACT] } })
  }

  respond = () => tradabilityResponse({ 56: [], 1: [CONTRACT] })
  expect(await service.filter(candidates, discovery)).toEqual({
    candidates: [known, ethereum],
    visibilityChanged: true
  })
  expect(
    await service.readAllowedAssetIds({ ...discovery, detectedAssets: [bnb, ethereum] })
  ).toEqual(new Set([known.assetId, ethereum.assetId]))
  expect(requests).toHaveLength(8)
})

function tokenRpc(getErc20Balance) {
  return {
    assertExpectedChain: async () => {},
    getCode: async () => '0x1234',
    callContract: async (_, selector) =>
      selector === '0x313ce567'
        ? `0x${'12'.padStart(64, '0')}`
        : `0x${Buffer.from('REAL').toString('hex').padEnd(64, '0')}`,
    getErc20Balance
  }
}

test('a late inventory keeps newer activity timestamps and still stores other holdings', async context => {
  const previousChrome = globalThis.chrome
  globalThis.chrome = memoryChrome().chrome
  context.after(() => {
    globalThis.chrome = previousChrome
  })
  const chains = createInitialProductChainRegistry('mainnet')
  const repository = new ChromeDetectedEvmAssetCatalogRepository('mainnet', chains)
  const first = tokenCandidate(1)
  const second = tokenCandidate(1, `0x${'3'.repeat(40)}`)
  const started = Promise.withResolvers()
  const inventory = Promise.withResolvers()
  let now = NOW
  const coordinator = new DetectedEvmAssetCoordinator({
    chains,
    repository,
    schedule: new EvmTokenDiscoverySchedule('mainnet'),
    discovery: {
      available: true,
      discover: async () => {
        started.resolve()
        return inventory.promise
      }
    },
    resolveRpc: () => tokenRpc(async () => '1'),
    now: () => now
  })
  const scan = coordinator.refresh([{ address: ADDRESS, chainIds: [first.chainId] }])
  await started.promise
  now++
  await coordinator.refreshFromActivity(
    [{ ...first, recipient: ADDRESS, previouslySeen: false }],
    new Set(),
    async () => true
  )
  inventory.resolve([first, second])
  await expect(scan).resolves.toBe(true)
  expect(await repository.list()).toMatchObject([
    { assetId: first.assetId, detectedAt: now, lastSeenAt: now },
    { assetId: second.assetId }
  ])
})

test('retries only failed incoming ERC-20 holdings after cooldown and worker restart', async () => {
  const incoming = (id, token, address = ADDRESS) => ({
    id,
    source: 'rpc',
    status: 'final',
    snapshot: {
      direction: 'incoming',
      primaryAmount: { assetId: token.assetId, amountRaw: '1', metadata: { symbol: 'FAKE' } },
      recipient: { chainId: token.chainId, address }
    }
  })
  const token = tokenCandidate(1)
  const empty = tokenCandidate(1, `0x${'3'.repeat(40)}`)
  const known = tokenCandidate(1, `0x${'4'.repeat(40)}`)
  const previous = incoming('old', tokenCandidate(1, `0x${'5'.repeat(40)}`))
  const items = [
    previous,
    incoming('other', tokenCandidate(1, `0x${'6'.repeat(40)}`), CONTRACT),
    incoming('known', known),
    incoming('spent', empty),
    incoming('first', token),
    incoming('second', token)
  ]
  const addresses = { main: ADDRESS, privateAddress: null }
  const receipts = incomingEvmTokenReceipts(items, [previous], addresses)
  const cached = incomingEvmTokenReceipts(items, items, addresses)
  const saved = []
  const reads = []
  const session = memoryChrome().chrome.storage.local
  let now = NOW
  const createCoordinator = () =>
    new DetectedEvmAssetCoordinator({
      chains: createInitialProductChainRegistry('mainnet'),
      schedule: new EvmTokenDiscoverySchedule('mainnet', undefined, () => now, session),
      repository: {
        list: async () => [],
        upsert: async records => {
          saved.push(...records)
          return true
        }
      },
      discovery: { available: false },
      resolveRpc: () =>
        tokenRpc(async (contract, owner) => {
          reads.push([contract, owner])
          if (contract === CONTRACT && now === NOW) throw new Error('RPC unavailable')
          return contract === empty.contractAddress ? '0' : '1'
        }),
      now: () => now
    })
  const knownIds = new Set([known.assetId])
  await createCoordinator().refreshFromActivity(receipts, knownIds, async () => true)
  const restarted = createCoordinator()
  now += 3 * 60_000 - 1
  await restarted.refreshFromActivity(cached, knownIds, async () => true)
  expect(saved).toEqual([])
  expect(reads.sort()).toEqual([
    [CONTRACT, ADDRESS],
    [empty.contractAddress, ADDRESS]
  ])
  now++
  await Promise.all([
    restarted.refreshFromActivity(cached, knownIds, async () => true),
    restarted.refreshFromActivity(cached, knownIds, async () => true)
  ])
  now += 6 * 60_000
  await restarted.refreshFromActivity(cached, knownIds, async () => true)
  expect(reads.slice(2)).toEqual([[CONTRACT, ADDRESS]])
  expect(saved).toMatchObject([{ assetId: ASSET_ID, metadata: { symbol: 'REAL', decimals: 18 } }])
})

test('manual discovery joins ongoing work and respects a five-minute cooldown across restarts', async () => {
  const storage = memoryChrome().chrome.storage.local
  let now = NOW
  const firstRequest = Promise.withResolvers()
  let discoveryRequests = 0
  const discover = async () => {
    discoveryRequests++
    if (discoveryRequests === 1) await firstRequest.promise
    return []
  }
  let schedule = new EvmTokenDiscoverySchedule('mainnet', storage)
  const run = force =>
    schedule.run(
      ADDRESS,
      force ? ['eip155:137', 'eip155:1'] : ['eip155:1', 'eip155:137'],
      now,
      force,
      discover
    )
  const concurrent = Promise.all([run(false), run(true)])
  firstRequest.resolve()
  await concurrent
  expect(discoveryRequests).toBe(1)

  schedule = new EvmTokenDiscoverySchedule('mainnet', storage)
  now += 5 * 60_000 - 1
  await run(true)
  expect(discoveryRequests).toBe(1)
  now += 1
  await Promise.all([run(false), run(true)])
  expect(discoveryRequests).toBe(2)
})

test('waits three minutes after failed discovery and 24 hours after success across restarts', async () => {
  const storage = memoryChrome().chrome.storage.local
  const requests = []
  const minute = 60_000
  let now = NOW
  let unavailable = true
  const run = (chainId = 'eip155:1') =>
    new EvmTokenDiscoverySchedule('mainnet', storage, () => now).run(
      ADDRESS,
      [chainId],
      now,
      false,
      async (_address, chainIds) => {
        requests.push(chainIds)
        if (unavailable) {
          now += 10_000
          throw new Error('Discovery timed out')
        }
        return []
      }
    )

  await run()
  now += 3 * minute - 1
  await run()
  expect(requests).toEqual([['eip155:1']])
  now += 1
  await run()
  await run('eip155:137')
  expect(requests).toEqual([['eip155:1'], ['eip155:1'], ['eip155:137']])

  now += 3 * minute - 10_000 - 1
  await run()
  expect(requests).toHaveLength(3)
  now += 1
  unavailable = false
  await run()
  expect(requests).toHaveLength(4)

  now += 24 * 60 * minute - 1
  await run()
  expect(requests).toHaveLength(4)
  now += 1
  await run()
  expect(requests).toHaveLength(5)
})

test('uses the PancakeSwap icon only when discovery and stored metadata have no icon', async context => {
  const chains = createInitialProductChainRegistry('mainnet')
  const record = createDetectedEvmAssetRecord(chains, {
    chainId: 'eip155:1',
    contractAddress: CONTRACT,
    metadata: { name: 'Example Token', symbol: 'EXT', decimals: 18 },
    detectedAt: NOW,
    lastSeenAt: NOW
  })
  const saved = []
  const logoURI = 'https://tokens.pancakeswap.finance/example.png'
  const token = { ...record.metadata, chainId: 1, address: CONTRACT, logoURI }
  const fetchMock = context.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      tokens: [
        { ...token, chainId: 56, logoURI: 'https://tokens.pancakeswap.finance/other.png' },
        token
      ]
    })
  )
  const resolveIconUrl = context.mock.fn(getPancakeSwapTokenIcon)
  let now = NOW
  let discoveryIcon
  const coordinator = new DetectedEvmAssetCoordinator({
    chains,
    repository: {
      list: async () => [record],
      upsert: async records => {
        saved.push(...records)
        return true
      }
    },
    discovery: {
      available: true,
      discover: async () => [
        {
          assetId: ASSET_ID,
          chainId: 'eip155:1',
          contractAddress: CONTRACT,
          ...(discoveryIcon ? { iconUrl: discoveryIcon } : {})
        }
      ]
    },
    schedule: new EvmTokenDiscoverySchedule('mainnet', memoryChrome().chrome.storage.local),
    resolveRpc: () => {
      throw new Error('Existing Token metadata must not be queried again')
    },
    resolveIconUrl,
    now: () => now
  })

  await coordinator.refresh([{ address: ADDRESS, chainIds: ['eip155:1'] }])
  expect(saved[0].metadata.iconUrl).toBe(logoURI)
  const url = new URL(fetchMock.mock.calls[0].arguments[0])
  expect(url.searchParams.get('tokens')).toBe(`1:${CONTRACT}`)

  discoveryIcon = 'https://history.example/token-icon?source=example'
  now += 5 * 60_000
  await coordinator.refresh([{ address: ADDRESS, chainIds: ['eip155:1'] }], { force: true })
  expect(saved[1].metadata.iconUrl).toBe(discoveryIcon)
  expect(resolveIconUrl.mock.callCount()).toBe(1)
})

test('persists detected inventory and exact hidden AssetIds in network-isolated storage', async () => {
  const previousChrome = globalThis.chrome
  const memory = memoryChrome()
  globalThis.chrome = memory.chrome
  try {
    const chains = createInitialProductChainRegistry('mainnet')
    const record = createDetectedEvmAssetRecord(chains, {
      chainId: 'eip155:1',
      contractAddress: CONTRACT,
      metadata: { name: 'Tether USD', symbol: 'USDT', decimals: 6 },
      detectedAt: NOW,
      lastSeenAt: NOW
    })
    const catalog = new ChromeDetectedEvmAssetCatalogRepository('mainnet', chains)
    await expect(catalog.upsert([record])).resolves.toBe(true)
    await expect(catalog.list()).resolves.toEqual([record])
    await expect(catalog.upsert([{ ...record, lastSeenAt: NOW + 1 }])).resolves.toBe(false)

    const visibility = new ChromeTokenVisibilityRepository('mainnet')
    await visibility.setHidden(ASSET_ID, true)
    await expect(visibility.list()).resolves.toEqual([ASSET_ID])
    await visibility.synchronizeProtocolDefaults([
      { assetId: 'near:mainnet/nep141:usdt.tether-token.near', visibleByDefault: true },
      {
        assetId:
          'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
        visibleByDefault: false
      }
    ])
    await expect(visibility.list()).resolves.toEqual([
      ASSET_ID,
      'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
    ])
    await visibility.revealHeldProtocolAssets([
      'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
    ])
    await visibility.revealUserSelectedAsset(ASSET_ID)
    await expect(visibility.list()).resolves.toEqual([ASSET_ID])
    await visibility.setHidden(
      'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      true
    )
    await visibility.revealHeldProtocolAssets([
      'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
    ])
    await expect(visibility.list()).resolves.toEqual([
      ASSET_ID,
      'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
    ])
    await visibility.setHidden(
      'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      false
    )
    await visibility.setHidden(ASSET_ID, false)
    await expect(visibility.list()).resolves.toEqual([])
    await expect(visibility.readUserOverrides()).resolves.toEqual({
      hiddenAssetIds: [],
      visibleAssetIds: expect.arrayContaining([ASSET_ID])
    })
    const futureChainAssetId = 'tron:mainnet/trc20:TXLAQ63Xg1NAzckPwKHvzw7CSEmLMEqcdj'
    await visibility.setHidden(futureChainAssetId, true)
    await expect(visibility.list()).resolves.toEqual([futureChainAssetId])
    expect(memory.storage.has(getDetectedEvmAssetCatalogStorageKey('mainnet'))).toBe(true)
    expect(memory.storage.has(getDetectedEvmAssetCatalogStorageKey('testnet'))).toBe(false)
    expect(memory.storage.has(getTokenVisibilityStorageKey('mainnet'))).toBe(true)
  } finally {
    globalThis.chrome = previousChrome
  }
})

test('migrates legacy protocol defaults without overriding an explicit hidden preference', async () => {
  const previousChrome = globalThis.chrome
  const memory = memoryChrome()
  const solanaAssetId =
    'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:A7bdiYdS5GjqGFtxf17ppRHtDKPkkRqbKtR27dxvQXaS'
  const nearAssetId = 'near:mainnet/nep141:usdt.tether-token.near'
  memory.storage.set(getTokenVisibilityStorageKey('mainnet'), {
    version: 1,
    preferences: [
      { assetId: solanaAssetId, visible: false },
      { assetId: nearAssetId, visible: false },
      { assetId: ASSET_ID, visible: true }
    ]
  })
  globalThis.chrome = memory.chrome
  try {
    const visibility = new ChromeTokenVisibilityRepository('mainnet')
    await visibility.synchronizeProtocolDefaults([
      { assetId: solanaAssetId, visibleByDefault: false },
      { assetId: nearAssetId, visibleByDefault: true },
      { assetId: ASSET_ID, visibleByDefault: false }
    ])
    await visibility.revealHeldProtocolAssets([solanaAssetId, nearAssetId])

    await expect(visibility.list()).resolves.toEqual([ASSET_ID, nearAssetId].sort())
    await expect(visibility.readUserOverrides()).resolves.toEqual({
      hiddenAssetIds: [nearAssetId],
      visibleAssetIds: []
    })
    expect(memory.storage.get(getTokenVisibilityStorageKey('mainnet'))).toMatchObject({
      version: 2,
      preferences: expect.arrayContaining([
        { assetId: solanaAssetId, visible: true, source: 'balance' },
        { assetId: nearAssetId, visible: false, source: 'user' }
      ])
    })
  } finally {
    globalThis.chrome = previousChrome
  }
})

test('batches PancakeSwap token metadata lookups by 30 and isolates batch failures', async () => {
  const assetIds = Array.from({ length: 65 }, (_, index) => {
    const address = `0x${(index + 1).toString(16).padStart(40, '0')}`
    return `eip155:1/erc20:${address}`
  })
  const previousFetch = globalThis.fetch
  const batchSizes = []
  let callIndex = 0
  globalThis.fetch = async input => {
    const url = new URL(String(input))
    const entries = (url.searchParams.get('tokens') ?? '').split(',').filter(Boolean)
    batchSizes.push(entries.length)
    if (callIndex++ === 0) return new Response('unavailable', { status: 503 })
    return new Response(
      JSON.stringify({
        tokens: entries.map(entry => {
          const [chainId, address] = entry.split(':')
          return {
            chainId: Number(chainId),
            address,
            name: `Token ${address.slice(-4)}`,
            symbol: `T${address.slice(-3).toUpperCase()}`,
            decimals: 18
          }
        })
      }),
      { status: 200, headers: { 'Content-Type': 'application/json' } }
    )
  }
  try {
    const metadata = await readPancakeSwapTokens(assetIds)
    expect(batchSizes).toEqual([30, 30, 5])
    expect(metadata.size).toBe(35)
  } finally {
    globalThis.fetch = previousFetch
  }
})

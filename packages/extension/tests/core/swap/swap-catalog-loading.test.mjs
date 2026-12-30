import { test } from 'node:test'
import { expect } from '@playwright/test'
import { normalizeSavedSwapTokenSelection } from '../../../src/store/saved-swap-selection.ts'
import {
  buildInitialSwapCatalogPlan,
  findSwapTokenInCatalog,
  findSwapTokenForDisplaySeed,
  getSwapCatalogDisplaySeeds,
  loadTokenCatalogByChain,
  mergeTokenCatalogs
} from '../../../src/services/swap/swap-catalog-loading.ts'

const zcashChain = {
  id: 'bip122:00040fe8ec8471911baa1db1266ea15d',
  family: 'zcash',
  network: { kind: 'mainnet' }
}
const ethereumChain = { id: 'eip155:1', family: 'evm', network: { kind: 'mainnet' } }
const bitcoinChain = {
  id: 'bip122:000000000019d6689c085ae165831e93',
  family: 'bitcoin',
  network: { kind: 'mainnet' }
}
const polygonChain = { id: 'eip155:137', family: 'evm', network: { kind: 'mainnet' } }
const arbitrumChain = { id: 'eip155:42161', family: 'evm', network: { kind: 'mainnet' } }
const nearChain = { id: 'near:mainnet', family: 'near', network: { kind: 'mainnet' } }

test('loads only the current pair chains on entry and reuses source tokens for same-chain swaps', () => {
  expect(buildInitialSwapCatalogPlan({})).toEqual({
    sourceChainIds: [],
    destinationChainIds: []
  })
  expect(
    buildInitialSwapCatalogPlan({
      sourceAssetId: 'nep141:btc.omft.near',
      destinationAssetId: 'nep141:eth.omft.near',
      enabledChains: [bitcoinChain]
    })
  ).toEqual({ sourceChainIds: [900002], destinationChainIds: [1] })
  expect(
    buildInitialSwapCatalogPlan({
      sourceAssetId: `${zcashChain.id}/slip44:133`,
      destinationAssetId: 'nep141:eth.omft.near',
      enabledChains: [bitcoinChain, zcashChain, ethereumChain]
    })
  ).toEqual({ sourceChainIds: [900010], destinationChainIds: [1] })
  expect(
    buildInitialSwapCatalogPlan({
      sourceAssetId: 'nep245:v2_1.omni.hot.tg:137_11111111111111111111',
      destinationApiChainId: '137',
      enabledChains: [polygonChain]
    })
  ).toEqual({ sourceChainIds: [137], destinationChainIds: [] })
  expect(
    buildInitialSwapCatalogPlan({
      defaultSourceChainId: bitcoinChain.id,
      enabledChains: [bitcoinChain, ethereumChain]
    })
  ).toEqual({
    sourceChainIds: [900002],
    destinationChainIds: [1]
  })
  expect(
    buildInitialSwapCatalogPlan({
      sourceAssetId: 'eip155:42161/native:ETH',
      enabledChains: [arbitrumChain]
    })
  ).toEqual({
    sourceChainIds: [42161],
    destinationChainIds: []
  })
  expect(
    buildInitialSwapCatalogPlan({ sourceAssetId: 'nep141:wrap.near', enabledChains: [nearChain] })
  ).toEqual({
    sourceChainIds: [900001],
    destinationChainIds: []
  })
  expect(buildInitialSwapCatalogPlan({ enabledChains: [zcashChain, ethereumChain] })).toEqual({
    sourceChainIds: [900010],
    destinationChainIds: [1]
  })
  expect(
    buildInitialSwapCatalogPlan({
      sourceAssetId: 'nep141:zec.omft.near',
      enabledChains: [ethereumChain]
    })
  ).toEqual({ sourceChainIds: [1], destinationChainIds: [] })
})

test('publishes a healthy chain before slow chains finish and stops queued work after cancellation', async () => {
  let release
  const pending = new Promise(resolve => {
    release = resolve
  })
  let cancelled = false
  const calls = []
  const published = []
  const token = { tokenListChainId: 1, rheaChainId: '1', rheaAddress: 'eth', symbol: 'ETH' }
  const loading = loadTokenCatalogByChain(
    'from',
    [1, 10, 56, 137],
    false,
    tokens => {
      published.push(...tokens)
      cancelled = true
    },
    () => cancelled,
    {
      listTokens: async input => {
        const chain = input.tokenListChainIds[0]
        calls.push(chain)
        if (chain === 10) {
          await pending
          throw new Error('Unavailable')
        }
        return { tokens: [token], failedChainIds: [] }
      }
    }
  )
  await expect.poll(() => published).toEqual([token])
  expect(calls).toEqual([1, 10])
  release()
  expect(await loading).toEqual([token])
})

test('publishes cached chains immediately and retries a failed missing chain', async () => {
  let release
  const pending = new Promise(resolve => {
    release = resolve
  })
  const cached = {
    ...ethereumChain,
    assetId: 'cached',
    tokenListChainId: 1,
    rheaChainId: '1',
    rheaAddress: 'eth'
  }
  const fresh = {
    ...polygonChain,
    assetId: 'fresh',
    tokenListChainId: 137,
    rheaChainId: '137',
    rheaAddress: 'pol'
  }
  const calls = []
  const updates = []
  const loading = loadTokenCatalogByChain(
    'from',
    [1, 137, 1],
    false,
    tokens => updates.push(tokens),
    () => false,
    {
      readCachedTokens: input =>
        input.tokenListChainIds[0] === 1 ? { tokens: [cached], failedChainIds: [] } : null,
      listTokens: async input => {
        calls.push(input.tokenListChainIds[0])
        await pending
        if (calls.length === 1) return { tokens: [], failedChainIds: [137] }
        return { tokens: [fresh], failedChainIds: [] }
      }
    }
  )
  expect(updates).toEqual([[cached]])
  expect(calls).toEqual([137])
  release()
  expect(await loading).toEqual([cached, fresh])
  expect(calls).toEqual([137, 137])
  expect(updates).toEqual([[cached], [fresh]])
})

test('keeps partial assets for the form but waits for a complete selector catalog', async () => {
  const eth = {
    assetId: 'nep141:eth.omft.near',
    tokenListChainId: 1,
    rheaChainId: '1',
    rheaAddress: '0x0000000000000000000000000000000000000000',
    symbol: 'ETH'
  }
  const client = {
    listTokens: async () => ({ tokens: [eth], failedChainIds: [1] })
  }
  const published = []
  expect(
    await loadTokenCatalogByChain(
      'from',
      [1],
      false,
      tokens => published.push(...tokens),
      () => false,
      client
    )
  ).toEqual([eth])
  expect(published).toEqual([eth])

  const selectorUpdates = []
  expect(
    await loadTokenCatalogByChain(
      'from',
      [1],
      false,
      tokens => selectorUpdates.push(...tokens),
      () => false,
      client,
      { requireComplete: true }
    )
  ).toEqual([])
  expect(selectorUpdates).toEqual([])
})

test('keeps an exhausted selector failure in the console', async t => {
  const failure = new Error('Provider unavailable')
  const consoleError = t.mock.method(console, 'error', () => {})
  const updates = []
  let attempts = 0
  await expect(
    loadTokenCatalogByChain(
      'cross-chain-to',
      [137],
      false,
      tokens => updates.push(...tokens),
      () => false,
      {
        listTokens: async () => {
          attempts += 1
          throw failure
        }
      },
      { requireComplete: true }
    )
  ).resolves.toEqual([])
  expect(attempts).toBe(2)
  expect(updates).toEqual([])
  expect(consoleError.mock.calls.at(-1)?.arguments[0]).toBe(failure)
})

test('accepts an empty catalog but retries a response containing only another chain', async () => {
  for (const [tokens, expectedAttempts] of [
    [[], 1],
    [[{ tokenListChainId: 1, assetId: 'wrong-chain' }], 2]
  ]) {
    const updates = []
    let attempts = 0
    const result = await loadTokenCatalogByChain(
      'cross-chain-to',
      [137],
      false,
      next => updates.push(...next),
      () => false,
      {
        listTokens: async () => {
          attempts += 1
          return { tokens, failedChainIds: [] }
        }
      }
    )
    expect(result).toEqual([])
    expect(updates).toEqual([])
    expect(attempts).toBe(expectedAttempts)
  }
})

test('excludes deprecated routes from cached and live Swap catalogs', async () => {
  const contract = '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'
  const legacy = {
    assetId: 'nep245:v2_1.omni.hot.tg:56_2w93GqMcEmQFDru84j3HZZWt557r',
    blockchain: 'bsc',
    contractAddress: contract,
    symbol: 'USDC(DEPRECATED)',
    rheaChainId: '56',
    rheaAddress: contract,
    tokenListChainId: 56
  }
  const current = {
    ...legacy,
    assetId: `nep141:bnb-${contract}.omdep.near`,
    symbol: 'USDC'
  }
  const cached = mergeTokenCatalogs([current, legacy])
  expect(cached).toEqual([current])

  const published = []
  const loaded = await loadTokenCatalogByChain(
    'from',
    [56],
    false,
    tokens => published.push(...tokens),
    () => false,
    { listTokens: async () => ({ tokens: [legacy, current], failedChainIds: [] }) }
  )
  expect(published).toEqual([current])
  expect(loaded).toEqual([current])
})

test('distinguishes a selected token from an asset on another chain', () => {
  const usdc = {
    assetId: 'usdc',
    blockchain: 'eth',
    tokenListChainId: 1,
    rheaChainId: '1',
    rheaAddress: 'usdc'
  }
  const polygon = {
    assetId: 'usdc',
    blockchain: 'polygon',
    tokenListChainId: 137,
    rheaChainId: '137',
    rheaAddress: 'usdc'
  }
  expect(findSwapTokenInCatalog([polygon], usdc)).toBeUndefined()
  expect(findSwapTokenInCatalog([polygon], polygon)).toBe(polygon)
  expect(
    findSwapTokenInCatalog([usdc], { ...usdc, rheaAddress: 'different-contract' })
  ).toBeUndefined()
})

test('display seeds cover configured native and USDC assets and resolve only to exact catalog identities', () => {
  const seeds = getSwapCatalogDisplaySeeds([1, 56, 137, 8453, 501, 900002, 900010])
  expect(
    seeds
      .filter(token => token.isNative)
      .map(token => token.tokenListChainId)
      .sort((a, b) => a - b)
  ).toEqual([1, 56, 137, 501, 8453, 900002, 900010])
  const baseUsdc = seeds.find(token => token.tokenListChainId === 8453 && token.symbol === 'USDC')
  expect(baseUsdc).toMatchObject({
    assetId: 'nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near',
    contractAddress: '0x833589fcd6edb6e08f4c7c32d4f71b54bda02913',
    isDisplaySeed: true
  })
  const catalogToken = { ...baseUsdc, isDisplaySeed: undefined, sources: ['nearintents'] }
  expect(findSwapTokenForDisplaySeed([catalogToken], baseUsdc)).toBe(catalogToken)
  expect(mergeTokenCatalogs([baseUsdc], [catalogToken])).toEqual([catalogToken])
  const nativeSeed = seeds.find(token => token.tokenListChainId === 56 && token.isNative)
  const resolvedNative = {
    ...nativeSeed,
    rheaAddress: '0x0000000000000000000000000000000000000000',
    isDisplaySeed: undefined,
    sources: []
  }
  expect(mergeTokenCatalogs([nativeSeed], [resolvedNative])).toEqual([resolvedNative])
  expect(
    findSwapTokenForDisplaySeed(
      [{ ...catalogToken, contractAddress: '0x1111111111111111111111111111111111111111' }],
      baseUsdc
    )
  ).toBeUndefined()

  const nearSeed = getSwapCatalogDisplaySeeds([900001]).find(
    token => token.isNative && token.symbol === 'NEAR'
  )
  const catalogNative = {
    ...nearSeed,
    name: 'NEAR',
    price: 5,
    isDisplaySeed: undefined,
    sources: ['nearintents']
  }
  const wrappedNear = {
    ...catalogNative,
    symbol: 'wNEAR',
    name: 'Wrapped NEAR',
    contractAddress: 'wrap.near',
    rheaAddress: 'wrap.near',
    isNative: false,
    price: 4
  }
  const merged = mergeTokenCatalogs(
    [catalogNative, wrappedNear],
    getSwapCatalogDisplaySeeds([900001])
  )
  const nearRows = merged.filter(token => token.assetId === 'nep141:wrap.near')
  expect(
    nearRows.map(token => [token.symbol, token.isNative, token.price, token.isDisplaySeed])
  ).toEqual([
    ['NEAR', true, 5, undefined],
    ['wNEAR', false, 4, undefined]
  ])
  const presentedNative = { ...catalogNative, rheaAddress: 'wrap.near' }
  const presented = mergeTokenCatalogs(
    [presentedNative, wrappedNear],
    getSwapCatalogDisplaySeeds([900001])
  )
  expect(presented.filter(token => token.assetId === 'nep141:wrap.near')).toHaveLength(2)
  expect(presented.find(token => token.isNative && token.symbol === 'NEAR')).toMatchObject({
    price: 5,
    rheaAddress: 'wrap.near'
  })
  expect(presented.some(token => token.isDisplaySeed && token.assetId === 'nep141:wrap.near')).toBe(
    false
  )
})

test('loads the NEAR catalog when a saved rNEAR contract is restored', () => {
  const saved = normalizeSavedSwapTokenSelection({
    tokenInId: 'lst.rhealab.near',
    tokenInSymbol: 'rNEAR',
    tokenOutId: 'nep141:usdt.tether-token.near',
    tokenOutSymbol: 'USDT'
  })

  expect(saved.tokenInId).toBe('nep141:lst.rhealab.near')
  expect(
    buildInitialSwapCatalogPlan({
      savedSourceAssetId: saved.tokenInId,
      savedDestinationAssetId: saved.tokenOutId,
      enabledChains: [zcashChain, ethereumChain, nearChain]
    })
  ).toEqual({ sourceChainIds: [900001], destinationChainIds: [] })
})

test('does not rewrite a lowercase EVM address or a bridge contract into a NEAR token id', () => {
  const evmAddress = `0x${'ab'.repeat(20)}`
  const bridgeContract = 'sol-0xd31e793eff8104551603bfac6e1222af303d4c5b.omdep.near'

  expect(
    normalizeSavedSwapTokenSelection({ tokenInId: evmAddress, tokenOutId: null }).tokenInId
  ).toBe(evmAddress)
  expect(
    normalizeSavedSwapTokenSelection({ tokenInId: bridgeContract, tokenOutId: null }).tokenInId
  ).toBe(bridgeContract)
  expect(
    buildInitialSwapCatalogPlan({
      savedSourceAssetId: evmAddress,
      enabledChains: [zcashChain, ethereumChain, nearChain]
    }).sourceChainIds
  ).toEqual([900010])
  expect(
    buildInitialSwapCatalogPlan({
      savedSourceAssetId: bridgeContract,
      enabledChains: [zcashChain, ethereumChain, nearChain]
    }).sourceChainIds
  ).toEqual([900010])
})

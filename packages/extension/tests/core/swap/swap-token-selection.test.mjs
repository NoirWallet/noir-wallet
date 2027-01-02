import { test } from 'node:test'
import { expect } from '@playwright/test'
import { resolveSavedWalletSwapToken } from '../../../src/services/swap/swap-token-selector-catalog.ts'
import { filterTokenPickerRows, mergeTokenSearchRows } from '../../../src/core/tokens/search.ts'
import { resolveSwapSearchResults, tokenNameQuery } from '../../../src/core/tokens/swap-search.ts'
import { parseSwapSearchResults } from '../../../src/services/tokens/swap-search.ts'
import { normalizeSavedSwapTokenSelection } from '../../../src/store/saved-swap-selection.ts'
import {
  createSwapTokenPreferenceScope,
  filterManuallyHiddenSwapTokens,
  findSavedSwapToken,
  getSwapDestinationTokens,
  isSameSwapHolding,
  presentSharedSwapPair,
  resolveSharedSwapPair,
  resolveSwapTokenSelection,
  selectSwapCatalogCandidates
} from '../../../src/services/swap/swap-token-selection.ts'

function token(assetId, blockchain, symbol, contractAddress) {
  return {
    assetId,
    blockchain,
    ...(contractAddress ? { contractAddress } : {}),
    decimals: symbol === 'BTC' || symbol === 'ZEC' ? 8 : 18,
    price: 1,
    priceUpdatedAt: '2026-08-22T00:00:00.000Z',
    symbol
  }
}

test('clears a private NEAR and wNEAR pair down to one confidential side', () => {
  const pair = {
    tokenInId: 'nep141:wrap.near',
    tokenOutId: 'nep141:wrap.near',
    tokenInSymbol: 'NEAR',
    tokenOutSymbol: 'wNEAR',
    tokenInNative: true,
    tokenOutNative: false
  }
  expect(presentSharedSwapPair(pair, true)).toMatchObject({
    tokenInId: 'nep141:wrap.near',
    tokenInSymbol: 'NEAR',
    tokenOutId: null
  })
  expect(presentSharedSwapPair(pair, true).tokenOutSymbol).toBeUndefined()
  expect(presentSharedSwapPair(pair, false).tokenOutId).toBe('nep141:wrap.near')
  expect(
    presentSharedSwapPair(
      {
        tokenInId: 'nep141:usdt.tether-token.near',
        tokenOutId: 'nep141:wrap.near',
        tokenInSymbol: 'USDC',
        tokenOutSymbol: 'NEAR',
        tokenOutNative: true
      },
      true
    ).tokenOutId
  ).toBe('nep141:wrap.near')
})

const NEAR = token('nep141:wrap.near', 'near', 'NEAR')
const NEAR_USDT = token('nep141:usdt.tether-token.near', 'near', 'USDT', 'usdt.tether-token.near')
const ZEC = token('nep141:zec.omft.near', 'zec', 'ZEC')
const ETH = token('nep141:eth.omft.near', 'eth', 'ETH')
const ETH_USDC = token(
  'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near',
  'eth',
  'USDC',
  '0xA0b86991c6218B36c1d19D4a2e9Eb0cE3606eB48'
)
const BTC = token('nep141:btc.omft.near', 'btc', 'BTC')
const WNEAR = token('nep141:wrap.near', 'near', 'wNEAR')
const TOKENS = [ZEC, ETH, ETH_USDC, BTC, WNEAR]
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

test('shows a chain catalog without search and keeps All on the curated list', () => {
  const tokens = [NEAR, NEAR_USDT, ETH]
  const defaultTokens = [NEAR, ETH]
  expect(
    selectSwapCatalogCandidates({
      tokens,
      defaultTokens,
      blockchain: 'all',
      searching: false
    })
  ).toEqual(defaultTokens)
  expect(
    selectSwapCatalogCandidates({
      tokens,
      defaultTokens,
      blockchain: 'near',
      searching: false
    })
  ).toEqual(tokens)
  expect(
    selectSwapCatalogCandidates({
      tokens,
      defaultTokens,
      blockchain: 'all',
      searching: true
    })
  ).toEqual(tokens)
})

test('manual hiding excludes only the exact Swap chain and contract', () => {
  function rheaToken(assetId, chainId, address, symbol, isNative = false) {
    return {
      ...token(assetId, chainId === 1 ? 'eth' : 'base', symbol),
      contractAddress: isNative ? null : address,
      rheaChainId: String(chainId),
      tokenListChainId: chainId,
      rheaAddress: address,
      isNative,
      sources: ['near-intents']
    }
  }

  const curated = rheaToken('eth-usdc', 1, '0x1111111111111111111111111111111111111111', 'USDC')
  const impostor = rheaToken('eth-fake', 1, '0x2222222222222222222222222222222222222222', 'USDC')
  const otherChain = rheaToken('base-usdc', 8453, curated.contractAddress, 'USDC')
  const native = rheaToken('eth-native', 1, 'native', 'ETH', true)
  const tokens = [impostor, native, otherChain, curated]
  const hidden = new Set([`eip155:1/erc20:${curated.contractAddress}`])
  expect(filterManuallyHiddenSwapTokens(tokens, new Set())).toBe(tokens)
  expect(filterManuallyHiddenSwapTokens(tokens, hidden)).toEqual([impostor, native, otherChain])
})

test('remote Swap results cannot change the local quote identity or bypass network and visibility filters', () => {
  const contractAddress = ETH_USDC.contractAddress.toLowerCase()
  const hit = {
    chainId: 'eip155:1',
    assetId: `eip155:1/erc20:${contractAddress}`,
    contractAddress,
    symbol: 'USDC',
    name: 'USD Coin',
    decimals: 6
  }
  const base = { ...hit, chainId: 'eip155:8453', assetId: `eip155:8453/erc20:${contractAddress}` }
  const results = parseSwapSearchResults(
    {
      version: 1,
      tokens: [base, { ...hit, assetId: base.assetId }, { ...hit, decimals: -1 }, hit, hit]
    },
    ['eip155:1']
  )
  expect(results.map(token => token.assetId)).toEqual([hit.assetId])
  const local = {
    ...ETH_USDC,
    rheaChainId: '1',
    rheaAddress: ETH_USDC.contractAddress,
    decimals: 6
  }
  const resolved = resolveSwapSearchResults(results, [local], new Set())
  expect(resolved.tokens[0]).toBe(local)
  expect(resolved.remote.size).toBe(0)
  expect(resolveSwapSearchResults(results, [local], new Set(), local.assetId).tokens).toEqual([])
  expect(resolveSwapSearchResults(results, [], new Set([hit.assetId])).tokens).toEqual([])
  expect(resolveSwapSearchResults(results, [{ ...local, decimals: 18 }], new Set()).tokens).toEqual(
    []
  )
})

test('only name searches can leave the local Swap picker', () => {
  expect(tokenNameQuery(' Shiba Inu ')).toBe('Shiba Inu')
  expect(tokenNameQuery(ETH_USDC.contractAddress)).toBeNull()
  expect(tokenNameQuery('0xa0b86991')).toBeNull()
  expect(tokenNameQuery('So11111111111111111111111111111111111111112')).toBeNull()
  expect(tokenNameQuery('word '.repeat(12))).toBeNull()
})

test.describe('account-scoped Swap token selection', () => {
  test('does not select a cross-chain destination from the source catalog while its destination catalog is pending', () => {
    const input = {
      tokens: [ZEC, ETH],
      sourceTokens: [ZEC, ETH],
      crossChainDestinationTokens: [],
      walletSourceTokens: [ZEC, ETH],
      preferredSourceAssetId: ZEC.assetId,
      enabledChains: [zcashChain, ethereumChain]
    }
    expect(resolveSwapTokenSelection(input)).toEqual({ tokenIn: ZEC, tokenOut: null })
    expect(
      resolveSwapTokenSelection({
        ...input,
        savedSelection: { tokenInId: ZEC.assetId, tokenOutId: ETH.assetId }
      })
    ).toEqual({ tokenIn: ZEC, tokenOut: null })
    expect(resolveSwapTokenSelection({ ...input, crossChainDestinationTokens: [ETH] })).toEqual({
      tokenIn: ZEC,
      tokenOut: ETH
    })
  })

  test('keeps the selected source when Private destination eligibility filters the same-chain catalog', () => {
    expect(
      resolveSwapTokenSelection({
        tokens: [ETH, ETH_USDC, ZEC],
        sourceTokens: [ETH, ETH_USDC],
        sameChainDestinationTokens: [ETH_USDC],
        crossChainDestinationTokens: [],
        walletSourceTokens: [ETH_USDC, ETH],
        selectedSourceAssetId: ETH.assetId,
        savedSelection: { tokenInId: ETH.assetId, tokenOutId: ZEC.assetId },
        enabledChains: [ethereumChain, zcashChain]
      })
    ).toEqual({ tokenIn: ETH, tokenOut: ETH_USDC })
  })

  test('keeps an asset-detail deep link within the current execution source catalog', () => {
    const input = {
      tokens: [ZEC, ETH, ETH_USDC],
      sourceTokens: [ETH, ETH_USDC],
      sameChainDestinationTokens: [ETH, ETH_USDC],
      crossChainDestinationTokens: [],
      walletSourceTokens: [ETH, ETH_USDC],
      requestedSourceAssetId: ZEC.assetId,
      savedSelection: { tokenInId: ZEC.assetId, tokenOutId: ETH.assetId },
      enabledChains: [ethereumChain, zcashChain]
    }
    expect(resolveSwapTokenSelection(input)).toEqual({ tokenIn: ETH, tokenOut: ETH_USDC })
    expect(resolveSwapTokenSelection({ ...input, walletSourceTokens: [] })).toBeNull()
  })
  test('keeps exact local matches ahead of remote namesakes and requires the full contract', () => {
    const fuzzy = token('fuzzy', 'eth', 'aUSDC')
    const local = { ...ETH_USDC, name: 'USD Coin' }
    const remote = token('remote', 'base', 'USDC')
    const rows = [fuzzy, local]
    const search = query =>
      filterTokenPickerRows(rows, 'all', query, {
        chainId: row => row.blockchain,
        searchFields: row => row
      })
    expect(search('')).toEqual(rows)
    expect(search('sDc')).toEqual(rows)
    expect(search('0xa0b86991')).toEqual([])
    expect(search('USD Coin')).toEqual([local])
    expect(search('ethereum')).toEqual([])
    expect(search(local.contractAddress.toLowerCase())).toEqual([local])
    const matches = search('  usdc  ')
    expect(matches).toEqual([local, fuzzy])
    expect(mergeTokenSearchRows(matches, [remote, local], 'usdc')).toEqual([local, remote, fuzzy])
  })

  test('shares one persistent scope per wallet account and network', () => {
    expect(createSwapTokenPreferenceScope('wallet-a', 'account-1')).toBe('wallet-a:account-1')
    expect(createSwapTokenPreferenceScope('wallet-a', 'account-2')).toBe('wallet-a:account-2')
    expect(createSwapTokenPreferenceScope(null, 'account-1')).toBeNull()
    expect(createSwapTokenPreferenceScope('wallet-a', 'account-1', 'mainnet')).not.toBe(
      createSwapTokenPreferenceScope('wallet-a', 'account-1', 'testnet')
    )
  })

  test('keeps the chosen symbols even when the mode cannot resolve the chosen asset identity', () => {
    const chains = [zcashChain, ethereumChain]
    expect(resolveSharedSwapPair(undefined, chains)).toMatchObject({
      tokenInSymbol: 'ZEC',
      tokenOutSymbol: 'ETH'
    })
    const choice = resolveSharedSwapPair(
      {
        tokenInId: ETH_USDC.assetId,
        tokenInSymbol: 'USDC',
        tokenOutId: BTC.assetId,
        tokenOutSymbol: 'BTC'
      },
      chains
    )
    const sameSymbolOnAnotherChain = token(
      'nep141:arb-0xaf88d065e77c8cc2239327c5edb3a432268e5831.omft.near',
      'arb',
      'USDC'
    )
    const walletRepresentation = token(
      'eip155:1/erc20:0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
      'eth',
      'USDC'
    )
    expect(choice).toMatchObject({ tokenInSymbol: 'USDC', tokenOutSymbol: 'BTC' })
    expect(findSavedSwapToken([sameSymbolOnAnotherChain], choice.tokenInId)).toBeUndefined()
    expect(
      findSavedSwapToken([sameSymbolOnAnotherChain, walletRepresentation], choice.tokenInId)
    ).toBe(walletRepresentation)
  })

  test('restores a missing BNB Chain source by wallet identity rather than another USDC route', () => {
    const chainId = 'eip155:56'
    const reference = '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'
    const assetId = `${chainId}/erc20:${reference}`
    const rows = [{ assetId, chainId, reference, metadata: { symbol: 'USDC', decimals: 18 } }]
    const restore = hiddenAssetIds =>
      resolveSwapTokenSelection({
        tokens: TOKENS,
        walletSourceTokens: [ZEC, ETH_USDC],
        enabledChains: [zcashChain, ethereumChain, { ...ethereumChain, id: chainId }],
        savedSelection: { tokenInId: assetId, tokenOutId: ZEC.assetId },
        preserveSavedSelection: true,
        savedWalletSource: resolveSavedWalletSwapToken(assetId, null, { rows, hiddenAssetIds })
      })
    expect(restore(new Set())).toMatchObject({
      tokenIn: { assetId, rheaChainId: '56', decimals: 18 },
      tokenOut: ZEC
    })
    expect(restore(new Set([assetId]))).toEqual({ tokenIn: null, tokenOut: null })
  })

  test('ignores source history that is not available to the current account', () => {
    expect(
      resolveSwapTokenSelection({
        tokens: TOKENS,
        walletSourceTokens: [ETH, ETH_USDC],
        savedSelection: { tokenInId: ZEC.assetId, tokenOutId: BTC.assetId },
        preferredSourceAssetId: ETH.assetId,
        enabledChains: [ethereumChain]
      })
    ).toMatchObject({ tokenIn: ETH, tokenOut: ETH_USDC })
  })

  test('defaults an EVM-only private-key Wallet to its active native asset and same-chain token', () => {
    expect(
      resolveSwapTokenSelection({
        tokens: TOKENS,
        walletSourceTokens: [ETH_USDC, ETH],
        preferredSourceAssetId: ETH.assetId,
        enabledChains: [ethereumChain]
      })
    ).toMatchObject({ tokenIn: ETH, tokenOut: ETH_USDC })
  })

  test('uses an asset-detail deep link before the saved account selection', () => {
    expect(
      resolveSwapTokenSelection({
        tokens: TOKENS,
        walletSourceTokens: [ZEC, ETH, ETH_USDC],
        savedSelection: { tokenInId: ZEC.assetId, tokenOutId: BTC.assetId },
        requestedSourceAssetId: ETH_USDC.assetId,
        preferredSourceAssetId: ETH.assetId,
        enabledChains: [zcashChain, ethereumChain]
      })
    ).toMatchObject({ tokenIn: ETH_USDC })
  })

  test('selects an asset-detail destination without using that token as the source', () => {
    expect(
      resolveSwapTokenSelection({
        tokens: TOKENS,
        sourceTokens: [ETH, ETH_USDC],
        sameChainDestinationTokens: [ETH, ETH_USDC],
        crossChainDestinationTokens: [ZEC],
        walletSourceTokens: [ETH_USDC, ETH],
        selectedSourceAssetId: ETH_USDC.assetId,
        savedSelection: { tokenInId: ETH_USDC.assetId, tokenOutId: ZEC.assetId },
        requestedDestinationAssetId: ETH_USDC.assetId,
        enabledChains: [ethereumChain, zcashChain]
      })
    ).toEqual({ tokenIn: ETH, tokenOut: ETH_USDC })
  })

  test('leaves the source empty when only the requested destination is owned', () => {
    expect(
      resolveSwapTokenSelection({
        tokens: TOKENS,
        sourceTokens: [ZEC, ETH],
        sameChainDestinationTokens: [ZEC, ETH],
        crossChainDestinationTokens: [ZEC, ETH],
        walletSourceTokens: [ZEC],
        requestedDestinationAssetId: ZEC.assetId,
        enabledChains: [zcashChain, ethereumChain]
      })
    ).toEqual({ tokenIn: null, tokenOut: ZEC })
  })

  test('keeps an asset-detail deep link authoritative while wallet balances are loading', () => {
    expect(
      resolveSwapTokenSelection({
        tokens: TOKENS,
        walletSourceTokens: [ZEC],
        savedSelection: { tokenInId: ZEC.assetId, tokenOutId: BTC.assetId },
        requestedSourceAssetId: ETH_USDC.assetId,
        enabledChains: [zcashChain, ethereumChain]
      })
    ).toMatchObject({ tokenIn: ETH_USDC })
  })

  test('keeps a reversed or manually selected source after an asset-detail initial selection', () => {
    expect(
      resolveSwapTokenSelection({
        tokens: TOKENS,
        walletSourceTokens: [ZEC, ETH, ETH_USDC],
        requestedSourceAssetId: ZEC.assetId,
        selectedSourceAssetId: ETH.assetId,
        savedSelection: { tokenInId: ETH.assetId, tokenOutId: ZEC.assetId },
        enabledChains: [zcashChain, ethereumChain]
      })
    ).toEqual({ tokenIn: ETH, tokenOut: ZEC })
  })

  test('keeps a Bitcoin-only private-key Wallet usable with a saved external destination', () => {
    expect(
      resolveSwapTokenSelection({
        tokens: TOKENS,
        walletSourceTokens: [BTC],
        preferredSourceAssetId: BTC.assetId,
        savedSelection: { tokenInId: BTC.assetId, tokenOutId: WNEAR.assetId },
        enabledChains: [bitcoinChain]
      })
    ).toMatchObject({ tokenIn: BTC, tokenOut: WNEAR })
  })

  test('does not accept a source deep link from a network disabled for this account', () => {
    expect(
      resolveSwapTokenSelection({
        tokens: TOKENS,
        walletSourceTokens: [ETH, ETH_USDC],
        requestedSourceAssetId: ZEC.assetId,
        enabledChains: [ethereumChain]
      })
    ).toMatchObject({ tokenIn: ETH, tokenOut: ETH_USDC })
  })

  test('matches the saved wNEAR holding when native NEAR shares the asset id', () => {
    const native = { ...NEAR, isNative: true, contractAddress: null }
    const wrapped = { ...WNEAR, isNative: false, contractAddress: 'wrap.near' }
    expect(findSavedSwapToken([native, wrapped], native.assetId, false)).toEqual(wrapped)
    expect(findSavedSwapToken([native, wrapped], native.assetId, true)).toEqual(native)
    expect(findSavedSwapToken([native, wrapped], native.assetId)).toEqual(native)
    expect(isSameSwapHolding(native, wrapped)).toBe(false)
    expect(
      resolveSwapTokenSelection({
        tokens: [native, wrapped],
        sourceTokens: [native, wrapped],
        sameChainDestinationTokens: [native, wrapped],
        walletSourceTokens: [native],
        savedSelection: {
          tokenInId: native.assetId,
          tokenInNative: true,
          tokenOutId: wrapped.assetId,
          tokenOutNative: false
        },
        preserveSavedSelection: true,
        allowUnownedDefaultSource: true,
        enabledChains: [{ id: 'near:mainnet', family: 'near', network: { kind: 'mainnet' } }]
      })
    ).toMatchObject({ tokenIn: native, tokenOut: wrapped })
  })
})

test('keeps destination native NEAR beside source wNEAR that shares the wrap asset id', () => {
  const wrappedNear = {
    assetId: 'nep141:wrap.near',
    blockchain: 'near',
    contractAddress: 'wrap.near',
    decimals: 24,
    isNative: false,
    symbol: 'wNEAR'
  }
  const nativeNear = {
    ...wrappedNear,
    contractAddress: null,
    isNative: true,
    symbol: 'NEAR'
  }
  const ethUsdc = {
    assetId: 'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near',
    blockchain: 'eth',
    contractAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    decimals: 6,
    isNative: false,
    symbol: 'USDC'
  }

  expect(
    getSwapDestinationTokens(wrappedNear, [wrappedNear], [nativeNear]).map(row => row.symbol)
  ).toEqual(['wNEAR', 'NEAR'])
  expect(
    getSwapDestinationTokens(ethUsdc, [ethUsdc], [nativeNear, wrappedNear]).map(row => row.symbol)
  ).toEqual(['USDC', 'NEAR', 'wNEAR'])
})

test('restores the saved official rNEAR contract instead of the other rNEAR token', () => {
  const official = {
    assetId: 'nep141:lst.rhealab.near',
    blockchain: 'near',
    contractAddress: 'lst.rhealab.near',
    decimals: 24,
    isNative: false,
    symbol: 'rNEAR'
  }
  const other = {
    ...official,
    assetId: 'nep141:lst100.ref-dev-team.near',
    contractAddress: 'lst100.ref-dev-team.near'
  }
  const usdt = {
    assetId: 'nep141:usdt.tether-token.near',
    blockchain: 'near',
    contractAddress: 'usdt.tether-token.near',
    decimals: 6,
    isNative: false,
    symbol: 'USDT'
  }
  const saved = normalizeSavedSwapTokenSelection({
    tokenInId: 'lst.rhealab.near',
    tokenInSymbol: 'rNEAR',
    tokenOutId: usdt.assetId,
    tokenOutSymbol: 'USDT'
  })

  expect(saved.tokenInId).toBe('nep141:lst.rhealab.near')
  expect(
    resolveSwapTokenSelection({
      tokens: [other, official, usdt],
      sourceTokens: [other, official, usdt],
      sameChainDestinationTokens: [other, official, usdt],
      crossChainDestinationTokens: [],
      walletSourceTokens: [official],
      savedSelection: saved,
      preserveSavedSelection: true,
      allowUnownedDefaultSource: true,
      enabledChains: [{ id: 'near:mainnet', family: 'near', network: { kind: 'mainnet' } }]
    })
  ).toMatchObject({ tokenIn: official, tokenOut: usdt })
})

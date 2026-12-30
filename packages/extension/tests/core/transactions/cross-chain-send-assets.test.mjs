import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  getCrossChainSendAssetGroup,
  getCrossChainSendDestinationAssetId
} from '../../../src/core/chains/cross-chain-asset-group.ts'
import { resolvePublicSendDraft } from '../../../src/services/send/public-send-networks.ts'
import {
  getCrossChainSendDestinationCandidates,
  getCrossChainSendRouteCost,
  getCrossChainSendTokenGroup,
  getCrossChainSendWalletAssetId,
  isCrossChainSendDestination,
  isCrossChainSendRecipientValid,
  listPublicSendRouteChains,
  resolveCrossChainSendDestinationByWalletAssetId,
  resolveCrossChainSendDestinationSupport,
  resolveCrossChainSendRouteAssetDisplay,
  resolveCrossChainSendDraft
} from '../../../src/services/send/cross-chain-send-assets.ts'
import { ALL_CHAIN_FEATURE_FLAGS } from '../../../src/config/multichain-feature-flags.ts'
import { createInitialProductChainRegistry } from '../../../src/core/chains/registry/index.ts'
import { getSwapDestinationTokens } from '../../../src/services/swap/swap-token-selection.ts'
import { MARKET_ASSETS } from '../../../src/config/asset-market-assets.ts'

const eth = {
  assetId: 'nep141:eth.omft.near',
  blockchain: 'eth',
  contractAddress: null,
  decimals: 18,
  icon: null,
  price: 0,
  priceUpdatedAt: '',
  symbol: 'ETH',
  rheaChainId: '1',
  tokenListChainId: 1,
  rheaAddress: '0x0000000000000000000000000000000000000000',
  isNative: true
}
const enabledChains = { evm: true, solana: true }

test('cross-chain Send keeps the selected network draft bound to its source account', () => {
  const draft = {
    walletId: 'wallet-1',
    accountId: 'account-1',
    sourceAssetId: 'eip155:42161/slip44:60',
    destinationAssetId: 'eip155:1/slip44:60',
    destinationChainId: 'eip155:1',
    recipient: '0x1111111111111111111111111111111111111111',
    amount: '0.000001'
  }
  const active = {
    network: 'mainnet',
    walletId: draft.walletId,
    accountId: draft.accountId,
    draft
  }
  for (const destinationAssetId of [draft.destinationAssetId, null, 'eip155:1/slip44:0']) {
    expect(
      resolveCrossChainSendDraft({ ...active, draft: { ...draft, destinationAssetId } })
    ).toMatchObject({
      recipient: draft.recipient,
      amount: draft.amount,
      sourceSymbol: 'ETH',
      destinationName: 'Ethereum'
    })
  }
  for (const scope of [
    { walletId: 'wallet-2' },
    { accountId: 'account-2' },
    { walletId: null, accountId: null },
    { network: 'testnet' }
  ]) {
    expect(resolveCrossChainSendDraft({ ...active, ...scope })).toBeNull()
  }
  expect(
    resolveCrossChainSendDraft({
      ...active,
      draft: { ...draft, destinationAssetId: null, destinationChainId: 'eip155:999999' }
    })
  ).toBeNull()
  expect(
    resolveCrossChainSendDraft({
      ...active,
      draft: { ...draft, destinationChainId: 'eip155:8453' }
    })
  ).toBeNull()
  expect(
    resolveCrossChainSendRouteAssetDisplay({ network: active.network, ...draft })
  ).toMatchObject({
    sourceSymbol: 'ETH',
    destinationName: 'Ethereum'
  })
})

test('cross-chain Send uses verified asset identities and excludes the source network', () => {
  const baseEth = {
    ...eth,
    assetId: 'nep141:base.omft.near',
    rheaChainId: '8453',
    tokenListChainId: 8453,
    blockchain: 'base'
  }
  expect(isCrossChainSendDestination(eth, baseEth, enabledChains)).toBe(true)
  expect(isCrossChainSendDestination(eth, eth, enabledChains)).toBe(false)
  expect(isCrossChainSendDestination(eth, { ...baseEth, isNative: false }, enabledChains)).toBe(
    false
  )
  expect(
    resolveCrossChainSendDestinationByWalletAssetId(
      eth,
      'eip155:8453/slip44:60',
      [eth, baseEth],
      enabledChains
    )
  ).toBe(baseEth)
  expect(
    resolveCrossChainSendDestinationByWalletAssetId(
      eth,
      'eip155:1/slip44:60',
      [eth, baseEth],
      enabledChains
    )
  ).toBeNull()
  expect(
    getCrossChainSendAssetGroup({
      chainId: 'eip155:8453',
      namespace: 'slip44',
      reference: '60'
    })
  ).toBe(MARKET_ASSETS.eth)
  expect(
    getCrossChainSendAssetGroup({
      chainId: 'eip155:8453',
      namespace: 'erc20',
      reference: '0x0000000000000000000000000000000000000001'
    })
  ).toBe(null)
  expect(getCrossChainSendDestinationAssetId('eip155:8453', MARKET_ASSETS.eth)).toBe(
    'eip155:8453/slip44:60'
  )

  const arbitrumEth = {
    ...eth,
    assetId: 'nep141:arb.omft.near',
    blockchain: 'arb',
    rheaChainId: '42161',
    tokenListChainId: 42161
  }
  const aliasEth = { ...eth, rheaAddress: 'eth', sources: [] }
  const quoteEth = { ...eth, sources: ['nearintents'] }
  const canonicalDestinations = getSwapDestinationTokens(
    arbitrumEth,
    [arbitrumEth],
    [aliasEth, quoteEth]
  )
  const routeDestination = resolveCrossChainSendDestinationByWalletAssetId(
    arbitrumEth,
    'eip155:1/slip44:60',
    canonicalDestinations,
    enabledChains
  )
  expect(routeDestination).toBe(quoteEth)
  expect(canonicalDestinations).toContain(routeDestination)
  expect(getCrossChainSendWalletAssetId(routeDestination)).toBe('eip155:1/slip44:60')
  expect(getCrossChainSendWalletAssetId(baseEth)).toBe('eip155:8453/slip44:60')
  expect(getCrossChainSendWalletAssetId({ ...baseEth, isNative: false })).toBeNull()
  expect(
    getCrossChainSendRouteCost({
      source: arbitrumEth,
      destination: eth,
      amountInRaw: '100000000000000',
      estimatedOutRaw: '77630000000000'
    })
  ).toBe('0.00002237')
  expect(
    getCrossChainSendRouteCost({
      source: arbitrumEth,
      destination: eth,
      amountInRaw: '100000000000000',
      estimatedOutRaw: '100073653903600'
    })
  ).toBe('0')
})

test('Send network availability uses canonical identities and keeps missing or failed catalogs unknown', () => {
  const sourceAssetId = 'eip155:1/slip44:60'
  expect(
    resolveCrossChainSendDestinationSupport({
      sourceAssetId,
      destinationChainId: 'eip155:8453'
    })
  ).toEqual({ status: 'available', destinationAssetId: 'eip155:8453/slip44:60' })
  expect(
    resolveCrossChainSendDestinationSupport({
      sourceAssetId,
      destinationChainId: 'eip155:56'
    })
  ).toMatchObject({ status: 'unavailable', destinationAssetId: null })
  const custom = {
    ...eth,
    assetId: 'nep141:custom.token',
    isNative: false,
    contractAddress: `0x${'ab'.repeat(20)}`,
    rheaAddress: `0x${'ab'.repeat(20)}`
  }
  const target = {
    ...custom,
    rheaChainId: '8453',
    tokenListChainId: 8453,
    blockchain: 'base',
    contractAddress: `0x${'cd'.repeat(20)}`,
    rheaAddress: `0x${'cd'.repeat(20)}`
  }
  const request = {
    sourceAssetId: `eip155:1/erc20:${custom.contractAddress}`,
    destinationChainId: 'eip155:8453',
    sourceCatalog: { tokens: [custom], failedChainIds: [] }
  }
  for (const destinationCatalog of [
    null,
    { tokens: [], failedChainIds: [] },
    { tokens: [target], failedChainIds: [8453] }
  ]) {
    expect(resolveCrossChainSendDestinationSupport({ ...request, destinationCatalog }).status).toBe(
      'unknown'
    )
  }
  expect(
    resolveCrossChainSendDestinationSupport({
      ...request,
      destinationCatalog: { tokens: [target], failedChainIds: [] }
    })
  ).toEqual({
    status: 'available',
    destinationAssetId: `eip155:8453/erc20:${target.contractAddress}`
  })
  expect(
    resolveCrossChainSendDestinationSupport({
      ...request,
      destinationCatalog: {
        tokens: [{ ...target, assetId: 'nep141:other.token' }],
        failedChainIds: []
      }
    }).status
  ).toBe('unavailable')
  expect(
    resolveCrossChainSendDestinationSupport({
      ...request,
      sourceCatalog: { tokens: [custom], failedChainIds: [1] },
      destinationCatalog: { tokens: [target], failedChainIds: [] }
    }).status
  ).toBe('unknown')
  expect(
    resolveCrossChainSendDestinationSupport({
      ...request,
      sourceAssetId,
      destinationChainId: 'eip155:1'
    })
  ).toEqual({ status: 'available', destinationAssetId: sourceAssetId })
})

test('cross-chain Send accepts canonical USDC and rejects same-symbol tokens', () => {
  const usdc = {
    ...eth,
    assetId: 'nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near',
    rheaChainId: '8453',
    tokenListChainId: 8453,
    blockchain: 'base',
    symbol: 'USDC',
    isNative: false,
    contractAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    rheaAddress: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913'
  }
  const solanaUsdc = {
    ...usdc,
    assetId: 'nep141:sol-5ce3bf3a31af18be40ba30f721101b4341690186.omft.near',
    rheaChainId: 'solana',
    tokenListChainId: 501,
    blockchain: 'sol',
    contractAddress: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    rheaAddress: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
  }
  const ethereumUsdc = {
    ...usdc,
    assetId: 'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near',
    rheaChainId: '1',
    tokenListChainId: 1,
    blockchain: 'eth',
    contractAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    rheaAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48'
  }
  expect(
    getCrossChainSendRouteCost({
      source: { ...ethereumUsdc, decimals: 6 },
      destination: { ...usdc, decimals: 18 },
      amountInRaw: '2000000',
      estimatedOutRaw: '1979000000000000000'
    })
  ).toBe('0.021')
  expect(
    getCrossChainSendRouteCost({
      source: { ...ethereumUsdc, decimals: 6 },
      destination: { ...usdc, decimals: 18 },
      amountInRaw: '2000000',
      estimatedOutRaw: '2001000000000000000'
    })
  ).toBe('0')
  expect(
    getCrossChainSendRouteCost({
      source: ethereumUsdc,
      destination: eth,
      amountInRaw: '2000000',
      estimatedOutRaw: '1979000'
    })
  ).toBeNull()
  expect(
    getCrossChainSendRouteCost({
      source: ethereumUsdc,
      destination: usdc,
      amountInRaw: 'invalid',
      estimatedOutRaw: '1979000'
    })
  ).toBeNull()
  const polygonUsdc = {
    ...usdc,
    assetId: 'nep245:v2_1.omni.hot.tg:137_qiStmoQJDQPTebaPjgx5VBxZv6L',
    rheaChainId: '137',
    tokenListChainId: 137,
    blockchain: 'polygon',
    contractAddress: '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359',
    rheaAddress: '0x3c499c542cef5e3811e1192ce70d8cc03d5c3359'
  }
  expect(
    resolveCrossChainSendDestinationByWalletAssetId(
      ethereumUsdc,
      getCrossChainSendDestinationAssetId('eip155:137', MARKET_ASSETS.usdc),
      [polygonUsdc],
      enabledChains
    )
  ).toBe(polygonUsdc)
  expect(isCrossChainSendDestination(usdc, solanaUsdc, enabledChains)).toBe(true)
  expect(
    resolveCrossChainSendDestinationByWalletAssetId(
      usdc,
      'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      [solanaUsdc],
      enabledChains
    )
  ).toBe(solanaUsdc)
  expect(
    resolveCrossChainSendDestinationByWalletAssetId(
      usdc,
      'eip155:8453/erc20:0x0000000000000000000000000000000000000001',
      [usdc],
      enabledChains
    )
  ).toBeNull()
  expect(isCrossChainSendDestination(usdc, solanaUsdc, { evm: true, solana: false })).toBe(false)
  expect(
    isCrossChainSendDestination(usdc, { ...solanaUsdc, rheaAddress: 'fake' }, enabledChains)
  ).toBe(false)
  expect(
    getCrossChainSendAssetGroup({
      chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      namespace: 'token',
      reference: solanaUsdc.rheaAddress
    })
  ).toBe(MARKET_ASSETS.usdc)
  expect(isCrossChainSendRecipientValid(solanaUsdc, solanaUsdc.rheaAddress)).toBe(true)
  expect(isCrossChainSendRecipientValid(solanaUsdc, 'invalid')).toBe(false)
  expect(isCrossChainSendRecipientValid(usdc, `0x${'12'.repeat(20)}`)).toBe(true)
  expect(isCrossChainSendRecipientValid(usdc, '0x1234')).toBe(false)
  expect(
    isCrossChainSendRecipientValid({ ...usdc, rheaChainId: 'tron' }, `0x${'12'.repeat(20)}`)
  ).toBe(false)
  expect(
    getCrossChainSendDestinationAssetId(
      'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
      MARKET_ASSETS.usdc
    )
  ).toBe(
    'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
  )
  expect(getCrossChainSendWalletAssetId(solanaUsdc)).toBe(
    'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'
  )
  const nearUsdcContract = '17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1'
  const nearUsdcAssetId = `near:mainnet/nep141:${nearUsdcContract}`
  const nearUsdc = {
    ...usdc,
    assetId: `nep141:${nearUsdcContract}`,
    rheaChainId: 'near',
    tokenListChainId: 900001,
    blockchain: 'near',
    contractAddress: nearUsdcContract,
    rheaAddress: nearUsdcContract
  }
  const nearChains = { ...enabledChains, near: true }
  expect(
    getCrossChainSendAssetGroup({
      chainId: 'near:mainnet',
      namespace: 'nep141',
      reference: nearUsdcContract
    })
  ).toBe(MARKET_ASSETS.usdc)
  expect(getCrossChainSendTokenGroup(nearUsdc)).toBe(MARKET_ASSETS.usdc)
  expect(getCrossChainSendWalletAssetId(nearUsdc)).toBe(nearUsdcAssetId)
  expect(getCrossChainSendDestinationAssetId('near:mainnet', MARKET_ASSETS.usdc)).toBe(
    nearUsdcAssetId
  )
  expect(isCrossChainSendDestination(ethereumUsdc, nearUsdc, nearChains)).toBe(true)
  expect(isCrossChainSendDestination(nearUsdc, ethereumUsdc, nearChains)).toBe(true)
  expect(isCrossChainSendDestination(ethereumUsdc, nearUsdc, enabledChains)).toBe(false)
  expect(
    resolveCrossChainSendDestinationSupport({
      sourceAssetId: getCrossChainSendWalletAssetId(ethereumUsdc),
      destinationChainId: 'near:mainnet',
      capabilities: nearChains
    })
  ).toEqual({ status: 'available', destinationAssetId: nearUsdcAssetId })
  expect(
    resolveCrossChainSendDestinationSupport({
      sourceAssetId: nearUsdcAssetId,
      destinationChainId: 'eip155:1',
      capabilities: nearChains
    })
  ).toEqual({
    status: 'available',
    destinationAssetId: getCrossChainSendWalletAssetId(ethereumUsdc)
  })
  expect(
    resolveCrossChainSendDestinationByWalletAssetId(
      ethereumUsdc,
      nearUsdcAssetId,
      [nearUsdc],
      nearChains
    )
  ).toBe(nearUsdc)
  for (const lookalike of ['usdc.near', 'usdc.e.near', `${nearUsdcContract.slice(0, 63)}0`]) {
    expect(
      getCrossChainSendAssetGroup({
        chainId: 'near:mainnet',
        namespace: 'nep141',
        reference: lookalike
      })
    ).toBe(null)
    expect(
      isCrossChainSendDestination(
        ethereumUsdc,
        {
          ...nearUsdc,
          assetId: `nep141:${lookalike}`,
          contractAddress: lookalike,
          rheaAddress: lookalike
        },
        nearChains
      )
    ).toBe(false)
  }
  expect(
    getCrossChainSendAssetGroup({
      chainId: 'eip155:56',
      namespace: 'erc20',
      reference: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'
    })
  ).toBe(null)
})

test('cross-chain Send identifies official USDT0 contracts without trusting a matching symbol', () => {
  const polygon = {
    ...eth,
    assetId: 'nep141:polygon-0xc2132d05d31c914a87c6611c10748aeb04b58e8f.omft.near',
    blockchain: 'pol',
    rheaChainId: '137',
    tokenListChainId: 137,
    symbol: 'USDT0',
    decimals: 6,
    isNative: false,
    contractAddress: '0xc2132d05d31c914a87c6611c10748aeb04b58e8f',
    rheaAddress: '0xc2132d05d31c914a87c6611c10748aeb04b58e8f'
  }
  const ethereum = {
    ...polygon,
    assetId: 'nep141:eth-0xdac17f958d2ee523a2206206994597c13d831ec7.omft.near',
    blockchain: 'eth',
    rheaChainId: '1',
    tokenListChainId: 1,
    contractAddress: '0xdac17f958d2ee523a2206206994597c13d831ec7',
    rheaAddress: '0xdac17f958d2ee523a2206206994597c13d831ec7'
  }
  const arbitrum = {
    ...polygon,
    assetId: 'nep141:arb-0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9.omft.near',
    blockchain: 'arb',
    rheaChainId: '42161',
    tokenListChainId: 42161,
    contractAddress: '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9',
    rheaAddress: '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9'
  }
  const counterfeit = {
    ...ethereum,
    assetId: 'nep141:eth-0x1111111111111111111111111111111111111111.omft.near',
    contractAddress: '0x1111111111111111111111111111111111111111',
    rheaAddress: '0x1111111111111111111111111111111111111111'
  }
  const base = {
    ...polygon,
    assetId: '0xfde4c96c8593536e31f229ea8f37b2ada2699bb2',
    blockchain: 'base',
    rheaChainId: '8453',
    tokenListChainId: 8453,
    symbol: 'USDT',
    contractAddress: '0xfde4c96c8593536e31f229ea8f37b2ada2699bb2',
    rheaAddress: '0xfde4c96c8593536e31f229ea8f37b2ada2699bb2'
  }
  const bnb = {
    ...polygon,
    assetId: 'nep141:bnb-0x55d398326f99059ff775485246999027b3197955.omdep.near',
    blockchain: 'bsc',
    rheaChainId: '56',
    tokenListChainId: 56,
    decimals: 18,
    contractAddress: '0x55d398326f99059ff775485246999027b3197955',
    rheaAddress: '0x55d398326f99059ff775485246999027b3197955'
  }
  const near = {
    ...polygon,
    assetId: 'nep141:usdt.tether-token.near',
    blockchain: 'near',
    rheaChainId: 'near',
    tokenListChainId: 900001,
    contractAddress: 'usdt.tether-token.near',
    rheaAddress: 'usdt.tether-token.near'
  }
  const nearChains = { ...enabledChains, near: true }
  expect(getCrossChainSendTokenGroup(polygon)).toBe('protocol:usdt')
  expect(getCrossChainSendTokenGroup(base)).toBe('protocol:usdt')
  expect(getCrossChainSendTokenGroup(bnb)).toBe('protocol:usdt')
  expect(getCrossChainSendWalletAssetId(near)).toBe('near:mainnet/nep141:usdt.tether-token.near')
  expect(getCrossChainSendTokenGroup(near)).toBe('protocol:usdt')
  expect(isCrossChainSendDestination(polygon, ethereum, enabledChains)).toBe(true)
  expect(isCrossChainSendDestination(polygon, arbitrum, enabledChains)).toBe(true)
  expect(isCrossChainSendDestination(polygon, base, enabledChains)).toBe(true)
  expect(isCrossChainSendDestination(polygon, bnb, enabledChains)).toBe(true)
  expect(isCrossChainSendDestination(polygon, near, enabledChains)).toBe(false)
  expect(isCrossChainSendDestination(polygon, near, nearChains)).toBe(true)
  expect(isCrossChainSendDestination(near, base, nearChains)).toBe(true)
  expect(isCrossChainSendDestination(near, bnb, nearChains)).toBe(true)
  expect(isCrossChainSendDestination(polygon, counterfeit, enabledChains)).toBe(false)
  expect(isCrossChainSendRecipientValid(near, 'alice.near')).toBe(true)
  expect(isCrossChainSendRecipientValid(near, 'a'.repeat(64))).toBe(true)
  expect(isCrossChainSendRecipientValid(near, 'Not an account')).toBe(false)
  expect(isCrossChainSendRecipientValid(polygon, 'alice.near')).toBe(false)
  expect(
    resolveCrossChainSendDestinationSupport({
      sourceAssetId: getCrossChainSendWalletAssetId(polygon),
      destinationChainId: 'eip155:1'
    })
  ).toEqual({
    status: 'available',
    destinationAssetId: getCrossChainSendWalletAssetId(ethereum)
  })
  expect(
    resolveCrossChainSendDestinationSupport({
      sourceAssetId: getCrossChainSendWalletAssetId(polygon),
      destinationChainId: 'eip155:8453'
    })
  ).toEqual({
    status: 'available',
    destinationAssetId: 'eip155:8453/erc20:0xfde4c96c8593536e31f229ea8f37b2ada2699bb2'
  })
  expect(
    resolveCrossChainSendDestinationSupport({
      sourceAssetId: getCrossChainSendWalletAssetId(polygon),
      destinationChainId: 'eip155:56'
    })
  ).toEqual({
    status: 'available',
    destinationAssetId: 'eip155:56/erc20:0x55d398326f99059ff775485246999027b3197955'
  })
  expect(
    resolveCrossChainSendDestinationSupport({
      sourceAssetId: getCrossChainSendWalletAssetId(near),
      destinationChainId: 'eip155:8453',
      capabilities: nearChains
    })
  ).toEqual({
    status: 'available',
    destinationAssetId: 'eip155:8453/erc20:0xfde4c96c8593536e31f229ea8f37b2ada2699bb2'
  })
  expect(
    resolveCrossChainSendDestinationSupport({
      sourceAssetId: getCrossChainSendWalletAssetId(polygon),
      destinationChainId: 'near:mainnet',
      capabilities: nearChains
    })
  ).toEqual({
    status: 'available',
    destinationAssetId: 'near:mainnet/nep141:usdt.tether-token.near'
  })
  expect(
    resolveCrossChainSendDestinationSupport({
      sourceAssetId: getCrossChainSendWalletAssetId(polygon),
      destinationChainId: 'near:mainnet'
    }).status
  ).toBe('unavailable')
  const lookalike = {
    ...base,
    assetId: 'nep141:base-0x1111111111111111111111111111111111111111.omft.near',
    contractAddress: '0x1111111111111111111111111111111111111111',
    rheaAddress: '0x1111111111111111111111111111111111111111'
  }
  expect(isCrossChainSendDestination(counterfeit, lookalike, enabledChains)).toBe(false)
  expect(
    resolveCrossChainSendDestinationSupport({
      sourceAssetId: getCrossChainSendWalletAssetId(counterfeit),
      sourceToken: counterfeit,
      destinationChainId: 'eip155:8453',
      sourceCatalog: { tokens: [counterfeit], failedChainIds: [] },
      destinationCatalog: { tokens: [lookalike], failedChainIds: [] }
    }).status
  ).toBe('unavailable')
})

test('cross-chain Send identifies official RHEA contracts without trusting a matching symbol', () => {
  const near = {
    ...eth,
    assetId: 'nep141:token.rhealab.near',
    blockchain: 'near',
    rheaChainId: 'near',
    tokenListChainId: 900001,
    symbol: 'RHEA',
    decimals: 18,
    isNative: false,
    contractAddress: 'token.rhealab.near',
    rheaAddress: 'token.rhealab.near'
  }
  const bnb = {
    ...near,
    assetId: 'nep141:bnb-0x4c067de26475e1cefee8b8d1f6e2266b33a2372e.omdep.near',
    blockchain: 'bsc',
    rheaChainId: '56',
    tokenListChainId: 56,
    contractAddress: '0x4c067DE26475E1CeFee8b8d1f6E2266b33a2372E',
    rheaAddress: '0x4c067DE26475E1CeFee8b8d1f6E2266b33a2372E'
  }
  const xrhea = {
    ...near,
    assetId: 'nep141:xtoken.rhealab.near',
    symbol: 'XRHEA',
    contractAddress: 'xtoken.rhealab.near',
    rheaAddress: 'xtoken.rhealab.near'
  }
  const counterfeit = {
    ...bnb,
    assetId: 'nep141:bnb-0x1111111111111111111111111111111111111111.omdep.near',
    contractAddress: '0x1111111111111111111111111111111111111111',
    rheaAddress: '0x1111111111111111111111111111111111111111'
  }
  const solana = {
    ...near,
    assetId: 'nep141:sol-rhea.omft.near',
    blockchain: 'sol',
    rheaChainId: 'solana',
    tokenListChainId: 501,
    contractAddress: '8SMMso8Muv8d6i4WmMDthKt6TN1ysN6937sx3DKLXZqB',
    rheaAddress: '8SMMso8Muv8d6i4WmMDthKt6TN1ysN6937sx3DKLXZqB'
  }
  const nearChains = { ...enabledChains, near: true }
  const nearAssetId = 'near:mainnet/nep141:token.rhealab.near'
  const bnbAssetId = 'eip155:56/erc20:0x4c067de26475e1cefee8b8d1f6e2266b33a2372e'
  const solanaAssetId =
    'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:8SMMso8Muv8d6i4WmMDthKt6TN1ysN6937sx3DKLXZqB'
  expect(getCrossChainSendTokenGroup(near)).toBe('protocol:rhea')
  expect(getCrossChainSendTokenGroup(bnb)).toBe('protocol:rhea')
  expect(getCrossChainSendTokenGroup(solana)).toBe('protocol:rhea')
  expect(getCrossChainSendWalletAssetId(near)).toBe(nearAssetId)
  expect(getCrossChainSendWalletAssetId(bnb)).toBe(bnbAssetId)
  expect(getCrossChainSendWalletAssetId(solana)).toBe(solanaAssetId)
  expect(getCrossChainSendDestinationAssetId('near:mainnet', 'protocol:rhea')).toBe(nearAssetId)
  expect(getCrossChainSendDestinationAssetId('eip155:56', 'protocol:rhea')).toBe(bnbAssetId)
  expect(
    getCrossChainSendDestinationAssetId('solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp', 'protocol:rhea')
  ).toBe(solanaAssetId)
  expect(getCrossChainSendDestinationAssetId('eip155:1', 'protocol:rhea')).toBe(null)
  expect(isCrossChainSendDestination(near, bnb, nearChains)).toBe(true)
  expect(isCrossChainSendDestination(bnb, near, nearChains)).toBe(true)
  expect(isCrossChainSendDestination(near, bnb, enabledChains)).toBe(false)
  expect(
    resolveCrossChainSendDestinationSupport({
      sourceAssetId: nearAssetId,
      destinationChainId: 'eip155:56',
      capabilities: nearChains
    })
  ).toEqual({ status: 'available', destinationAssetId: bnbAssetId })
  expect(
    resolveCrossChainSendDestinationSupport({
      sourceAssetId: bnbAssetId,
      destinationChainId: 'near:mainnet',
      capabilities: nearChains
    })
  ).toEqual({ status: 'available', destinationAssetId: nearAssetId })
  expect(getCrossChainSendTokenGroup(xrhea)).not.toBe('protocol:rhea')
  expect(isCrossChainSendDestination(near, xrhea, nearChains)).toBe(false)
  expect(isCrossChainSendDestination(near, counterfeit, nearChains)).toBe(false)
  for (const reference of ['xtoken.rhealab.near', 'otoken.rhealab.near', 'lst.rhealab.near']) {
    expect(
      getCrossChainSendAssetGroup({
        chainId: 'near:mainnet',
        namespace: 'nep141',
        reference
      })
    ).toBe(null)
  }
  expect(
    getCrossChainSendAssetGroup({
      chainId: 'eip155:56',
      namespace: 'erc20',
      reference: '0x1111111111111111111111111111111111111111'
    })
  ).toBe(null)
})

test('cross-chain Send treats native NEAR and the BNB NEAR contract as one asset', () => {
  const nearNative = {
    ...eth,
    assetId: 'nep141:wrap.near',
    blockchain: 'near',
    rheaChainId: 'near',
    tokenListChainId: 900001,
    symbol: 'NEAR',
    decimals: 24,
    isNative: true,
    contractAddress: null,
    rheaAddress: 'near'
  }
  const bnbNearContract = '0x1fa4a73a3f0133f0025378af00236f3abdee5d63'
  const bnbNear = {
    ...eth,
    assetId: `nep141:bnb-${bnbNearContract}.omdep.near`,
    blockchain: 'bsc',
    rheaChainId: '56',
    tokenListChainId: 56,
    symbol: 'NEAR',
    decimals: 18,
    isNative: false,
    contractAddress: bnbNearContract,
    rheaAddress: bnbNearContract
  }
  const bnbNative = {
    ...bnbNear,
    assetId: 'nep141:bnb.omdep.near',
    symbol: 'BNB',
    decimals: 18,
    isNative: true,
    contractAddress: null,
    rheaAddress: '0x0000000000000000000000000000000000000000'
  }
  const lookalike = {
    ...bnbNear,
    assetId: 'nep141:bnb-0x1111111111111111111111111111111111111111.omdep.near',
    contractAddress: '0x1111111111111111111111111111111111111111',
    rheaAddress: '0x1111111111111111111111111111111111111111'
  }
  const nearChains = { ...enabledChains, near: true }
  const bnbNearAssetId = `eip155:56/erc20:${bnbNearContract}`
  expect(getCrossChainSendWalletAssetId(nearNative)).toBe('near:mainnet/slip44:397')
  expect(getCrossChainSendTokenGroup(nearNative)).toBe(MARKET_ASSETS.near)
  expect(getCrossChainSendTokenGroup(bnbNear)).toBe(MARKET_ASSETS.near)
  expect(getCrossChainSendTokenGroup(bnbNative)).toBe(MARKET_ASSETS.bnb)
  expect(getCrossChainSendTokenGroup(lookalike)).not.toBe(MARKET_ASSETS.near)
  expect(getCrossChainSendDestinationAssetId('near:mainnet', MARKET_ASSETS.near)).toBe(
    'near:mainnet/slip44:397'
  )
  expect(
    getCrossChainSendAssetGroup({
      chainId: 'near:mainnet',
      namespace: 'nep141',
      reference: 'wrap.near'
    })
  ).toBe(MARKET_ASSETS.near)
  const wrappedNear = {
    ...nearNative,
    assetId: 'nep141:wrap.near',
    symbol: 'wNEAR',
    isNative: false,
    contractAddress: 'wrap.near',
    rheaAddress: 'wrap.near'
  }
  expect(getCrossChainSendWalletAssetId(wrappedNear)).toBe('near:mainnet/nep141:wrap.near')
  expect(getCrossChainSendTokenGroup(wrappedNear)).toBe(MARKET_ASSETS.near)
  expect(getCrossChainSendDestinationAssetId('eip155:56', MARKET_ASSETS.near)).toBe(bnbNearAssetId)
  expect(isCrossChainSendDestination(nearNative, bnbNear, nearChains)).toBe(true)
  expect(isCrossChainSendDestination(bnbNear, nearNative, nearChains)).toBe(true)
  expect(isCrossChainSendDestination(nearNative, bnbNative, nearChains)).toBe(false)
  expect(isCrossChainSendDestination(nearNative, lookalike, nearChains)).toBe(false)
  expect(
    resolveCrossChainSendDestinationSupport({
      sourceAssetId: 'near:mainnet/slip44:397',
      destinationChainId: 'eip155:56',
      capabilities: nearChains
    })
  ).toEqual({ status: 'available', destinationAssetId: bnbNearAssetId })
  expect(
    resolveCrossChainSendDestinationSupport({
      sourceAssetId: bnbNearAssetId,
      destinationChainId: 'near:mainnet',
      capabilities: nearChains
    })
  ).toEqual({ status: 'available', destinationAssetId: 'near:mainnet/slip44:397' })
  expect(isCrossChainSendRecipientValid(bnbNear, `0x${'ab'.repeat(20)}`)).toBe(true)
  expect(isCrossChainSendRecipientValid(bnbNear, 'alice.near')).toBe(false)
})

test('cross-chain Send resolves verified native and provider identities without matching symbols', () => {
  const bnb = {
    ...eth,
    assetId: 'nep141:bnb.omdep.near',
    blockchain: 'bsc',
    rheaChainId: '56',
    tokenListChainId: 56,
    symbol: 'BNB'
  }
  const baseEth = {
    ...eth,
    assetId: 'nep141:base.omft.near',
    rheaChainId: '8453',
    tokenListChainId: 8453,
    blockchain: 'base'
  }
  expect(getCrossChainSendWalletAssetId(bnb)).toBe('eip155:56/slip44:714')
  expect(
    getCrossChainSendAssetGroup({ chainId: 'eip155:56', namespace: 'slip44', reference: '714' })
  ).toBe(MARKET_ASSETS.bnb)
  expect(isCrossChainSendDestination(bnb, baseEth, enabledChains)).toBe(false)
  expect(getCrossChainSendDestinationAssetId('eip155:8453', MARKET_ASSETS.bnb)).toBeNull()

  const contract = '0x1234567890123456789012345678901234567890'
  const custom = {
    ...eth,
    assetId: 'nep141:shared-token.near',
    isNative: false,
    contractAddress: contract,
    rheaAddress: contract,
    symbol: 'CUSTOM'
  }
  const destination = {
    ...custom,
    rheaChainId: '8453',
    tokenListChainId: 8453,
    blockchain: 'base',
    contractAddress: '0x9876543210987654321098765432109876543210',
    rheaAddress: '0x9876543210987654321098765432109876543210'
  }
  expect(getCrossChainSendWalletAssetId(custom)).toBe(`eip155:1/erc20:${contract}`)
  expect(isCrossChainSendDestination(custom, destination, enabledChains)).toBe(true)
  expect(
    resolveCrossChainSendDestinationByWalletAssetId(
      custom,
      'eip155:8453/erc20:0x9876543210987654321098765432109876543210',
      [destination],
      enabledChains
    )
  ).toBe(destination)
  expect(
    isCrossChainSendDestination(
      custom,
      { ...destination, assetId: 'nep141:another-token.near' },
      enabledChains
    )
  ).toBe(false)
  expect(
    isCrossChainSendDestination(
      custom,
      { ...destination, assetId: 'rhea:shared-token' },
      enabledChains
    )
  ).toBe(false)
})

test('Public Send route chains include product destinations a NEAR-only account does not own', () => {
  const registry = createInitialProductChainRegistry('mainnet')
  const near = registry.resolve('near:mainnet')
  const ethereum = registry.resolve('eip155:1')
  const custom = {
    ...ethereum,
    id: 'eip155:31337',
    displayName: 'Local EVM'
  }
  const nearOnlyAccount = [{ chain: near }]
  const routeChains = listPublicSendRouteChains(nearOnlyAccount)
  const routeIds = routeChains.map(item => item.chain.id)

  expect(routeIds).toContain(ethereum.id)
  expect(routeIds).toContain(near.id)
  expect(routeChains.every(item => item.chain.id && item.chain.displayName)).toBe(true)
  expect(listPublicSendRouteChains([{ chain: custom }]).map(item => item.chain.id)).toContain(
    custom.id
  )

  const capabilities = { evm: true, solana: true, near: true }
  const destinations = getCrossChainSendDestinationCandidates({
    sourceChainId: near.id,
    chains: routeChains,
    capabilities,
    enabledFlags: ALL_CHAIN_FEATURE_FLAGS
  })
  expect(destinations.some(item => item.chain.chain.id === ethereum.id)).toBe(true)
  expect(destinations.some(item => item.chain.chain.id === near.id)).toBe(false)

  const accountOnlyDestinations = getCrossChainSendDestinationCandidates({
    sourceChainId: near.id,
    chains: nearOnlyAccount,
    capabilities,
    enabledFlags: ALL_CHAIN_FEATURE_FLAGS
  })
  expect(accountOnlyDestinations.some(item => item.chain.chain.id === ethereum.id)).toBe(false)
})

test('Send never carries a recipient across incompatible destination families on asset fallback', () => {
  const ethereum = createInitialProductChainRegistry('mainnet').resolve('eip155:1')
  const sourceAssetId = 'eip155:1/slip44:60'
  const input = {
    source: { asset: { asset: { id: sourceAssetId } }, chain: { chain: ethereum } },
    draft: { destinationChainId: 'near:mainnet', recipient: 'alice.near', amount: '1' },
    chains: listPublicSendRouteChains([{ chain: ethereum }]),
    enabledFlags: ['chain.evm'],
    allowCrossChain: true
  }
  expect(resolvePublicSendDraft({ ...input, change: 'network' })).toBeNull()
  expect(resolvePublicSendDraft({ ...input, change: 'asset' })).toEqual({
    sourceAssetId,
    destinationChainId: ethereum.id,
    destinationAssetId: sourceAssetId,
    recipient: '',
    amount: '1'
  })
})

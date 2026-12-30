import { test } from 'node:test'
import { expect } from '@playwright/test'
import { selectSwapCatalogCandidates } from '../../../src/popup/services/swap-token-selection.ts'
import {
  buildSwapTokenSelectorCatalog,
  isDefaultSwapSelectorToken
} from '../../../src/popup/services/swap-token-selector-catalog.ts'

const CHAIN_IDS = [1, 900001]
const EVM_CONTRACT = '0x1111111111111111111111111111111111111111'

function balance(raw, extra = {}) {
  return {
    totalRaw: raw,
    spendableRaw: raw,
    availableRaw: raw,
    pendingRaw: '0',
    mainRaw: raw,
    ...extra
  }
}

function holding(asset, metadata, assetBalance) {
  return {
    asset,
    metadata,
    source: 'discovered',
    balance: assetBalance,
    chainAccountIds: [],
    freshness: 'fresh',
    updatedAt: 0
  }
}

function catalogToken(fields) {
  return {
    icon: null,
    price: 0,
    priceUpdatedAt: '2026-01-01T00:00:00.000Z',
    sources: [],
    isNative: false,
    ...fields
  }
}

const meta = catalogToken({
  assetId: 'nep141:meta-token.near',
  blockchain: 'near',
  contractAddress: 'meta-token.near',
  decimals: 24,
  symbol: 'META',
  rheaChainId: 'near',
  tokenListChainId: 900001,
  rheaAddress: 'meta-token.near'
})

const wrappedNear = {
  assetId: 'near:mainnet/nep141:wrap.near',
  chainId: 'near:mainnet',
  reference: 'wrap.near',
  blockchain: 'near',
  metadata: { name: 'Wrapped NEAR', symbol: 'wNEAR', decimals: 24 },
  source: 'bundled',
  registered: true
}

function rowLabel(token) {
  return `${token.blockchain}:${token.symbol}:${token.isNative}:${token.assetId}`
}

function allRows(result) {
  const defaultTokens = result.tokens.filter(token =>
    isDefaultSwapSelectorToken(token, result.defaultRoutes)
  )
  return selectSwapCatalogCandidates({
    tokens: result.tokens,
    defaultTokens,
    blockchain: 'all',
    searching: false
  }).map(rowLabel)
}

test('All lists funded NEAR tokens and managed NEAR tokens, and the NEAR chip keeps the catalog', () => {
  const result = buildSwapTokenSelectorCatalog({
    catalogTokens: [meta],
    chainIds: CHAIN_IDS,
    balanceMode: 'main',
    managedRows: [wrappedNear],
    portfolio: {
      assets: [
        holding(
          {
            id: 'near:mainnet/nep141:usdt.tether-token.near',
            chainId: 'near:mainnet',
            namespace: 'nep141',
            reference: 'usdt.tether-token.near',
            kind: 'token'
          },
          { name: 'Tether', symbol: 'USDT', decimals: 6 },
          balance('305200')
        ),
        holding(
          {
            id: 'near:mainnet/nep141:a%5Fb.near',
            chainId: 'near:mainnet',
            namespace: 'nep141',
            reference: 'a%5Fb.near',
            kind: 'token'
          },
          { name: 'Encoded', symbol: 'ENC', decimals: 8 },
          balance('1')
        ),
        holding(
          {
            id: 'near:mainnet/nep141:zero.near',
            chainId: 'near:mainnet',
            namespace: 'nep141',
            reference: 'zero.near',
            kind: 'token'
          },
          { name: 'Zero', symbol: 'ZERO', decimals: 18 },
          balance('0')
        ),
        holding(
          {
            id: 'near:mainnet/nep141:eth.omft.near',
            chainId: 'near:mainnet',
            namespace: 'nep141',
            reference: 'eth.omft.near',
            kind: 'token'
          },
          { name: 'Bridge ETH', symbol: 'ETH', decimals: 18 },
          balance('5')
        ),
        holding(
          {
            id: `eip155:1/erc20:${EVM_CONTRACT}`,
            chainId: 'eip155:1',
            namespace: 'erc20',
            reference: EVM_CONTRACT,
            kind: 'token'
          },
          { name: 'Test', symbol: 'TEST', decimals: 18 },
          balance('1000')
        ),
        holding(
          {
            id: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/slip44:501',
            chainId: 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
            namespace: 'slip44',
            reference: '501',
            kind: 'native'
          },
          { name: 'Solana', symbol: 'SOL', decimals: 9 },
          balance('1000')
        )
      ]
    }
  })
  const shown = allRows(result)
  const usdt = result.tokens.find(token => token.assetId === 'nep141:usdt.tether-token.near')
  expect(usdt).toMatchObject({
    blockchain: 'near',
    contractAddress: 'usdt.tether-token.near',
    decimals: 6,
    symbol: 'USDT',
    rheaChainId: 'near',
    tokenListChainId: 900001,
    rheaAddress: 'usdt.tether-token.near',
    isNative: false
  })
  expect(shown).toContain('near:USDT:false:nep141:usdt.tether-token.near')
  expect(shown).toContain('near:ENC:false:nep141:a_b.near')
  expect(shown).toContain('near:wNEAR:false:nep141:wrap.near')
  expect(shown).toContain('near:NEAR:true:nep141:wrap.near')
  expect(shown).toContain(`eth:TEST:false:eip155:1/erc20:${EVM_CONTRACT}`)
  expect(shown).not.toContain('near:META:false:nep141:meta-token.near')
  expect(shown).not.toContain('near:ZERO:false:nep141:zero.near')
  expect(shown).not.toContain('near:ETH:false:nep141:eth.omft.near')
  expect(shown.some(label => label.startsWith('sol:'))).toBe(false)
  expect(
    selectSwapCatalogCandidates({
      tokens: result.tokens,
      defaultTokens: result.tokens.filter(token =>
        isDefaultSwapSelectorToken(token, result.defaultRoutes)
      ),
      blockchain: 'near',
      searching: false
    }).map(rowLabel)
  ).toContain('near:META:false:nep141:meta-token.near')
})

test('All lists a funded NEAR omft holding only under its 1cs catalog id', () => {
  const nearZec = catalogToken({
    assetId: '1cs_v1:near:nep141:zec.omft.near',
    blockchain: 'near',
    contractAddress: 'zec.omft.near',
    decimals: 8,
    symbol: 'ZEC',
    rheaChainId: 'near',
    tokenListChainId: 900001,
    rheaAddress: 'zec.omft.near'
  })
  const result = buildSwapTokenSelectorCatalog({
    catalogTokens: [nearZec],
    chainIds: CHAIN_IDS,
    balanceMode: 'main',
    managedRows: [],
    portfolio: {
      assets: [
        holding(
          {
            id: 'near:mainnet/nep141:zec.omft.near',
            chainId: 'near:mainnet',
            namespace: 'nep141',
            reference: 'zec.omft.near',
            kind: 'token'
          },
          { name: 'Zcash', symbol: 'ZEC', decimals: 8 },
          balance('17777')
        )
      ]
    }
  })
  expect(allRows(result)).toContain('near:ZEC:false:1cs_v1:near:nep141:zec.omft.near')
  expect(result.tokens.some(token => token.assetId === 'nep141:zec.omft.near')).toBe(false)
})

test('All keeps the catalog NEAR row when that token is already loaded', () => {
  const catalogUsdt = catalogToken({
    assetId: 'nep141:usdt.tether-token.near',
    blockchain: 'near',
    contractAddress: 'usdt.tether-token.near',
    decimals: 6,
    icon: 'https://cdn.example/usdt.png',
    price: 2,
    symbol: 'USDT',
    rheaChainId: 'near',
    tokenListChainId: 900001,
    rheaAddress: 'usdt.tether-token.near'
  })
  const result = buildSwapTokenSelectorCatalog({
    catalogTokens: [catalogUsdt],
    chainIds: CHAIN_IDS,
    balanceMode: 'main',
    managedRows: [],
    portfolio: {
      assets: [
        holding(
          {
            id: 'near:mainnet/nep141:usdt.tether-token.near',
            chainId: 'near:mainnet',
            namespace: 'nep141',
            reference: 'usdt.tether-token.near',
            kind: 'token'
          },
          { name: 'Tether', symbol: 'USDT', decimals: 6 },
          balance('305200')
        )
      ]
    }
  })
  const shown = result.tokens.find(token => token.assetId === 'nep141:usdt.tether-token.near')
  expect(allRows(result)).toContain('near:USDT:false:nep141:usdt.tether-token.near')
  expect(shown).toMatchObject({ icon: 'https://cdn.example/usdt.png', price: 2 })
})

test('incognito All uses the NEAR on-chain balance and ignores confidential balance', () => {
  const usdt = {
    id: 'near:mainnet/nep141:usdt.tether-token.near',
    chainId: 'near:mainnet',
    namespace: 'nep141',
    reference: 'usdt.tether-token.near',
    kind: 'token'
  }
  const metadata = { name: 'Tether', symbol: 'USDT', decimals: 6 }
  const confidentialOnly = buildSwapTokenSelectorCatalog({
    catalogTokens: [],
    chainIds: CHAIN_IDS,
    balanceMode: 'private',
    managedRows: [],
    portfolio: {
      assets: [
        holding(
          usdt,
          metadata,
          balance('0', { mainRaw: '0', privateRaw: '999', confidentialRaw: '999' })
        )
      ]
    }
  })
  const onchain = buildSwapTokenSelectorCatalog({
    catalogTokens: [],
    chainIds: CHAIN_IDS,
    balanceMode: 'private',
    managedRows: [],
    portfolio: {
      assets: [
        holding(
          usdt,
          metadata,
          balance('0', { mainRaw: '0', privateRaw: '999', privateOnchainRaw: '1000' })
        )
      ]
    }
  })
  expect(allRows(confidentialOnly)).not.toContain('near:USDT:false:nep141:usdt.tether-token.near')
  expect(allRows(onchain)).toContain('near:USDT:false:nep141:usdt.tether-token.near')
})

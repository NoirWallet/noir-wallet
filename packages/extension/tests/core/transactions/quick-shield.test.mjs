import { test } from 'node:test'
import { expect } from '@playwright/test'

import { createInitialProductChainRegistry } from '../../../src/core/chains/registry/index.ts'
import { buildAccountKey } from '../../../src/core/wallet/account-scope.ts'
import {
  eligibleShieldProviders,
  shieldProviders
} from '../../../src/services/shield/provider-registry.ts'
import {
  listShieldFundingAssets,
  shieldPortfolioBalances
} from '../../../src/services/shield/transfer.ts'
import { getQuickShieldAssets } from '../../../src/services/shield/quick-shield.ts'
import { hasNativeZecConfidentialSwapRoute } from '../../../src/services/shield/swap-zec-sources.ts'

const FLAGS = ['chain.evm', 'chain.near']
const NEAR_ID = 'near:mainnet/slip44:397'
const USDC = '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48'
const USDC_ID = `eip155:1/erc20:${USDC}`
const EVM_ADDRESS = '0x52908400098527886e0f7030069857d2e4169ee7'
const NEAR_ACCOUNT = 'alice.near'

const registry = createInitialProductChainRegistry('mainnet')
const nearChain = registry.resolve('near:mainnet')
const ethereum = registry.resolve('eip155:1')

const tokens = [
  {
    assetId: 'nep141:wrap.near',
    blockchain: 'near',
    contractAddress: 'wrap.near',
    decimals: 24,
    symbol: 'NEAR',
    price: 1,
    priceUpdatedAt: ''
  },
  {
    assetId: `nep141:eth-${USDC}.omft.near`,
    blockchain: 'eth',
    contractAddress: USDC,
    decimals: 6,
    symbol: 'USDC',
    price: 1,
    priceUpdatedAt: ''
  }
]

function balance(raw, extra = {}) {
  return {
    totalRaw: raw,
    spendableRaw: raw,
    availableRaw: raw,
    pendingRaw: '0',
    ...extra
  }
}

function asset(id, chainId, kind, metadata, raw, extraBalance = {}) {
  const [namespace, reference] = id.slice(chainId.length + 1).split(':')
  return {
    asset: { id, chainId, namespace, reference, kind },
    metadata,
    source: 'protocol',
    balance: balance(raw, extraBalance),
    chainAccountIds: [],
    freshness: 'fresh',
    updatedAt: 0
  }
}

const nearAsset = asset(
  NEAR_ID,
  'near:mainnet',
  'native',
  { name: 'NEAR', symbol: 'NEAR', decimals: 24 },
  '559400000000000000000000'
)
const usdcAsset = asset(
  USDC_ID,
  'eip155:1',
  'token',
  { name: 'USD Coin', symbol: 'USDC', decimals: 6 },
  '1000000',
  { mainRaw: '1000000', privateRaw: '0' }
)

function portfolio(near = nearAsset) {
  return {
    chains: [
      { chain: nearChain, status: 'ready', assets: [near], errorCodes: [] },
      { chain: ethereum, status: 'ready', assets: [usdcAsset], errorCodes: [] }
    ],
    assets: [near, usdcAsset],
    confidential: { status: 'ready', assets: [] }
  }
}

function account({ walletSource, nearAddress = true, evmAddress = true }) {
  return {
    walletId: 'wallet',
    walletDisplayName: 'Wallet',
    walletSource,
    accountId: 'account',
    accountDisplayName: 'Account 1',
    accountIndex: 0,
    active: true,
    networks: [
      ...(evmAddress
        ? [
            {
              chain: ethereum,
              addresses: [
                {
                  value: EVM_ADDRESS,
                  scheme: 'evm',
                  privacy: 'transparent',
                  preferredForReceive: true
                }
              ]
            }
          ]
        : []),
      ...(nearAddress
        ? [
            {
              chain: nearChain,
              addresses: [
                {
                  value: NEAR_ACCOUNT,
                  scheme: 'near',
                  privacy: 'transparent',
                  preferredForReceive: true
                }
              ]
            }
          ]
        : [])
    ]
  }
}

function listed(input) {
  const previous = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = FLAGS
  try {
    return getQuickShieldAssets({
      model: portfolio(),
      network: 'mainnet',
      bonsaiEnabled: false,
      catalog: tokens,
      prices: null,
      enabledFlags: FLAGS,
      nearMessageKey: null,
      ...input
    })
  } finally {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previous
  }
}

function ids(rows) {
  return rows.map(row => row.asset.asset.id)
}

const software = { kind: 'software' }
const nearKey = { kind: 'private-key', chainFamily: 'near' }
const nearLedger = {
  kind: 'hardware',
  hardware: {
    vendor: 'ledger',
    firmwareProfile: 'generic',
    capabilities: ['evm', 'near']
  }
}
const blockedNearKey = {
  nearAccountId: NEAR_ACCOUNT,
  privateKeyScheme: 'ml-dsa-65',
  primaryScheme: 'ml-dsa-65',
  ed25519FullAccessOnChain: false,
  ed25519KeyOnDevice: false
}

test('a mnemonic EVM principal can quick-shield funded NEAR and EVM catalog assets', () => {
  const rows = listed({ account: account({ walletSource: software }) })
  const providers = Object.fromEntries(rows.map(row => [row.asset.asset.id, row.providers]))
  expect(providers[NEAR_ID]).toEqual(['near-confidential'])
  expect(providers[USDC_ID]).toEqual(['near-confidential'])
})

test('a mnemonic NEAR-only account can quick-shield funded NEAR without a visible EVM chain', () => {
  const rows = listed({
    account: account({ walletSource: software, evmAddress: false }),
    model: {
      chains: [{ chain: nearChain, status: 'ready', assets: [nearAsset], errorCodes: [] }],
      assets: [nearAsset],
      confidential: { status: 'ready', assets: [] }
    }
  })
  expect(ids(rows)).toEqual([NEAR_ID])
  expect(rows[0].providers).toEqual(['near-confidential'])
})

test('quick Shield omits NEAR without a spendable balance, on testnet, or without a NEAR address', () => {
  const funded = account({ walletSource: software })
  const emptyNear = listed({
    account: funded,
    model: portfolio(asset(NEAR_ID, 'near:mainnet', 'native', nearAsset.metadata, '0'))
  })
  expect(ids(emptyNear)).toEqual([USDC_ID])

  expect(listed({ account: funded, network: 'testnet' })).toEqual([])

  const withoutNear = listed({ account: account({ walletSource: software, nearAddress: false }) })
  expect(ids(withoutNear)).toEqual([USDC_ID])
})

test('a NEAR principal quick-shields NEAR and EVM catalog assets', () => {
  const ledgerRows = listed({ account: account({ walletSource: nearLedger }) })
  const ledgerProviders = Object.fromEntries(
    ledgerRows.map(row => [row.asset.asset.id, row.providers])
  )
  expect(ledgerProviders[NEAR_ID]).toEqual(['near-confidential'])
  expect(ledgerProviders[USDC_ID]).toEqual(['near-confidential'])

  const nearOnlyRows = listed({ account: account({ walletSource: nearKey }) })
  expect(ids(nearOnlyRows)).toEqual([NEAR_ID])
  expect(nearOnlyRows[0].providers).toEqual(['near-confidential'])
})

test('an ML-DSA-only NEAR principal cannot start quick Shield', () => {
  expect(
    listed({
      account: account({ walletSource: nearKey }),
      nearMessageKey: blockedNearKey
    })
  ).toEqual([])
})

test('native ZEC cannot switch the Shield principal to another enabled Ledger chain', () => {
  const hardware = { ...nearLedger.hardware, capabilities: ['evm', 'near', 'zcash'] }
  const chain = registry.list().find(item => item.family === 'zcash')
  for (const [confidentialPrincipal, enabled, other] of [
    ['evm', 'chain.evm', 'chain.near'],
    ['near', 'chain.near', 'chain.evm'],
    [undefined, 'chain.near', 'chain.evm']
  ]) {
    const walletSource = { kind: 'hardware', hardware, confidentialPrincipal }
    const current = account({ walletSource })
    current.networks.push({ chain, addresses: [] })
    expect(hasNativeZecConfidentialSwapRoute(current, 'mainnet', [enabled])).toBe(true)
    expect(hasNativeZecConfidentialSwapRoute(current, 'mainnet', [other])).toBe(false)
  }
})

test('selects scoped ZEC funding without mixing native and confidential balances', t => {
  const previous = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  const enabledFlags = [...FLAGS, 'chain.zcash']
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = enabledFlags
  t.after(() => {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previous
  })
  const current = account({ walletSource: software })
  const chain = registry.list().find(item => item.family === 'zcash')
  const assetId = `${chain.id}/slip44:133`
  const protocolAssetId = 'nep141:zec.omft.near'
  const model = {
    ...portfolio(),
    scope: { keyDomainId: current.walletId, accountId: current.accountId },
    confidential: {
      status: 'ready',
      assets: [{ tokenId: protocolAssetId, protocolAssetId, availableRaw: '4200' }]
    }
  }
  const confidentialAssets = listShieldFundingAssets(
    model,
    [],
    [{ assetId: protocolAssetId, blockchain: 'zec', symbol: 'ZEC', decimals: 8 }],
    'mainnet'
  )
  const option = { type: 'shielded', address: 'shielded-address', available: '1', pending: '0.25' }
  const context = {
    account: current,
    network: 'mainnet',
    enabledFlags,
    scope: {
      walletId: current.walletId,
      accountId: current.accountId,
      accountKey: buildAccountKey('mainnet', current.walletId, current.accountId)
    }
  }
  const native = shieldProviders['zcash-shield']
  const confidential = shieldProviders['near-confidential']
  const balances = shieldPortfolioBalances(model)
  const [holding] = confidentialAssets
  expect(confidential.selectSwapSource(context, confidentialAssets, assetId)).toBe(holding)
  expect(
    confidential.selectFundingAsset(confidentialAssets, protocolAssetId, balances)?.availableRaw
  ).toBe('4200')
  expect(native.selectSwapSource(context, [option], 'shielded')).toBeNull()
  current.networks.push({ chain, addresses: [] })
  expect(native.selectSwapSource(context, [option], 'shielded')).toBe(option)
  expect(
    native.selectSwapSource(context, [{ ...option, disabledReason: 'disabled' }], 'shielded')
  ).toBeNull()
  expect(native.selectSwapSource(context, [option], 'shielded', 'removed-address')).toBeNull()
  expect(native.selectSwapSource(context, [option], 'transparent')).toBeNull()
  expect(confidential.selectSwapSource(context, confidentialAssets, USDC_ID)).toBeNull()
  expect(confidential.selectSwapSource(context, confidentialAssets, null)).toBe(holding)
  expect(confidential.selectSwapSource(context, [], null)).toBeNull()
  expect(confidential.fundedAssets(confidentialAssets, [])).toEqual([])
  expect(confidential.selectSwapSource(context, confidentialAssets, protocolAssetId)).toBe(holding)
  for (const mismatch of [
    { walletId: 'other', accountKey: buildAccountKey('mainnet', 'other', current.accountId) },
    { accountId: 'other', accountKey: buildAccountKey('mainnet', current.walletId, 'other') },
    { accountKey: buildAccountKey('testnet', current.walletId, current.accountId) }
  ]) {
    const stale = { ...context, scope: { ...context.scope, ...mismatch } }
    expect(native.selectSwapSource(stale, [option], 'shielded')).toBeNull()
    expect(confidential.selectSwapSource(stale, confidentialAssets, assetId)).toBeNull()
  }
  const testnet = {
    ...context,
    network: 'testnet',
    scope: {
      ...context.scope,
      accountKey: buildAccountKey('testnet', current.walletId, current.accountId)
    }
  }
  expect(native.selectSwapSource(testnet, [option], 'shielded')).toBeNull()
  expect(confidential.selectSwapSource(testnet, confidentialAssets, assetId)).toBeNull()
  expect(
    eligibleShieldProviders({ ...context, operation: 'swap', asset: holding, enabledFlags: [] })
  ).toEqual(['near-confidential'])
})

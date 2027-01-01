import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { GasStationApi } from '../../../src/services/gas-station/api/endpoints.ts'
import {
  applyHistoryPoll,
  mergeHistoryPage
} from '../../../src/services/gas-station/history-page.ts'
import { useGasStationChainStore } from '../../../src/store/gas-station-store.ts'
import { parseGasStationDepositTarget } from '../../../src/core/gas-station/deposit-target.ts'
import { filterSupportedGasStationChains } from '../../../src/core/gas-station/supported-chains.ts'
Object.defineProperty(globalThis, '__RHEA_SEND_ACCESS_TOKEN__', {
  value: 'test-rhea-send-access-token',
  configurable: true
})
Object.defineProperty(globalThis, '__RHEA_SWAP_ACCESS_TOKEN__', {
  value: 'test-rhea-swap-access-token',
  configurable: true
})

const { approveGasStationDepositSend, prepareGasStationDepositSend } =
  await import('../../../src/services/gas-station/deposit-client.ts')
const {
  resolveGasStationDepositOrigin,
  resolveGasStationDepositPair,
  resolveGasStationDepositCreditAccount,
  resolveGasStationDepositGasCredit,
  gasStationPrimaryNeedsZecDepositCredit,
  resolveGasStationDepositZcashRefund,
  resolveGasStationZcashDepositSource,
  fetchGasStationDepositQuote,
  withGasStationNativeNearDepositToken
} = await import('../../../src/services/gas-station/deposit-quote.ts')
const { fetchGasStationWithdrawQuote, resolveGasStationWithdrawPair } =
  await import('../../../src/services/gas-station/withdraw-quote.ts')
import { gasStationWithdrawAmountRaw } from '../../../src/core/gas-station/withdrawal-amount.ts'
import {
  boundGasStationWithdrawAddresses,
  boundGasStationWithdrawFamilies,
  filterGasStationWithdrawAssetsByBoundFamilies,
  filterGasStationWithdrawAssetsForAccount,
  defaultGasStationWithdrawRecipient,
  listGasStationWithdrawAssets,
  resolveGasStationWithdrawFamily
} from '../../../src/services/gas-station/withdraw-assets.ts'
import {
  isGasStationWithdrawRecipient,
  normalizeGasStationWithdrawRecipient
} from '../../../src/core/gas-station/withdrawal-recipient.ts'
import {
  estimateGasStationNativeDepositMaximum,
  gasStationDepositPaysFeeFromNativeAsset,
  gasStationNativeDepositMaximumProbeAddress,
  provisionalGasStationZcashDepositMaximumRaw,
  reserveGasStationDepositMaximumRaw
} from '../../../src/services/gas-station/deposit-maximum.ts'
const { selectGasStationWithdrawAddresses } =
  await import('../../../src/core/gas-station/withdrawal-addresses.ts')
import { isCurrentGasStationDepositIntent } from '../../../src/core/gas-station/deposit-intent.ts'
import {
  listDepositPickerAssets,
  resolveDepositAssetAvailable,
  resolveDepositAmountSnapshot,
  resolveDepositTokenAmount,
  tokenToUsd,
  usdToToken
} from '../../../src/services/gas-station/deposit-assets.ts'

const origin = 'https://apinoir.refburrow.top'
const balance = { balance: '1.5', frozen: '0.5', available: '1', debt: '0' }
const contract = '17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1'
const recipient = '0123456789abcdef'.repeat(4)
const nearChain = {
  chain: 'near',
  chain_family: 'near',
  chain_id: 0,
  native_symbol: 'NEAR',
  native_decimals: 24,
  deposit_address: recipient,
  enabled: true,
  deposit_enabled: true,
  gas_enabled: true,
  withdraw_enabled: true,
  gas_min_amount: '0',
  gas_max_amount: '0',
  withdraw_max_usd: '100',
  freeze_buffer_rate: '0.02',
  service_fee_rate: '0.01',
  tokens: [
    {
      chain: 'near',
      symbol: 'USDC',
      contract,
      decimals: 6,
      deposit_enabled: true,
      withdraw_enabled: true
    }
  ]
}

test('Gas Station rejects HTTP 200 business errors and never sends bearer token to HTTP', async () => {
  let sent = 0
  let message = 'insufficient balance'
  const fetcher = async () => {
    sent++
    return new Response(JSON.stringify({ code: 600004, message }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' }
    })
  }
  const client = new GasStationApi({ baseUrl: origin, tokenProvider: () => 'abc', fetch: fetcher })
  await assert.rejects(
    client.balance(),
    error => error.code === 600004 && error.userMessage === message
  )
  assert.equal(sent, 1)
  const insecure = new GasStationApi({
    baseUrl: 'http://api.zknoir.com',
    tokenProvider: () => 'abc',
    fetch: fetcher
  })
  await assert.rejects(insecure.balance(), /requires HTTPS/)
  assert.equal(sent, 1)
  for (message of [
    'insufficient balance\nBearer secret',
    'gasStation.gasRequestReleased',
    '{"error":"insufficient balance"}',
    'Visit https://example.invalid to verify'
  ]) {
    await assert.rejects(
      client.balance(),
      error =>
        error.code === 600004 && error.userMessage === undefined && !error.message.includes(message)
    )
  }
})

test('Gas Station public chains request has no Authorization header', async () => {
  const client = new GasStationApi({
    baseUrl: origin,
    tokenProvider: () => {
      throw new Error('must not request token')
    },
    fetch: async (_url, options) => {
      assert.equal(new Headers(options.headers).has('Authorization'), false)
      return new Response(JSON.stringify({ code: 0, data: [] }), { status: 200 })
    }
  })
  assert.deepEqual(await client.chains(), [])
})

test('Gas Station chains decode guide fields and reject missing or malformed response fields', async () => {
  let data = [nearChain]
  const client = new GasStationApi({
    baseUrl: origin,
    fetch: async () => new Response(JSON.stringify({ code: 0, data }), { status: 200 })
  })
  assert.deepEqual(await client.chains(), [nearChain])
  for (const [field, invalid] of [
    ['chain_id', '0'],
    ['deposit_address', null],
    ['enabled', undefined],
    ['freeze_buffer_rate', 0.02],
    ['service_fee_rate', null]
  ]) {
    data = [{ ...nearChain, [field]: invalid }]
    await assert.rejects(client.chains())
  }
  data = [{ ...nearChain, tokens: [{ ...nearChain.tokens[0], chain: undefined }] }]
  await assert.rejects(client.chains())
})

test('Gas Station NEAR USDC config requires the exact enabled deposit asset and implicit recipient', () => {
  const expected = { recipient, protocolId: `nep141:${contract}` }
  assert.deepEqual(parseGasStationDepositTarget([nearChain]), expected)
  for (const chain of [
    { ...nearChain, enabled: false },
    { ...nearChain, deposit_enabled: false },
    { ...nearChain, chain: 'eth' },
    { ...nearChain, chain_family: 'evm' },
    { ...nearChain, chain_id: 1 },
    { ...nearChain, deposit_address: '' },
    { ...nearChain, deposit_address: 'alice.near' },
    { ...nearChain, deposit_address: recipient.toUpperCase() },
    { ...nearChain, tokens: [{ ...nearChain.tokens[0], deposit_enabled: false }] },
    { ...nearChain, tokens: [{ ...nearChain.tokens[0], chain: 'eth' }] },
    { ...nearChain, tokens: [{ ...nearChain.tokens[0], decimals: 18 }] },
    { ...nearChain, tokens: [{ ...nearChain.tokens[0], contract: 'usdc.e.near' }] },
    { ...nearChain, tokens: [{ ...nearChain.tokens[0], contract: recipient.toUpperCase() }] },
    { ...nearChain, tokens: [nearChain.tokens[0], nearChain.tokens[0]] }
  ])
    assert.equal(parseGasStationDepositTarget([chain]), null)
  assert.equal(parseGasStationDepositTarget([nearChain, nearChain]), null)
  assert.equal(parseGasStationDepositTarget([]), null)
})

test('Gas Station catalog keeps only currently supported wallet chains after /chains returns', () => {
  const advertised = [
    { ...nearChain, chain: 'eth', chain_family: 'evm', chain_id: 1, tokens: [] },
    { ...nearChain, chain: 'bnb', chain_family: 'evm', chain_id: 56, tokens: [] },
    { ...nearChain, chain: 'base', chain_family: 'evm', chain_id: 8453, tokens: [] },
    { ...nearChain, chain: 'arb', chain_family: 'evm', chain_id: 42161, tokens: [] },
    { ...nearChain, chain: 'pol', chain_family: 'evm', chain_id: 137, tokens: [] },
    { ...nearChain, chain: 'op', chain_family: 'evm', chain_id: 10, tokens: [] },
    { ...nearChain, chain: 'sol', chain_family: 'solana', chain_id: 501, tokens: [] },
    nearChain
  ]
  assert.deepEqual(
    filterSupportedGasStationChains(advertised, 'mainnet').map(chain => chain.chain),
    ['eth', 'bnb', 'base', 'arb', 'pol', 'near']
  )
  useGasStationChainStore.getState().setChains('mainnet', advertised)
  assert.deepEqual(
    useGasStationChainStore.getState().chainSnapshot?.chains.map(chain => chain.chain),
    ['eth', 'bnb', 'base', 'arb', 'pol', 'near']
  )
  assert.deepEqual(useGasStationChainStore.getState().chainSnapshot?.depositTarget, {
    recipient,
    protocolId: `nep141:${contract}`
  })
})

test('Gas Station deposit quote requires an exact wallet route and advertised destination', async () => {
  const usdc = {
    assetId: `nep141:${contract}`,
    blockchain: 'near',
    contractAddress: contract,
    symbol: 'USDC',
    decimals: 6
  }
  const erc20 = '0x' + 'ab'.repeat(20)
  const walletId = `eip155:42161/erc20:${erc20}`
  const source = {
    assetId: `nep141:arb-${erc20.toLowerCase()}.omft.near`,
    blockchain: 'arb',
    contractAddress: erc20,
    symbol: 'USDC',
    decimals: 6
  }
  const catalog = [source, usdc].map(token => ({
    ...token,
    price: 1,
    priceUpdatedAt: new Date(0).toISOString()
  }))
  const portfolio = {
    assets: [
      {
        asset: {
          id: walletId,
          chainId: 'eip155:42161',
          kind: 'token',
          namespace: 'erc20',
          reference: erc20
        },
        metadata: { decimals: 6 },
        freshness: 'fresh',
        balance: { availableRaw: '1000000' }
      }
    ]
  }
  const creditAccount = { chainFamily: 'evm', address: '0x' + '12'.repeat(20) }
  const mainCatalog = {
    mainKeyDomainId: 'main-wallet',
    accounts: [
      {
        walletId: 'funding-wallet',
        accountId: 'funding-0',
        accountIndex: 0,
        walletCreatedAt: 2,
        walletSource: { kind: 'private-key', chainFamily: 'bip122' },
        networks: []
      },
      {
        walletId: 'main-wallet',
        accountId: 'main-1',
        accountIndex: 1,
        walletCreatedAt: 3,
        walletSource: { kind: 'software' },
        networks: []
      },
      {
        walletId: 'main-wallet',
        accountId: 'main-0',
        accountIndex: 0,
        walletCreatedAt: 3,
        walletSource: { kind: 'software' },
        networks: [
          {
            chain: { family: 'evm', id: 'eip155:42161', network: { kind: 'mainnet' } },
            addresses: [
              {
                value: creditAccount.address,
                scheme: 'evm',
                privacy: 'transparent',
                preferredForReceive: true
              }
            ]
          }
        ]
      }
    ]
  }
  assert.deepEqual(
    resolveGasStationDepositCreditAccount(mainCatalog, 'evm', 'eip155:42161'),
    creditAccount
  )
  assert.deepEqual(
    resolveGasStationDepositCreditAccount(
      {
        ...mainCatalog,
        accounts: [
          {
            walletId: 'hardware-wallet',
            accountId: 'hardware-0',
            accountIndex: 0,
            walletCreatedAt: 1,
            walletSource: { kind: 'hardware' },
            networks: []
          },
          ...mainCatalog.accounts
        ]
      },
      'evm',
      'eip155:42161'
    ),
    creditAccount
  )
  assert.equal(
    resolveGasStationDepositCreditAccount(
      {
        ...mainCatalog,
        accounts: mainCatalog.accounts.filter(account => account.walletId !== 'main-wallet')
      },
      'evm',
      'eip155:42161'
    ),
    null
  )
  assert.equal(resolveGasStationDepositCreditAccount(mainCatalog, 'evm', 'eip155:1'), null)
  assert.equal(
    resolveGasStationDepositCreditAccount(
      { ...mainCatalog, accounts: mainCatalog.accounts.slice(0, 2) },
      'evm',
      'eip155:42161'
    ),
    null
  )
  assert.equal(
    resolveGasStationDepositCreditAccount(
      {
        ...mainCatalog,
        accounts: [...mainCatalog.accounts, mainCatalog.accounts[2]]
      },
      'evm',
      'eip155:42161'
    ),
    null
  )
  assert.equal(
    resolveGasStationDepositCreditAccount(
      {
        ...mainCatalog,
        accounts: [
          ...mainCatalog.accounts.slice(0, 2),
          {
            ...mainCatalog.accounts[2],
            networks: [
              {
                ...mainCatalog.accounts[2].networks[0],
                chain: { family: 'evm', id: 'eip155:42161', network: { kind: 'testnet' } }
              }
            ]
          }
        ]
      },
      'evm',
      'eip155:42161'
    ),
    null
  )
  assert.equal(
    resolveGasStationDepositCreditAccount(
      {
        ...mainCatalog,
        accounts: [
          ...mainCatalog.accounts.slice(0, 2),
          {
            ...mainCatalog.accounts[2],
            networks: [
              {
                ...mainCatalog.accounts[2].networks[0],
                addresses: [
                  {
                    value: 'not-an-address',
                    scheme: 'evm',
                    privacy: 'transparent',
                    preferredForReceive: true
                  }
                ]
              }
            ]
          }
        ]
      },
      'evm',
      'eip155:42161'
    ),
    null
  )
  const derivedCredit = { chainFamily: 'evm', address: '0x' + '56'.repeat(20) }
  const splitFamilyCatalog = {
    ...mainCatalog,
    accounts: [
      mainCatalog.accounts[0],
      {
        ...mainCatalog.accounts[2],
        networks: [
          {
            chain: {
              family: 'zcash',
              id: 'bip122:00040fe8ec8471911baa1db1266ea15d',
              network: { kind: 'mainnet' }
            },
            addresses: [
              {
                value: 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F',
                scheme: 'zcash-transparent-p2pkh',
                privacy: 'transparent',
                preferredForReceive: true
              }
            ]
          }
        ]
      },
      {
        walletId: 'main-wallet',
        accountId: 'main-1',
        accountIndex: 1,
        walletCreatedAt: 3,
        walletSource: { kind: 'software' },
        networks: [
          {
            chain: { family: 'evm', id: 'eip155:42161', network: { kind: 'mainnet' } },
            addresses: [
              {
                value: derivedCredit.address,
                scheme: 'evm',
                privacy: 'transparent',
                preferredForReceive: true
              }
            ]
          }
        ]
      }
    ]
  }
  assert.equal(
    resolveGasStationDepositCreditAccount(splitFamilyCatalog, 'evm', 'eip155:42161'),
    null
  )
  assert.equal(resolveGasStationDepositGasCredit(splitFamilyCatalog, 'evm', 'eip155:42161'), null)
  assert.equal(
    gasStationPrimaryNeedsZecDepositCredit(splitFamilyCatalog, 'evm', 'eip155:42161'),
    true
  )
  assert.equal(gasStationPrimaryNeedsZecDepositCredit(mainCatalog, 'evm', 'eip155:42161'), false)
  const zcashAndEvmCatalog = {
    ...mainCatalog,
    accounts: [
      ...mainCatalog.accounts.slice(0, 2),
      {
        ...mainCatalog.accounts[2],
        networks: [
          {
            chain: {
              family: 'zcash',
              id: 'bip122:00040fe8ec8471911baa1db1266ea15d',
              network: { kind: 'mainnet' }
            },
            addresses: [
              {
                value: 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F',
                scheme: 'zcash-transparent-p2pkh',
                privacy: 'transparent',
                preferredForReceive: true
              }
            ]
          },
          ...mainCatalog.accounts[2].networks
        ]
      }
    ]
  }
  assert.deepEqual(
    resolveGasStationDepositGasCredit(zcashAndEvmCatalog, 'evm', 'eip155:42161'),
    creditAccount
  )
  assert.equal(resolveGasStationDepositGasCredit(zcashAndEvmCatalog, 'near', 'near:mainnet'), null)
  assert.equal(
    gasStationPrimaryNeedsZecDepositCredit(zcashAndEvmCatalog, 'near', 'near:mainnet'),
    true
  )
  assert.equal(
    gasStationPrimaryNeedsZecDepositCredit(zcashAndEvmCatalog, 'evm', 'eip155:42161'),
    false
  )
  const zecCredit = {
    chainFamily: 'zec',
    address: '03' + 'ab'.repeat(32)
  }
  const input = {
    network: 'mainnet',
    assetId: walletId,
    portfolio,
    catalog,
    target: { recipient, protocolId: `nep141:${contract}` },
    creditAccount,
    accountCatalog: mainCatalog
  }
  assert.deepEqual(resolveGasStationDepositPair(input), {
    origin: catalog[0],
    destination: catalog[1],
    recipient
  })
  assert.equal(resolveGasStationDepositPair({ ...input, network: 'testnet' }), null)
  assert.equal(
    resolveGasStationDepositPair({ ...input, assetId: `eip155:8453/erc20:${erc20}` }),
    null
  )
  assert.equal(
    resolveGasStationDepositPair({
      ...input,
      catalog: [catalog[0], { ...catalog[1], contractAddress: recipient }]
    }),
    null
  )
  assert.equal(
    resolveGasStationDepositPair({
      ...input,
      catalog: [catalog[0], { ...catalog[1], assetId: 'nep141:other.near' }]
    }),
    null
  )
  assert.equal(
    resolveGasStationDepositPair({
      ...input,
      catalog: [{ ...catalog[0], contractAddress: `0x${'cd'.repeat(20)}` }, catalog[1]]
    }),
    null
  )
  assert.equal(resolveGasStationDepositPair({ ...input, catalog: [...catalog, catalog[0]] }), null)
  const stalePortfolio = {
    ...portfolio,
    assets: [{ ...portfolio.assets[0], freshness: 'stale' }]
  }
  assert.equal(resolveGasStationDepositPair({ ...input, portfolio: stalePortfolio }), null)
  assert.deepEqual(
    resolveGasStationDepositPair({ ...input, portfolio: stalePortfolio, requireFresh: false }),
    {
      origin: catalog[0],
      destination: catalog[1],
      recipient
    }
  )
  await assert.rejects(
    fetchGasStationDepositQuote({ ...input, amount: '1000001', refundTo: erc20, viewer: null }),
    /unavailable/
  )
  const originalFetch = globalThis.fetch
  let sentBody
  globalThis.fetch = async (_url, init) => {
    sentBody = JSON.parse(init.body)
    return Response.json({
      quoteRequest: sentBody,
      quote: {
        amountIn: '500100',
        amountOut: '499772',
        minAmountOut: '497273',
        amountInFormatted: '0.5001',
        amountOutFormatted: '0.499772',
        depositAddress: '0x' + '56'.repeat(20),
        deadline: new Date(Date.now() + 60_000).toISOString()
      }
    })
  }
  try {
    const validQuoteInput = {
      ...input,
      amount: '500100',
      refundTo: '0x' + '34'.repeat(20),
      viewer: { chainFamily: 'evm', walletAddress: '0x' + '34'.repeat(20), signingMode: 'public' }
    }
    await assert.rejects(
      fetchGasStationDepositQuote({ ...validQuoteInput, accountCatalog: null }),
      /unavailable/
    )
    await assert.rejects(
      fetchGasStationDepositQuote({
        ...validQuoteInput,
        creditAccount: { ...creditAccount, address: validQuoteInput.refundTo }
      }),
      /unavailable/
    )
    await assert.rejects(
      fetchGasStationDepositQuote({
        ...validQuoteInput,
        accountCatalog: {
          ...mainCatalog,
          accounts: mainCatalog.accounts.filter(account => account.walletId !== 'main-wallet')
        }
      }),
      /unavailable/
    )
    await assert.rejects(
      fetchGasStationDepositQuote({
        ...validQuoteInput,
        accountCatalog: {
          ...mainCatalog,
          accounts: [
            ...mainCatalog.accounts.slice(0, 2),
            {
              ...mainCatalog.accounts[2],
              networks: [
                {
                  ...mainCatalog.accounts[2].networks[0],
                  chain: { family: 'evm', id: 'eip155:1', network: { kind: 'mainnet' } }
                }
              ]
            }
          ]
        }
      }),
      /unavailable/
    )
    assert.equal(sentBody, undefined)
    const quote = await fetchGasStationDepositQuote(validQuoteInput)
    assert.equal(quote.quoteStatus, 'success')
    await assert.rejects(
      fetchGasStationDepositQuote({
        ...validQuoteInput,
        refundTo: derivedCredit.address,
        creditAccount: derivedCredit,
        accountCatalog: splitFamilyCatalog,
        viewer: {
          chainFamily: 'evm',
          walletAddress: derivedCredit.address,
          signingMode: 'public'
        }
      }),
      /unavailable/
    )
    await assert.rejects(
      fetchGasStationDepositQuote({
        ...validQuoteInput,
        refundTo: derivedCredit.address,
        creditAccount: {
          chainFamily: 'zec',
          address: 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F'
        },
        accountCatalog: splitFamilyCatalog,
        viewer: {
          chainFamily: 'evm',
          walletAddress: derivedCredit.address,
          signingMode: 'public'
        }
      }),
      /unavailable/
    )
    const derivedQuote = await fetchGasStationDepositQuote({
      ...validQuoteInput,
      refundTo: derivedCredit.address,
      creditAccount: zecCredit,
      accountCatalog: splitFamilyCatalog,
      viewer: {
        chainFamily: 'evm',
        walletAddress: derivedCredit.address,
        signingMode: 'public'
      }
    })
    assert.equal(derivedQuote.quoteStatus, 'success')
    assert.equal(sentBody.gasDepositsChainFamily, 'zec')
    assert.equal(sentBody.gasDepositsAddress, zecCredit.address)
    assert.equal(sentBody.refundTo, derivedCredit.address)
    const staleQuote = await fetchGasStationDepositQuote({
      ...validQuoteInput,
      portfolio: stalePortfolio
    })
    assert.equal(staleQuote.quoteStatus, 'success')
    assert.equal(sentBody.gasDepositsChainFamily, 'evm')
    assert.equal(sentBody.gasDepositsAddress, creditAccount.address)
    assert.equal(sentBody.refundTo, '0x' + '34'.repeat(20))
    assert.equal(sentBody.user, '0x' + '34'.repeat(20))
    assert.equal(sentBody.recipient, recipient)
    const nearRefund = 'alice.near'
    const nearUsdt = {
      assetId: 'nep141:usdt.tether-token.near',
      blockchain: 'near',
      contractAddress: 'usdt.tether-token.near',
      symbol: 'USDT',
      decimals: 6,
      price: 1,
      priceUpdatedAt: new Date(0).toISOString()
    }
    const nearQuote = await fetchGasStationDepositQuote({
      network: 'mainnet',
      assetId: 'near:mainnet/nep141:usdt.tether-token.near',
      portfolio: {
        assets: [
          {
            asset: {
              id: 'near:mainnet/nep141:usdt.tether-token.near',
              chainId: 'near:mainnet',
              kind: 'token',
              namespace: 'nep141',
              reference: 'usdt.tether-token.near'
            },
            metadata: { decimals: 6 },
            freshness: 'fresh',
            balance: { availableRaw: '1000000', mainRaw: '1000000' }
          }
        ]
      },
      catalog: [nearUsdt, catalog[1]],
      target: { recipient, protocolId: `nep141:${contract}` },
      amount: '500100',
      refundTo: nearRefund,
      creditAccount: zecCredit,
      accountCatalog: zcashAndEvmCatalog,
      viewer: { chainFamily: 'near', walletAddress: nearRefund, signingMode: 'public' }
    })
    assert.equal(nearQuote.quoteStatus, 'success')
    assert.equal(sentBody.gasDepositsChainFamily, 'zec')
    assert.equal(sentBody.gasDepositsAddress, zecCredit.address)
    assert.equal(sentBody.refundTo, nearRefund)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Gas Station deposit matches native NEAR and wNEAR as separate wrap.near holdings', () => {
  const usdc = {
    assetId: `nep141:${contract}`,
    blockchain: 'near',
    contractAddress: contract,
    symbol: 'USDC',
    decimals: 6,
    price: 1,
    priceUpdatedAt: new Date(0).toISOString()
  }
  const wrapped = {
    assetId: 'nep141:wrap.near',
    blockchain: 'near',
    contractAddress: 'wrap.near',
    symbol: 'wNEAR',
    decimals: 24,
    price: 1,
    priceUpdatedAt: new Date(0).toISOString()
  }
  const usdt = {
    assetId: 'nep141:usdt.tether-token.near',
    blockchain: 'near',
    contractAddress: 'usdt.tether-token.near',
    symbol: 'USDT',
    decimals: 6,
    price: 1,
    priceUpdatedAt: new Date(0).toISOString()
  }
  const catalog = [wrapped, usdt, usdc]
  const expanded = withGasStationNativeNearDepositToken(catalog)
  assert.equal(expanded[0].symbol, 'NEAR')
  assert.equal(expanded[0].contractAddress, null)
  assert.equal(expanded[1], wrapped)
  const nativeAssetId = 'near:mainnet/slip44:397'
  const wrappedAssetId = 'near:mainnet/nep141:wrap.near'
  const usdtAssetId = 'near:mainnet/nep141:usdt.tether-token.near'
  const portfolio = {
    assets: [
      {
        asset: {
          id: nativeAssetId,
          chainId: 'near:mainnet',
          kind: 'native',
          namespace: 'slip44',
          reference: '397'
        },
        metadata: { decimals: 24, symbol: 'NEAR' },
        freshness: 'fresh',
        balance: { availableRaw: '1', mainRaw: '1' }
      },
      {
        asset: {
          id: wrappedAssetId,
          chainId: 'near:mainnet',
          kind: 'token',
          namespace: 'nep141',
          reference: 'wrap.near'
        },
        metadata: { decimals: 24, symbol: 'wNEAR' },
        freshness: 'fresh',
        balance: { availableRaw: '1', mainRaw: '1' }
      },
      {
        asset: {
          id: usdtAssetId,
          chainId: 'near:mainnet',
          kind: 'token',
          namespace: 'nep141',
          reference: 'usdt.tether-token.near'
        },
        metadata: { decimals: 6, symbol: 'USDT' },
        freshness: 'fresh',
        balance: { availableRaw: '1', mainRaw: '1' }
      }
    ]
  }
  const nativeOrigin = resolveGasStationDepositOrigin({
    assetId: nativeAssetId,
    network: 'mainnet',
    portfolio,
    catalog,
    requireFresh: false
  })
  const wrappedOrigin = resolveGasStationDepositOrigin({
    assetId: wrappedAssetId,
    network: 'mainnet',
    portfolio,
    catalog,
    requireFresh: false
  })
  const usdtOrigin = resolveGasStationDepositOrigin({
    assetId: usdtAssetId,
    network: 'mainnet',
    portfolio,
    catalog,
    requireFresh: false
  })
  assert.equal(nativeOrigin?.assetId, 'nep141:wrap.near')
  assert.equal(nativeOrigin?.contractAddress, null)
  assert.equal(nativeOrigin?.symbol, 'NEAR')
  assert.equal(wrappedOrigin, wrapped)
  assert.equal(usdtOrigin, usdt)
  assert.deepEqual(
    resolveGasStationDepositPair({
      assetId: nativeAssetId,
      network: 'mainnet',
      portfolio,
      catalog,
      target: { recipient, protocolId: `nep141:${contract}` },
      requireFresh: false
    }),
    {
      origin: nativeOrigin,
      destination: usdc,
      recipient
    }
  )
})

test('Gas Station deposit quote accepts Legacy and Shield ZEC sources', async () => {
  const zcashChainId = 'bip122:00040fe8ec8471911baa1db1266ea15d'
  const zecAssetId = `${zcashChainId}/slip44:133`
  const transparent = 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F'
  const shielded =
    'u1nvgt6yr35mhc9wdf4wckvl38476vqy96dx3cwkfdwy4jet9300l5v8l2yg27ql7w9qwm0lf8kncnj9nus4mgete06j3cu3mhrqvstg6swvdya6xgzwhh6a9xxdhxkavvvmztqeuaurjtqfk3dzetuzgnu0zjvmdpe8ehvj53sy6yhzxj'
  const usdc = {
    assetId: `nep141:${contract}`,
    blockchain: 'near',
    contractAddress: contract,
    symbol: 'USDC',
    decimals: 6
  }
  const zec = {
    assetId: 'nep141:zec.omft.near',
    blockchain: 'zec',
    symbol: 'ZEC',
    decimals: 8
  }
  const catalog = [zec, usdc].map(token => ({
    ...token,
    price: 1,
    priceUpdatedAt: new Date(0).toISOString()
  }))
  const portfolio = {
    assets: [
      {
        asset: {
          id: zecAssetId,
          chainId: zcashChainId,
          kind: 'native',
          namespace: 'slip44',
          reference: '133'
        },
        metadata: { decimals: 8 },
        freshness: 'fresh',
        balance: {
          availableRaw: '300000000',
          transparentRaw: '100000000',
          shieldedRaw: '200000000'
        }
      }
    ]
  }
  const accountCatalog = {
    mainKeyDomainId: 'main-wallet',
    accounts: [
      {
        walletId: 'main-wallet',
        accountId: 'main-0',
        accountIndex: 0,
        walletCreatedAt: 1,
        walletSource: { kind: 'software' },
        networks: [
          {
            chain: { family: 'zcash', id: zcashChainId, network: { kind: 'mainnet' } },
            addresses: [
              {
                value: transparent,
                scheme: 'zcash-transparent-p2pkh',
                privacy: 'transparent',
                preferredForReceive: false
              },
              {
                value: shielded,
                scheme: 'zcash-shielded-unified',
                privacy: 'shielded',
                preferredForReceive: true
              }
            ]
          },
          {
            chain: { family: 'evm', id: 'eip155:1', network: { kind: 'mainnet' } },
            addresses: [
              {
                value: '0x' + '12'.repeat(20),
                scheme: 'evm',
                privacy: 'transparent',
                preferredForReceive: true
              }
            ]
          }
        ]
      }
    ]
  }
  const input = {
    network: 'mainnet',
    assetId: zecAssetId,
    portfolio,
    catalog,
    target: { recipient, protocolId: `nep141:${contract}` },
    accountCatalog
  }
  assert.deepEqual(resolveGasStationDepositPair(input), {
    origin: catalog[0],
    destination: catalog[1],
    recipient
  })
  assert.equal(
    resolveGasStationDepositZcashRefund(accountCatalog.accounts[0], 'mainnet', 'transparent'),
    transparent
  )
  assert.equal(
    resolveGasStationDepositZcashRefund(accountCatalog.accounts[0], 'mainnet', 'shielded'),
    shielded
  )
  assert.equal(resolveGasStationDepositCreditAccount(accountCatalog, 'evm', zcashChainId), null)
  assert.deepEqual(resolveGasStationDepositGasCredit(accountCatalog, 'zcash', zcashChainId), {
    chainFamily: 'evm',
    address: '0x' + '12'.repeat(20)
  })
  const zcashOnlyCatalog = {
    ...accountCatalog,
    accounts: [
      {
        ...accountCatalog.accounts[0],
        networks: accountCatalog.accounts[0].networks.filter(
          network => network.chain.family === 'zcash'
        )
      }
    ]
  }
  const zecCredit = { chainFamily: 'zec', address: '03' + 'ab'.repeat(32) }
  assert.equal(resolveGasStationDepositGasCredit(zcashOnlyCatalog, 'zcash', zcashChainId), null)
  assert.equal(
    gasStationPrimaryNeedsZecDepositCredit(zcashOnlyCatalog, 'zcash', zcashChainId),
    true
  )
  const originalFetch = globalThis.fetch
  let sentBody
  globalThis.fetch = async (_url, init) => {
    sentBody = JSON.parse(init.body)
    return Response.json({
      quoteRequest: sentBody,
      quote: {
        amountIn: sentBody.amount,
        amountOut: '499772',
        minAmountOut: '497273',
        amountInFormatted: '1',
        amountOutFormatted: '0.499772',
        depositAddress: transparent,
        deadline: new Date(Date.now() + 60_000).toISOString()
      }
    })
  }
  try {
    const quote = await fetchGasStationDepositQuote({
      ...input,
      amount: '100000000',
      availableRaw: '100000000',
      refundTo: transparent,
      creditAccount: { chainFamily: 'evm', address: '0x' + '12'.repeat(20) },
      viewer: { chainFamily: 'zcash', walletAddress: transparent, signingMode: 'transparent' }
    })
    assert.equal(quote.quoteStatus, 'success')
    assert.equal(sentBody.originAsset, 'nep141:zec.omft.near')
    assert.equal(sentBody.refundTo, transparent)
    assert.equal(sentBody.gasDepositsChainFamily, 'evm')
    assert.equal(sentBody.gasDepositsAddress, '0x' + '12'.repeat(20))
    assert.equal(sentBody.user, transparent)
    const derived = 't1Hxw6JqWMnhDK5jRCieg5bFHM2qt7UtQvu'
    const shieldedQuote = await fetchGasStationDepositQuote({
      ...input,
      amount: '200000000',
      availableRaw: '200000000',
      refundTo: shielded,
      creditAccount: { chainFamily: 'evm', address: '0x' + '12'.repeat(20) },
      viewer: { chainFamily: 'zcash', walletAddress: derived, signingMode: 'derived' }
    })
    assert.equal(shieldedQuote.quoteStatus, 'success')
    assert.equal(sentBody.refundTo, shielded)
    assert.equal(sentBody.user, derived)
    const zcashOnlyQuote = await fetchGasStationDepositQuote({
      ...input,
      amount: '100000000',
      availableRaw: '100000000',
      refundTo: transparent,
      creditAccount: zecCredit,
      accountCatalog: zcashOnlyCatalog,
      viewer: { chainFamily: 'zcash', walletAddress: transparent, signingMode: 'transparent' }
    })
    assert.equal(zcashOnlyQuote.quoteStatus, 'success')
    assert.equal(sentBody.gasDepositsChainFamily, 'zec')
    assert.equal(sentBody.gasDepositsAddress, zecCredit.address)
    assert.equal(sentBody.refundTo, transparent)
    await assert.rejects(
      fetchGasStationDepositQuote({
        ...input,
        amount: '200000000',
        availableRaw: '200000000',
        refundTo: shielded,
        creditAccount: { chainFamily: 'evm', address: '0x' + '12'.repeat(20) },
        viewer: { chainFamily: 'zcash', walletAddress: shielded, signingMode: 'derived' }
      }),
      /unavailable/
    )
    await assert.rejects(
      fetchGasStationDepositQuote({
        ...input,
        amount: '200000000',
        availableRaw: '100000000',
        refundTo: transparent,
        creditAccount: { chainFamily: 'evm', address: '0x' + '12'.repeat(20) },
        viewer: { chainFamily: 'zcash', walletAddress: transparent, signingMode: 'transparent' }
      }),
      /unavailable/
    )
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('Gas Station NEAR withdrawal drops the same-key implicit receive address', () => {
  const named = 'alice.near'
  const implicit = 'ab'.repeat(32)
  const bound = 'cd'.repeat(32)
  assert.deepEqual(
    selectGasStationWithdrawAddresses('near', [
      { value: named, privacy: 'transparent', preferredForReceive: true },
      { value: implicit, privacy: 'transparent', preferredForReceive: false }
    ]),
    [named]
  )
  assert.deepEqual(
    selectGasStationWithdrawAddresses('near', [
      { value: bound, privacy: 'transparent', preferredForReceive: true },
      { value: implicit, privacy: 'transparent', preferredForReceive: false }
    ]),
    [bound]
  )
  assert.deepEqual(
    selectGasStationWithdrawAddresses('near', [
      { value: implicit, privacy: 'transparent', preferredForReceive: true }
    ]),
    [implicit]
  )
  assert.deepEqual(
    selectGasStationWithdrawAddresses('evm', [
      { value: '0x' + 'ab'.repeat(20), privacy: 'transparent' }
    ]),
    ['0x' + 'ab'.repeat(20)]
  )
})

test('Gas Station withdrawal quote matches NEAR USDC to the selected destination asset', async () => {
  const usdc = {
    assetId: `nep141:${contract}`,
    blockchain: 'near',
    contractAddress: contract,
    symbol: 'USDC',
    decimals: 6
  }
  const bnbUsdt = '0x' + '55'.repeat(20)
  const destination = {
    assetId: 'nep141:bsc-usdt.omft.near',
    blockchain: 'bsc',
    contractAddress: bnbUsdt,
    symbol: 'USDT',
    decimals: 18
  }
  const catalog = [usdc, destination].map(token => ({
    ...token,
    price: 1,
    priceUpdatedAt: new Date(0).toISOString()
  }))
  const chain = {
    ...nearChain,
    chain: 'bnb',
    chain_family: 'evm',
    chain_id: 56,
    tokens: [
      {
        chain: 'bnb',
        symbol: 'USDT',
        contract: bnbUsdt,
        decimals: 18,
        deposit_enabled: true,
        withdraw_enabled: true
      }
    ]
  }
  const input = {
    network: 'mainnet',
    catalog,
    origin: { recipient, protocolId: `nep141:${contract}` },
    chain,
    token: 'USDT',
    recipient: '0x' + 'ab'.repeat(20)
  }
  assert.equal(gasStationWithdrawAmountRaw('10.5'), '10500000')
  assert.equal(gasStationWithdrawAmountRaw('0'), null)
  assert.equal(gasStationWithdrawAmountRaw('01'), null)
  assert.equal(gasStationWithdrawAmountRaw('1.'), null)
  assert.deepEqual(resolveGasStationWithdrawPair(input), {
    origin: catalog[0],
    destination: catalog[1],
    refundTo: recipient,
    recipient: input.recipient
  })
  assert.equal(resolveGasStationWithdrawPair({ ...input, network: 'testnet' }), null)
  assert.equal(
    resolveGasStationWithdrawPair({
      ...input,
      catalog: [catalog[0], { ...catalog[1], contractAddress: '0x' + '66'.repeat(20) }]
    }),
    null
  )
  assert.equal(
    resolveGasStationWithdrawPair({
      ...input,
      catalog: [catalog[0], { ...catalog[1], symbol: 'USDC' }]
    })?.destination.assetId,
    destination.assetId
  )
  assert.equal(resolveGasStationWithdrawPair({ ...input, catalog: [...catalog, catalog[1]] }), null)
  await assert.rejects(
    fetchGasStationWithdrawQuote({ ...input, amount: '0', recipient: input.recipient }),
    /unavailable/
  )
})

test('Gas Station withdrawal lists chain stablecoins and bindable catalog tokens', () => {
  const dai = {
    assetId: 'nep141:eth-dai.omft.near',
    blockchain: 'eth',
    contractAddress: '0x' + 'da'.repeat(20),
    symbol: 'DAI',
    decimals: 18,
    price: 1,
    priceUpdatedAt: new Date(0).toISOString()
  }
  const ethUsdc = {
    assetId: 'nep141:eth-usdc.omft.near',
    blockchain: 'eth',
    contractAddress: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48',
    symbol: 'USDC',
    decimals: 6,
    price: 1,
    priceUpdatedAt: new Date(0).toISOString()
  }
  const btc = {
    assetId: 'nep141:btc.omft.near',
    blockchain: 'btc',
    symbol: 'BTC',
    decimals: 8,
    price: 1,
    priceUpdatedAt: new Date(0).toISOString()
  }
  const deprecated = {
    assetId: 'nep245:v2_1.omni.hot.tg:56_11111111111111111111',
    blockchain: 'bsc',
    symbol: 'BNB(DEPRECATED)',
    decimals: 18,
    price: 1,
    priceUpdatedAt: new Date(0).toISOString()
  }
  const chain = {
    ...nearChain,
    chain: 'eth',
    chain_family: 'evm',
    chain_id: 1,
    tokens: [
      {
        chain: 'eth',
        symbol: 'USDC',
        contract: ethUsdc.contractAddress,
        decimals: 6,
        deposit_enabled: false,
        withdraw_enabled: true
      }
    ]
  }
  const solUsdc = {
    assetId: 'nep141:sol-usdc.omft.near',
    blockchain: 'sol',
    contractAddress: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    symbol: 'USDC',
    decimals: 6,
    price: 1,
    priceUpdatedAt: new Date(0).toISOString()
  }
  for (const alias of ['sol', 'Solana']) {
    assert.equal(resolveGasStationWithdrawFamily(alias, 'mainnet'), null)
  }
  const sol = {
    assetId: 'nep141:sol.omft.near',
    blockchain: 'sol',
    symbol: 'SOL',
    decimals: 9,
    price: 1,
    priceUpdatedAt: new Date(0).toISOString()
  }
  const catalog = [dai, ethUsdc, solUsdc, sol, btc, deprecated]
  const pair = {
    network: 'mainnet',
    catalog: [
      { ...ethUsdc, assetId: `nep141:${contract}`, blockchain: 'near', contractAddress: contract },
      ...catalog
    ],
    origin: { recipient, protocolId: `nep141:${contract}` },
    assetId: dai.assetId,
    recipient: '0x' + 'ab'.repeat(20)
  }
  assert.equal(resolveGasStationWithdrawPair(pair)?.destination.assetId, dai.assetId)
  assert.equal(resolveGasStationWithdrawPair({ ...pair, chain, token: 'USDC' }), null)
  assert.equal(
    resolveGasStationWithdrawPair({
      ...pair,
      assetId: sol.assetId,
      recipient: '11111111111111111111111111111111'
    }),
    null
  )
  const mixed = listGasStationWithdrawAssets({
    chains: [
      chain,
      {
        ...nearChain,
        chain: 'sol',
        chain_family: 'solana',
        chain_id: 0,
        tokens: [
          {
            chain: 'sol',
            symbol: 'USDC',
            contract: solUsdc.contractAddress,
            decimals: 6,
            deposit_enabled: true,
            withdraw_enabled: true
          }
        ]
      }
    ],
    catalog,
    network: 'mainnet'
  })
  assert.deepEqual(
    mixed.map(asset => asset.key),
    ['stable:eth:USDC', 'asset:nep141:eth-dai.omft.near']
  )
  const families = boundGasStationWithdrawFamilies([
    { chain_family: 'evm', bound: true },
    { chain_family: 'solana', bound: true },
    { chain_family: 'near', bound: false }
  ])
  assert.deepEqual(families, ['evm'])
  assert.deepEqual(filterGasStationWithdrawAssetsByBoundFamilies(mixed, families), mixed)
  assert.deepEqual(
    filterGasStationWithdrawAssetsByBoundFamilies(mixed, []).map(asset => asset.key),
    ['asset:nep141:eth-dai.omft.near']
  )
  assert.deepEqual(
    filterGasStationWithdrawAssetsForAccount(mixed, false).map(asset => asset.key),
    ['asset:nep141:eth-dai.omft.near']
  )
  assert.deepEqual(
    filterGasStationWithdrawAssetsForAccount(mixed, true).map(asset => asset.key),
    mixed.map(asset => asset.key)
  )
  assert.deepEqual(
    boundGasStationWithdrawAddresses(
      [
        { chain_family: 'evm', address: '0x' + 'ab'.repeat(20), bound: true },
        { chain_family: 'evm', address: '0x' + 'cd'.repeat(20), bound: false },
        { chain_family: 'solana', address: '11111111111111111111111111111111', bound: true }
      ],
      'evm'
    ),
    ['0x' + 'ab'.repeat(20)]
  )
  assert.equal(isGasStationWithdrawRecipient('evm', '0x' + 'ab'.repeat(20)), true)
  assert.equal(isGasStationWithdrawRecipient('evm', '0x123'), false)
  assert.equal(
    normalizeGasStationWithdrawRecipient('evm', '0x' + 'AB'.repeat(20)),
    '0x' + 'ab'.repeat(20)
  )
  assert.equal(isGasStationWithdrawRecipient('near', 'alice.near'), true)
  assert.equal(isGasStationWithdrawRecipient('solana', 'not a solana address'), false)
  const daiAsset = mixed.find(asset => asset.key === 'asset:nep141:eth-dai.omft.near')
  const ethUsdcAsset = mixed.find(asset => asset.key === 'stable:eth:USDC')
  const evmAccount = {
    networks: [
      {
        chain: { id: 'eip155:1' },
        addresses: [{ value: '0x' + 'ab'.repeat(20), privacy: 'transparent' }]
      }
    ]
  }
  assert.equal(
    defaultGasStationWithdrawRecipient({
      account: evmAccount,
      asset: daiAsset,
      network: 'mainnet',
      boundAddresses: []
    }),
    '0x' + 'ab'.repeat(20)
  )
  assert.equal(
    defaultGasStationWithdrawRecipient({
      account: { networks: [] },
      asset: ethUsdcAsset,
      network: 'mainnet',
      boundAddresses: [pair.recipient]
    }),
    ''
  )
  assert.equal(
    defaultGasStationWithdrawRecipient({
      account: evmAccount,
      asset: ethUsdcAsset,
      network: 'mainnet',
      boundAddresses: ['0x' + 'ab'.repeat(20)]
    }),
    '0x' + 'ab'.repeat(20)
  )
  assert.equal(
    defaultGasStationWithdrawRecipient({
      account: evmAccount,
      asset: ethUsdcAsset,
      network: 'mainnet',
      boundAddresses: []
    }),
    ''
  )
})

test('Gas Station send refuses changed scope, unsupported memo and stale quotes before preparing', async () => {
  let prepared = 0
  const client = {
    prepare: async () => {
      prepared++
      throw new Error('unexpected prepare')
    },
    reject: async () => {}
  }
  const address = '0x' + 'ab'.repeat(20)
  const assetId = `eip155:1/erc20:${address}`
  const origin = {
    assetId: 'nep141:eth-usdc.omft.near',
    blockchain: 'eth',
    contractAddress: address,
    decimals: 6
  }
  const destination = {
    assetId: `nep141:${contract}`,
    blockchain: 'near',
    contractAddress: contract,
    decimals: 6
  }
  const asset = {
    asset: {
      id: assetId,
      chainId: 'eip155:1',
      kind: 'token',
      namespace: 'erc20',
      reference: address
    },
    metadata: { decimals: 6 },
    freshness: 'fresh',
    balance: { availableRaw: '1000000' }
  }
  const portfolio = { scope: { keyDomainId: 'wallet-1', accountId: 'account-1' }, assets: [asset] }
  const source = {
    family: 'evm',
    sourceAssetId: origin.assetId,
    asset,
    chain: { chain: { id: 'eip155:1' } },
    refundAddress: address
  }
  const quote = {
    quoteStatus: 'success',
    quoteSuccessResult: {
      quote: {
        amountIn: '10',
        amountOut: '10',
        minAmountOut: '9',
        depositAddress: address,
        deadline: new Date(Date.now() + 60_000).toISOString()
      }
    }
  }
  const context = {
    network: 'mainnet',
    walletId: 'wallet-1',
    accountId: 'account-1',
    portfolio,
    catalog: [origin, destination],
    target: { recipient, protocolId: `nep141:${contract}` },
    boundRefundAddress: address,
    isActive: () => true
  }
  const input = { context, source, assetId, amountRaw: '10', quote }
  await assert.rejects(
    prepareGasStationDepositSend(
      { ...input, context: { ...context, accountId: 'another' } },
      client
    ),
    /account/
  )
  await assert.rejects(
    prepareGasStationDepositSend(
      {
        ...input,
        quote: {
          ...quote,
          quoteSuccessResult: { quote: { ...quote.quoteSuccessResult.quote, depositMemo: 'memo' } }
        }
      },
      client
    ),
    /quote/
  )
  await assert.rejects(
    prepareGasStationDepositSend(
      {
        ...input,
        quote: {
          ...quote,
          quoteSuccessResult: {
            quote: { ...quote.quoteSuccessResult.quote, deadline: new Date(0).toISOString() }
          }
        }
      },
      client
    ),
    /quote/
  )
  assert.equal(prepared, 0)
  const staleAsset = { ...asset, freshness: 'stale' }
  await assert.rejects(
    prepareGasStationDepositSend(
      {
        ...input,
        source: { ...source, asset: staleAsset },
        context: { ...context, portfolio: { ...portfolio, assets: [staleAsset] } }
      },
      client
    ),
    /unexpected prepare/
  )
  assert.equal(prepared, 1)
})

test('Gas Station ZEC send refuses changed scope, memo, expired quotes and unpaid fees', async () => {
  const zcashChainId = 'bip122:00040fe8ec8471911baa1db1266ea15d'
  const zecAssetId = `${zcashChainId}/slip44:133`
  const transparent = 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F'
  const shielded =
    'u1nvgt6yr35mhc9wdf4wckvl38476vqy96dx3cwkfdwy4jet9300l5v8l2yg27ql7w9qwm0lf8kncnj9nus4mgete06j3cu3mhrqvstg6swvdya6xgzwhh6a9xxdhxkavvvmztqeuaurjtqfk3dzetuzgnu0zjvmdpe8ehvj53sy6yhzxj'
  const usdc = {
    assetId: `nep141:${contract}`,
    blockchain: 'near',
    contractAddress: contract,
    symbol: 'USDC',
    decimals: 6
  }
  const zec = {
    assetId: 'nep141:zec.omft.near',
    blockchain: 'zec',
    symbol: 'ZEC',
    decimals: 8
  }
  const catalog = [zec, usdc]
  const asset = {
    asset: {
      id: zecAssetId,
      chainId: zcashChainId,
      kind: 'native',
      namespace: 'slip44',
      reference: '133'
    },
    metadata: { decimals: 8, symbol: 'ZEC' },
    freshness: 'stale',
    balance: {
      availableRaw: '300000000',
      transparentRaw: '100000000',
      shieldedRaw: '200000000'
    }
  }
  const portfolio = {
    scope: { keyDomainId: 'wallet-1', accountId: 'account-1' },
    assets: [asset],
    chains: [{ chain: { id: zcashChainId, family: 'zcash' } }]
  }
  const source = resolveGasStationZcashDepositSource({
    assetId: zecAssetId,
    network: 'mainnet',
    portfolio,
    catalog,
    fundingSource: 'transparent',
    refundAddress: transparent,
    viewerAddress: transparent,
    availableRaw: '100000000'
  })
  assert.equal(source?.refundAddress, transparent)
  assert.equal(source?.fundingSource, 'transparent')
  assert.equal(
    resolveGasStationZcashDepositSource({
      assetId: zecAssetId,
      network: 'mainnet',
      portfolio,
      catalog,
      fundingSource: 'shielded',
      refundAddress: shielded,
      viewerAddress: 't1Hxw6JqWMnhDK5jRCieg5bFHM2qt7UtQvu',
      availableRaw: '200000000'
    })?.refundAddress,
    shielded
  )
  assert.equal(
    resolveGasStationZcashDepositSource({
      assetId: zecAssetId,
      network: 'mainnet',
      portfolio,
      catalog,
      fundingSource: 'transparent',
      refundAddress: shielded,
      viewerAddress: transparent,
      availableRaw: '100000000'
    }),
    null
  )
  const quote = {
    quoteStatus: 'success',
    quoteSuccessResult: {
      quote: {
        amountIn: '100000000',
        amountOut: '499772',
        minAmountOut: '497273',
        depositAddress: transparent,
        deadline: new Date(Date.now() + 60_000).toISOString()
      }
    }
  }
  const context = {
    network: 'mainnet',
    walletId: 'wallet-1',
    accountId: 'account-1',
    portfolio,
    catalog,
    target: { recipient, protocolId: `nep141:${contract}` },
    boundRefundAddress: transparent,
    isActive: () => true,
    feeTier: 'standard'
  }
  const input = {
    context,
    source,
    assetId: zecAssetId,
    amountRaw: '100000000',
    quote
  }
  let estimated = 0
  const zcash = {
    estimateMaximum: async () => ({ maxAmountZats: '99990000', feeZats: '10000' }),
    estimateDeposit: async () => {
      estimated++
      return {
        feeZats: '10000',
        marginalFeeZats: '5000',
        feeQuote: { id: 'fee-1', expiresAt: Date.now() + 60_000, standardMarginalFeeZats: 5000 }
      }
    }
  }
  await assert.rejects(
    prepareGasStationDepositSend(
      { ...input, context: { ...context, accountId: 'another' } },
      undefined,
      zcash
    ),
    /account/
  )
  await assert.rejects(
    prepareGasStationDepositSend(
      {
        ...input,
        quote: {
          ...quote,
          quoteSuccessResult: { quote: { ...quote.quoteSuccessResult.quote, depositMemo: 'memo' } }
        }
      },
      undefined,
      zcash
    ),
    /quote/
  )
  await assert.rejects(
    prepareGasStationDepositSend(
      {
        ...input,
        quote: {
          ...quote,
          quoteSuccessResult: {
            quote: { ...quote.quoteSuccessResult.quote, deadline: new Date(0).toISOString() }
          }
        }
      },
      undefined,
      zcash
    ),
    /quote/
  )
  await assert.rejects(
    prepareGasStationDepositSend(input, undefined, {
      estimateMaximum: async () => ({ maxAmountZats: '99990000', feeZats: '10000' }),
      estimateDeposit: async () => {
        estimated++
        return {
          feeZats: '10000',
          marginalFeeZats: '5000',
          feeQuote: { id: 'fee-1', expiresAt: Date.now() + 60_000, standardMarginalFeeZats: 5000 }
        }
      }
    }),
    /Insufficient/
  )
  assert.equal(estimated, 0)
  const prepared = await prepareGasStationDepositSend(
    {
      ...input,
      amountRaw: '90000000',
      quote: {
        ...quote,
        quoteSuccessResult: { quote: { ...quote.quoteSuccessResult.quote, amountIn: '90000000' } }
      }
    },
    undefined,
    zcash
  )
  assert.equal(prepared.family, 'zcash')
  assert.equal(prepared.quoteBinding.provider, 'near-intents')
  assert.equal(prepared.quoteBinding.userAction, 'gas-station-deposit')
  assert.equal(prepared.quoteBinding.quoteHandle, undefined)
  assert.equal(prepared.quoteBinding.depositAddress, quote.quoteSuccessResult.quote.depositAddress)
  assert.equal(prepared.quoteBinding.refundTo, transparent)
  assert.equal(prepared.quoteBinding.fundingSource, 'transparent')
  assert.equal(
    prepared.quoteBinding.oneClickOrder?.depositAddress,
    prepared.quoteBinding.depositAddress
  )
  assert.equal(prepared.quoteBinding.oneClickOrder?.viewer?.signingMode, 'transparent')
  assert.equal(Number.isSafeInteger(prepared.quoteBinding.deadline), true)

  let active = true
  const reviewed = await prepareGasStationDepositSend(
    { ...prepared.request, context: { ...context, isActive: () => active } },
    undefined,
    zcash
  )
  await assert.rejects(
    approveGasStationDepositSend(reviewed, undefined, {
      estimateDeposit: async () => {
        active = false
        return zcash.estimateDeposit()
      },
      submit: async () => assert.fail('Approval must stop when the account changes'),
      sendTransaction: async () => assert.fail('The stale transaction must not be sent')
    }),
    /account or source has changed/
  )
})

test('Gas Station deposit report sends only the 1Click deposit address', async () => {
  const bodies = []
  const client = new GasStationApi({
    baseUrl: origin,
    tokenProvider: () => 'abc',
    fetch: async (_input, options) => {
      bodies.push(JSON.parse(options.body))
      return new Response(
        JSON.stringify({ code: 0, data: { id: 'deposit-1', status: 'REPORTED' } }),
        { status: 200 }
      )
    }
  })
  await client.reportDeposit({ deposit_address: '0x' + 'ab'.repeat(20) })
  assert.deepEqual(bodies, [{ deposit_address: '0x' + 'ab'.repeat(20) }])
  assert.throws(
    () =>
      client.reportDeposit({ deposit_address: '0x' + 'ab'.repeat(20), correlation_id: 'extra' }),
    /Invalid deposit request/
  )
  assert.equal(bodies.length, 1)
})

test('Gas Station decodes documented balance and preserves decimal strings', async () => {
  const client = new GasStationApi({
    baseUrl: origin,
    tokenProvider: () => 'abc',
    fetch: async () => new Response(JSON.stringify({ code: 0, data: balance }), { status: 200 })
  })
  assert.deepEqual(await client.balance(), balance)
})

test('Gas Station uses documented paths and repeated address query parameters', async () => {
  const calls = []
  const client = new GasStationApi({
    baseUrl: origin,
    tokenProvider: () => 'abc',
    fetch: async (input, options) => {
      calls.push({ url: new URL(input), options })
      const path = new URL(input).pathname
      const data =
        path === '/v1/account/bindings'
          ? { supported_families: [], items: [] }
          : path === '/v1/gas-station/history'
            ? {
                list: [
                  {
                    id: 1,
                    type: 'deposit',
                    ref_id: 1,
                    direction: 'in',
                    status: 'CREDITED',
                    chain: 'near',
                    symbol: 'USDC',
                    origin_chain: 'near',
                    origin_symbol: 'USDC',
                    asset: '17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1',
                    amount: '499879',
                    amount_usd: '0.499879',
                    counterparty: '0x44B972B6c5e70718936ad27B955a12e54aABbac2',
                    tx_hash: 'HSnNd22SKr1sgbDebgopSVGuiPtoxSBqg5HhGqpBo7GA',
                    error: '',
                    created_at: 1797591319000,
                    updated_at: 1797591367000
                  },
                  {
                    id: 'history-2',
                    type: 'gas_request',
                    ref_id: null,
                    direction: 'out',
                    status: 'PENDING',
                    chain: null,
                    symbol: null,
                    asset: null,
                    amount: '100',
                    amount_usd: '1.5',
                    counterparty: null,
                    tx_hash: null,
                    error: null,
                    created_at: 1760000000000,
                    updated_at: 1760000000000
                  }
                ],
                page_size: 20,
                page_number: 1,
                has_next_page: false
              }
            : { id: 'request-1', status: 'PENDING' }
      return new Response(JSON.stringify({ code: 0, data }), { status: 200 })
    }
  })
  const zecAddress = '02' + 'ab'.repeat(32)
  await client.bindings(['evm:0xabc', 'solana:abc', `zec:${zecAddress}`])
  assert.equal(calls[0].url.pathname, '/v1/account/bindings')
  assert.deepEqual(calls[0].url.searchParams.getAll('address'), [
    'evm:0xabc',
    'solana:abc',
    `zec:${zecAddress}`
  ])
  assert.throws(
    () => client.bindings(['zec:t1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F']),
    /Invalid binding addresses/
  )
  const history = await client.history({ type: 'withdraw', page_number: 1, page_size: 20 })
  assert.equal(history.list[0].id, 1)
  assert.equal(history.list[0].ref_id, 1)
  assert.equal(history.list[0].amount_usd, '0.499879')
  assert.equal(history.list[0].origin_chain, 'near')
  assert.equal(history.list[0].origin_symbol, 'USDC')
  assert.equal(history.list[0].error, '')
  assert.equal(calls[1].url.searchParams.get('page_number'), '1')
  await client.createGasRequest({
    idempotency_key: 'key-1',
    chain: 'eth',
    recipient: '0x123',
    amount: '1000',
    time: 1760000000000,
    signature: 'A'.repeat(86) + '=='
  })
  assert.equal(calls[2].url.pathname, '/v1/gas-station/gas-requests')
  assert.deepEqual(JSON.parse(calls[2].options.body), {
    idempotency_key: 'key-1',
    chain: 'eth',
    recipient: '0x123',
    amount: '1000',
    time: 1760000000000,
    signature: 'A'.repeat(86) + '=='
  })
  assert.throws(
    () =>
      client.createGasRequest({
        idempotency_key: 'key-1',
        chain: 'eth',
        recipient: '0x123',
        amount: '1000'
      }),
    /Missing Gas Station parameter|Invalid timestamp/
  )
})

test('Gas Station merge requests validate proofs and history accepts merge records', async () => {
  const calls = []
  const client = new GasStationApi({
    baseUrl: origin,
    tokenProvider: () => 'abc',
    fetch: async (input, options) => {
      calls.push({ url: new URL(input), options })
      const path = new URL(input).pathname
      const data =
        path === '/v1/gas-station/history'
          ? {
              list: [
                {
                  id: 9,
                  type: 'merge_in',
                  ref_id: 3,
                  direction: 'in',
                  status: 'DONE',
                  chain: null,
                  symbol: null,
                  asset: null,
                  amount: '0',
                  amount_usd: '1.25',
                  counterparty: null,
                  tx_hash: null,
                  error: null,
                  created_at: 1760000000000,
                  updated_at: 1760000000000
                }
              ],
              page_size: 20,
              page_number: 1,
              has_next_page: false
            }
          : path === '/v1/gas-station/merges'
            ? { id: 3, status: 'PENDING' }
            : {
                id: 3,
                status: 'DONE',
                error: null,
                total_usd: '1.25',
                sources: [
                  { chain_family: 'evm', address: '0x' + 'ab'.repeat(20), amount_usd: '1.25' }
                ]
              }
      return new Response(JSON.stringify({ code: 0, data }), { status: 200 })
    }
  })
  const created = await client.createMerge({
    idempotency_key: 'merge-1',
    time: 1760000000000,
    target: { family: 'zec', address: '02' + 'ab'.repeat(32), signature: 'A'.repeat(86) + '==' },
    sources: [{ family: 'evm', address: '0x' + 'ab'.repeat(20), signature: '0x' + '11'.repeat(65) }]
  })
  assert.equal(created.id, '3')
  assert.equal(calls[0].url.pathname, '/v1/gas-station/merges')
  const detail = await client.merge('3')
  assert.equal(detail.status, 'DONE')
  assert.equal(detail.total_usd, '1.25')
  const history = await client.history()
  assert.equal(history.list[0].type, 'merge_in')
  assert.throws(
    () =>
      client.createMerge({
        idempotency_key: 'merge-1',
        time: 1760000000000,
        target: {
          family: 'zec',
          address: '02' + 'ab'.repeat(32),
          signature: 'A'.repeat(86) + '=='
        },
        sources: []
      }),
    /Invalid merge request/
  )
})

test('Gas Station accepts numeric withdrawal submission IDs for detail polling', async () => {
  const calls = []
  const client = new GasStationApi({
    baseUrl: origin,
    tokenProvider: () => 'abc',
    fetch: async url => {
      calls.push(new URL(url).pathname)
      return new Response(JSON.stringify({ code: 0, data: { id: 1, status: 'PENDING' } }), {
        status: 200
      })
    }
  })
  const created = await client.createWithdrawal({
    idempotency_key: 'key-1',
    chain: 'eth',
    token: 'USDC',
    recipient: '0x' + 'ab'.repeat(20),
    amount: '10.5',
    time: Date.now(),
    signature: 'test-signature'
  })
  assert.deepEqual(created, { id: '1', status: 'PENDING' })
  assert.deepEqual(calls, ['/v1/gas-station/withdrawals'])
  const bodies = []
  const assetClient = new GasStationApi({
    baseUrl: origin,
    tokenProvider: () => 'abc',
    fetch: async (_url, options) => {
      bodies.push(JSON.parse(String(options.body)))
      return new Response(JSON.stringify({ code: 0, data: { id: 2, status: 'PENDING' } }), {
        status: 200
      })
    }
  })
  await assetClient.createWithdrawal({
    idempotency_key: 'key-asset',
    asset_id: 'nep141:eth-dai.omft.near',
    recipient: '0x' + 'ab'.repeat(20),
    amount: '10.5',
    time: Date.now(),
    signature: 'test-signature'
  })
  assert.deepEqual(bodies[0], {
    idempotency_key: 'key-asset',
    asset_id: 'nep141:eth-dai.omft.near',
    recipient: '0x' + 'ab'.repeat(20),
    amount: '10.5',
    time: bodies[0].time,
    signature: 'test-signature'
  })
  assert.throws(
    () =>
      assetClient.createWithdrawal({
        idempotency_key: 'key-mixed',
        chain: 'eth',
        token: 'USDC',
        asset_id: 'nep141:eth-dai.omft.near',
        recipient: '0x' + 'ab'.repeat(20),
        amount: '10.5',
        time: Date.now(),
        signature: 'test-signature'
      }),
    /Invalid withdrawal request|Invalid token/
  )
})

test('Gas Station refuses incompatible retry inputs before sending', async () => {
  let requests = 0
  const client = new GasStationApi({
    baseUrl: origin,
    tokenProvider: () => 'abc',
    fetch: async () => {
      requests++
      throw new Error('unexpected request')
    }
  })
  assert.throws(
    () =>
      client.createWithdrawal({
        idempotency_key: 'a',
        chain: 'eth',
        token: 'USDC',
        recipient: '0x123',
        amount: '1.1234567',
        time: Date.now(),
        signature: 'abc'
      }),
    /Invalid withdrawal amount/
  )
  assert.equal(requests, 0)
})
test('Gas Station bind and withdraw accept paired signer fields for imported EVM accounts', async () => {
  const bodies = []
  const client = new GasStationApi({
    baseUrl: origin,
    tokenProvider: () => 'abc',
    fetch: async (url, options) => {
      bodies.push(JSON.parse(String(options.body)))
      const path = new URL(url).pathname
      return new Response(
        JSON.stringify({
          code: 0,
          data:
            path === '/v1/account/bindings'
              ? { bound: [{ chain_family: 'evm', address: '0x' + 'ab'.repeat(20) }] }
              : { id: 1, status: 'PENDING' }
        }),
        { status: 200 }
      )
    }
  })
  const address = '0x' + 'ab'.repeat(20)
  await client.bind({
    time: Date.now(),
    base_signature: '0x' + 'cd'.repeat(65),
    signer_family: 'evm',
    signer_address: address,
    items: [{ chain_family: 'evm', address, time: Date.now(), signature: '0x' + 'ef'.repeat(65) }]
  })
  const zecAddress = '02' + 'ab'.repeat(32)
  const zecSignature = 'A'.repeat(86) + '=='
  await client.bind({
    time: Date.now(),
    base_signature: zecSignature,
    signer_family: 'zec',
    signer_address: zecAddress,
    items: [{ chain_family: 'zec', address: zecAddress, time: Date.now(), signature: zecSignature }]
  })
  assert.equal(bodies[1].items[0].chain_family, 'zec')
  assert.equal(bodies[1].items[0].address, zecAddress)
  assert.equal(bodies[1].items[0].signature, zecSignature)
  assert.throws(
    () =>
      client.bind({
        time: Date.now(),
        base_signature: zecSignature,
        items: [
          {
            chain_family: 'zec',
            address: 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F',
            time: Date.now(),
            signature: zecSignature
          }
        ]
      }),
    /Invalid binding request/
  )
  await client.createWithdrawal({
    idempotency_key: 'key-evm',
    chain: 'eth',
    token: 'USDC',
    recipient: address,
    amount: '10.5',
    time: Date.now(),
    signature: '0x' + 'cd'.repeat(65),
    signer_family: 'evm',
    signer_address: address
  })
  await client.createGasRequest({
    idempotency_key: 'gas-evm',
    chain: 'eth',
    recipient: address,
    amount: '1000',
    time: Date.now(),
    signature: '0x' + 'cd'.repeat(65),
    signer_family: 'evm',
    signer_address: address
  })
  assert.equal(bodies[0].signer_family, 'evm')
  assert.equal(bodies[0].signer_address, address)
  assert.equal(bodies[1].signer_family, 'zec')
  assert.equal(bodies[1].signer_address, zecAddress)
  assert.equal(bodies[2].signer_family, 'evm')
  assert.equal(bodies[2].signer_address, address)
  assert.equal(bodies[3].signer_family, 'evm')
  assert.equal(bodies[3].signer_address, address)
  assert.throws(
    () =>
      client.bind({
        time: Date.now(),
        base_signature: 'sig',
        signer_family: 'evm',
        items: [
          { chain_family: 'evm', address, time: Date.now(), signature: '0x' + 'ef'.repeat(65) }
        ]
      }),
    /Invalid Gas Station signer/
  )
  assert.throws(
    () =>
      client.createWithdrawal({
        idempotency_key: 'key-evm',
        chain: 'eth',
        token: 'USDC',
        recipient: address,
        amount: '10.5',
        time: Date.now(),
        signature: '0x' + 'cd'.repeat(65),
        signer_address: address
      }),
    /Invalid Gas Station signer/
  )
  assert.throws(
    () =>
      client.createGasRequest({
        idempotency_key: 'gas-evm',
        chain: 'eth',
        recipient: address,
        amount: '1000',
        time: Date.now(),
        signature: '0x' + 'cd'.repeat(65),
        signer_address: address
      }),
    /Invalid Gas Station signer/
  )
})

test('Gas Station NEAR bind, withdraw and gas request require public_key and nonce', async () => {
  const client = new GasStationApi({
    baseUrl: origin,
    tokenProvider: () => 'abc',
    fetch: async () => new Response(JSON.stringify({ code: 0, data: { id: '1' } }), { status: 200 })
  })
  const nearAddress = 'alice.near'
  const publicKey = `ed25519:${'1'.repeat(43)}`
  const nonce = `${'A'.repeat(43)}=`
  const signature = `${'A'.repeat(86)}==`
  assert.throws(
    () =>
      client.bind({
        time: Date.now(),
        base_signature: signature,
        signer_family: 'near',
        signer_address: nearAddress,
        items: [
          {
            chain_family: 'near',
            address: nearAddress,
            time: Date.now(),
            signature,
            public_key: publicKey,
            nonce
          }
        ]
      }),
    /Invalid NEAR Gas Station proof/
  )
  assert.throws(
    () =>
      client.bind({
        time: Date.now(),
        base_signature: signature,
        signer_family: 'near',
        signer_address: nearAddress,
        base_public_key: publicKey,
        base_nonce: nonce,
        items: [
          {
            chain_family: 'near',
            address: nearAddress,
            time: Date.now(),
            signature,
            public_key: publicKey
          }
        ]
      }),
    /Invalid binding request|Invalid NEAR Gas Station proof/
  )
  assert.throws(
    () =>
      client.createWithdrawal({
        idempotency_key: 'key-near',
        chain: 'near',
        token: 'USDC',
        recipient: nearAddress,
        amount: '10.5',
        time: Date.now(),
        signature,
        signer_family: 'near',
        signer_address: nearAddress,
        public_key: publicKey
      }),
    /Invalid NEAR Gas Station proof/
  )
  assert.throws(
    () =>
      client.createGasRequest({
        idempotency_key: 'gas-near',
        chain: 'near',
        recipient: nearAddress,
        amount: '1000',
        time: Date.now(),
        signature,
        signer_family: 'near',
        signer_address: nearAddress,
        nonce
      }),
    /Invalid NEAR Gas Station proof/
  )
})

test('Gas Station refuses incomplete success envelopes', async () => {
  const client = new GasStationApi({
    baseUrl: origin,
    tokenProvider: () => 'abc',
    fetch: async () => new Response(JSON.stringify({ data: balance }), { status: 200 })
  })
  await assert.rejects(client.balance())
})

function historyItem(id, status = 'PENDING') {
  return {
    id,
    type: 'deposit',
    ref_id: id,
    direction: 'in',
    status,
    chain: 'near',
    symbol: 'USDC',
    asset: 'usdc',
    amount: '1',
    amount_usd: '1',
    counterparty: null,
    tx_hash: null,
    error: null,
    created_at: 1,
    updated_at: 1
  }
}

test('Gas Station history poll prepends new items and updates loaded statuses', () => {
  const previous = {
    list: [historyItem('a'), historyItem('b'), historyItem('c', 'SETTLED')],
    page_size: 20,
    page_number: 2,
    has_next_page: true
  }
  const merged = applyHistoryPoll(previous, [
    historyItem('n', 'REPORTED'),
    historyItem('a', 'CREDITED'),
    historyItem('b', 'CREDITED')
  ])
  assert.deepEqual(
    merged.list.map(item => [item.id, item.status]),
    [
      ['n', 'REPORTED'],
      ['a', 'CREDITED'],
      ['b', 'CREDITED'],
      ['c', 'SETTLED']
    ]
  )
  assert.equal(merged.page_number, 2)
  assert.equal(merged.has_next_page, true)
})

test('Gas Station deposit picker lists Legacy and Shield ZEC with source-specific balances', () => {
  const chainId = 'bip122:00040fe8ec8471911baa1db1266ea15d'
  const assetId = `${chainId}/slip44:133`
  const zec = {
    asset: { id: assetId, chainId, kind: 'native', namespace: 'slip44', reference: '133' },
    metadata: { symbol: 'ZEC', decimals: 8 },
    balance: {
      availableRaw: '300000000',
      transparentRaw: '100000000',
      shieldedRaw: '200000000'
    }
  }
  const portfolio = {
    assets: [zec],
    chains: [{ chain: { id: chainId, family: 'zcash', displayName: 'Zcash' } }]
  }
  const rows = listDepositPickerAssets(portfolio, { network: 'mainnet' })
  assert.deepEqual(
    rows.map(row => [row.fundingSource, row.available, row.key]),
    [
      ['transparent', '1', `${assetId}:transparent`],
      ['shielded', '2', `${assetId}:shielded`]
    ]
  )
  assert.equal(
    resolveDepositAssetAvailable(zec, {
      network: 'mainnet',
      source: 'shielded',
      zcash: {
        confirmed: { transparent: '0.4', shielded: '1.25', bonsai: '0' }
      }
    }),
    '1.25'
  )
  assert.deepEqual(
    listDepositPickerAssets(portfolio, {
      network: 'mainnet',
      unavailableSources: new Set(['transparent'])
    }).map(row => row.fundingSource),
    ['shielded']
  )
})

test('Gas Station deposit amount conversion keeps Max fills exact and USD input to cents', () => {
  assert.equal(usdToToken('10.00', '1250', 18), '0.008')
  assert.equal(tokenToUsd('0.008', '1250'), '10.00')
  assert.equal(resolveDepositTokenAmount('0.009123456789123456', 18), '0.009123456789123456')
  assert.equal(resolveDepositTokenAmount('0.0091234567891234567', 18), null)
})

test('Gas Station USD deposits display the exact quoted quantity across price changes', () => {
  const input = {
    amount: '10.00',
    unit: 'usd',
    asset: { decimals: 18 },
    price: '1250',
    maximumRaw: null,
    quotedRaw: null
  }
  const initial = resolveDepositAmountSnapshot(input)
  assert.equal(initial.amountRaw, '8000000000000000')
  const updated = { ...input, price: '2500' }
  const quoted = resolveDepositAmountSnapshot({ ...updated, quotedRaw: initial.amountRaw })
  assert.equal(quoted.tokenAmount, '0.008')
  assert.equal(quoted.amountRaw, initial.amountRaw)
  assert.equal(resolveDepositAmountSnapshot(updated).tokenAmount, '0.004')
  assert.equal(
    resolveDepositAmountSnapshot({ ...updated, maximumRaw: '9123456789123456' }).tokenAmount,
    '0.009123456789123456'
  )
})

test('Gas Station ZEC Max leaves a network-fee reserve instead of the full balance', () => {
  assert.equal(provisionalGasStationZcashDepositMaximumRaw('560102', 'standard'), '542102')
  assert.equal(provisionalGasStationZcashDepositMaximumRaw('18000', 'standard'), null)
  assert.equal(provisionalGasStationZcashDepositMaximumRaw('0', 'standard'), null)
})

test('Gas Station native NEAR and EVM Max reserve the network fee', async () => {
  assert.equal(
    gasStationDepositPaysFeeFromNativeAsset({ chainId: 'near:mainnet', kind: 'native' }),
    true
  )
  assert.equal(
    gasStationDepositPaysFeeFromNativeAsset({ chainId: 'eip155:56', kind: 'native' }),
    true
  )
  assert.equal(
    gasStationDepositPaysFeeFromNativeAsset({ chainId: 'eip155:1', kind: 'token' }),
    false
  )
  assert.equal(
    gasStationDepositPaysFeeFromNativeAsset({
      chainId: 'bip122:00040fe8ec8471911baa1db1266ea15d',
      kind: 'native',
      fundingSource: 'shielded'
    }),
    true
  )

  const nearSource = {
    family: 'near',
    sourceAssetId: 'near:mainnet/slip44:397',
    asset: {
      asset: { id: 'near:mainnet/slip44:397', chainId: 'near:mainnet', kind: 'native' },
      balance: { availableRaw: '1000' }
    },
    networkFeeAsset: { metadata: { symbol: 'NEAR', decimals: 24 } },
    chain: { chain: { id: 'near:mainnet' } },
    refundAddress: 'alice.near'
  }
  const nearImplicitProbe = '0'.repeat(64)
  assert.equal(gasStationNativeDepositMaximumProbeAddress(nearSource), nearImplicitProbe)
  assert.equal(
    gasStationNativeDepositMaximumProbeAddress(nearSource, 'b'.repeat(64)),
    'b'.repeat(64)
  )
  assert.equal(
    await estimateGasStationNativeDepositMaximum(
      nearSource,
      { feeTier: 'fast' },
      {
        estimateMaximum: async input => {
          assert.equal(input.depositAddress, nearImplicitProbe)
          assert.equal(input.source, nearSource)
          assert.equal(input.executionMode, 'main')
          assert.equal(input.feeTier, 'fast')
          return {
            amountRaw: '280',
            networkFeeRaw: '5',
            maximumFeeRaw: '700',
            networkFeeSymbol: 'NEAR',
            networkFeeDecimals: 24
          }
        }
      }
    ),
    '140'
  )
  assert.equal(
    reserveGasStationDepositMaximumRaw('100000', {
      amountRaw: '73750',
      networkFeeRaw: '21000'
    }),
    '69550'
  )

  const address = '0x' + 'ab'.repeat(20)
  const depositAddress = '0x' + 'cd'.repeat(20)
  const assetId = 'eip155:1/slip44:60'
  const origin = {
    assetId: 'nep141:eth.omft.near',
    blockchain: 'eth',
    decimals: 18
  }
  const destination = {
    assetId: `nep141:${contract}`,
    blockchain: 'near',
    contractAddress: contract,
    decimals: 6
  }
  const asset = {
    asset: {
      id: assetId,
      chainId: 'eip155:1',
      kind: 'native',
      namespace: 'slip44',
      reference: '60'
    },
    metadata: { decimals: 18, symbol: 'ETH' },
    freshness: 'fresh',
    balance: { availableRaw: '1000' }
  }
  const portfolio = { scope: { keyDomainId: 'wallet-1', accountId: 'account-1' }, assets: [asset] }
  const source = {
    family: 'evm',
    sourceAssetId: origin.assetId,
    asset,
    networkFeeAsset: asset,
    chain: { chain: { id: 'eip155:1' } },
    refundAddress: address
  }
  assert.equal(gasStationNativeDepositMaximumProbeAddress(source), address)
  const quote = {
    quoteStatus: 'success',
    quoteSuccessResult: {
      quote: {
        amountIn: '1000',
        amountOut: '10',
        minAmountOut: '9',
        depositAddress,
        deadline: new Date(Date.now() + 60_000).toISOString()
      }
    }
  }
  let prepared = 0
  const client = {
    estimateMaximum: async input => {
      assert.equal(input.depositAddress, depositAddress)
      assert.equal(input.source, source)
      assert.equal(input.executionMode, 'main')
      assert.equal(input.feeTier, 'fast')
      return {
        amountRaw: '700',
        networkFeeRaw: '200',
        networkFeeSymbol: 'ETH',
        networkFeeDecimals: 18
      }
    },
    prepare: async () => {
      prepared++
      throw new Error('unexpected prepare')
    },
    reject: async () => {}
  }
  await assert.rejects(
    prepareGasStationDepositSend(
      {
        context: {
          network: 'mainnet',
          walletId: 'wallet-1',
          accountId: 'account-1',
          portfolio,
          catalog: [origin, destination],
          target: { recipient, protocolId: `nep141:${contract}` },
          boundRefundAddress: address,
          isActive: () => true,
          feeTier: 'fast'
        },
        source,
        assetId,
        amountRaw: '1000',
        quote
      },
      client
    ),
    /Insufficient/
  )
  assert.equal(prepared, 0)
})

test('Gas Station deposit intent stays current until amount, asset, account, wallet, or network changes', () => {
  const started = {
    network: 'mainnet',
    walletId: 'wallet-1',
    accountId: 'account-1',
    amount: '10',
    selectedAssetId: 'eip155:56/slip44:714',
    selectedFundingSource: null,
    selectedWalletId: 'wallet-1',
    selectedAccountId: 'account-1'
  }
  assert.equal(isCurrentGasStationDepositIntent(started, { ...started }), true)
  assert.equal(isCurrentGasStationDepositIntent(started, { ...started, amount: '20' }), false)
  assert.equal(
    isCurrentGasStationDepositIntent(started, {
      ...started,
      selectedAssetId: 'eip155:56/slip44:60'
    }),
    false
  )
  assert.equal(
    isCurrentGasStationDepositIntent(started, { ...started, selectedFundingSource: 'shielded' }),
    false
  )
  assert.equal(
    isCurrentGasStationDepositIntent(started, { ...started, accountId: 'account-2' }),
    false
  )
  assert.equal(
    isCurrentGasStationDepositIntent(started, { ...started, walletId: 'wallet-2' }),
    false
  )
  assert.equal(isCurrentGasStationDepositIntent(started, { ...started, network: 'testnet' }), false)
})

test('Gas Station history page merge keeps later pages without duplicating shifted items', () => {
  const previous = {
    list: [historyItem('n'), historyItem('a'), historyItem('b')],
    page_size: 20,
    page_number: 1,
    has_next_page: true
  }
  const merged = mergeHistoryPage(previous, {
    list: [historyItem('b'), historyItem('c')],
    page_size: 20,
    page_number: 2,
    has_next_page: false
  })
  assert.deepEqual(
    merged.list.map(item => item.id),
    ['n', 'a', 'b', 'c']
  )
  assert.equal(merged.page_number, 2)
  assert.equal(merged.has_next_page, false)
})

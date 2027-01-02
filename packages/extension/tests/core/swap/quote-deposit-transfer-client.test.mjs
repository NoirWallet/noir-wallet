import { test } from 'node:test'
import assert from 'node:assert/strict'
import { expect } from '@playwright/test'
import {
  createNearIntentsSwapBinding,
  createQuoteDepositTransferClient,
  createRheaSwapBinding,
  getQuoteDepositCapabilities,
  listWalletSwapSourceTokens,
  resolveSelectedWalletOwnedQuoteAsset,
  resolveWalletOwnedQuoteAsset,
  resolveWalletQuoteReceiveTarget,
  resolveWalletSwapSourceToken,
  resolveRheaSwapDestinationIdentity,
  selectWalletOwnedQuoteAssetExecution,
  submitZcashQuoteDeposit
} from '../../../src/services/swap/quote-deposit-transfer-client.ts'
import {
  cancelLedgerWalletSession,
  completeRemoteLedgerWalletWork,
  listLedgerWalletWork,
  markLedgerWalletHostMounted,
  subscribeLedgerWalletSession,
  unmarkLedgerWalletHostMounted
} from '../../../src/services/hardware/ledger-wallet-session.ts'
import { parseAssetId } from '../../../src/core/chains/registry/asset-id.ts'
import { createInitialProductChainRegistry } from '../../../src/core/chains/registry/index.ts'
import { mergeTokenCatalogs } from '../../../src/services/swap/swap-catalog-loading.ts'
import {
  buildPublicPrivateSendPreviewRequest,
  createPublicPrivateSendPreviewKey,
  resolvePublicPrivateSendQuotePair
} from '../../../src/services/workflows/send-privately.ts'
import {
  isPreparedSwapFeeUnaffordable,
  isPreparedSwapPrincipalUnaffordable,
  preparedSwapNativePrincipalRaw,
  isPrivateSwapDestinationSupported,
  filterConfidentialFundingSourceTokens,
  resolveConfidentialFundingDestinationToken,
  resolveLockedWalletSwapSourceToken,
  canRestoreSwapApprovalSource,
  resolveSwapApprovalDestination,
  resolveSwapReviewAction
} from '../../../src/services/swap/swap-page-model.ts'

const EVM_CHAIN_ID = 'eip155:1'
const chains = createInitialProductChainRegistry('mainnet')
const ethereum = chains.resolve(EVM_CHAIN_ID)
const BITCOIN_CHAIN_ID = 'bip122:000000000019d6689c085ae165831e93'
const EVM_ASSET_ID = `${EVM_CHAIN_ID}/slip44:60`
const USER_TOKEN_CONTRACT = '0x3333333333333333333333333333333333333333'
const USER_TOKEN_ASSET_ID = `${EVM_CHAIN_ID}/erc20:${USER_TOKEN_CONTRACT}`
const USER_TOKEN_PROTOCOL_ASSET = 'nep141:eth-0x3333333333333333333333333333333333333333.omft.near'
const BITCOIN_ASSET_ID = `${BITCOIN_CHAIN_ID}/slip44:0`
const ZCASH_CHAIN_ID = 'bip122:00040fe8ec8471911baa1db1266ea15d'
const ZCASH_ASSET_ID = `${ZCASH_CHAIN_ID}/slip44:133`
const OPTIMISM_CHAIN_ID = 'eip155:10'
const OPTIMISM_ETH_ASSET_ID = `${OPTIMISM_CHAIN_ID}/slip44:60`
const MONAD_CHAIN_ID = 'eip155:143'
const MONAD_ASSET_ID = `${MONAD_CHAIN_ID}/slip44:268435779`
const BSC_CHAIN_ID = 'eip155:56'
const NEAR_CHAIN_ID = 'near:mainnet'
const NEAR_ASSET_ID = `${NEAR_CHAIN_ID}/slip44:397`
const WNEAR_ASSET_ID = `${NEAR_CHAIN_ID}/nep141:wrap.near`

function depositAccount(walletSource) {
  return {
    active: true,
    walletId: 'wallet',
    accountId: 'account',
    walletSource,
    networks: [BITCOIN_CHAIN_ID, ZCASH_CHAIN_ID].map(id => ({
      chain: chains.resolve(id),
      addresses: []
    }))
  }
}

test('quote funding requires the active network, signing capability and Bitcoin address type', () => {
  const account = depositAccount({
    kind: 'hardware',
    hardware: { vendor: 'ledger', capabilities: ['bitcoin'] }
  })
  expect(getQuoteDepositCapabilities(account, 'mainnet', 'p2wpkh')).toMatchObject({
    bitcoin: true,
    zcash: { supported: false }
  })
  expect(getQuoteDepositCapabilities(account, 'mainnet', 'p2tr').bitcoin).toBe(false)
  expect(getQuoteDepositCapabilities(account, 'testnet', 'p2wpkh').bitcoin).toBe(false)
  const imported = depositAccount({
    kind: 'private-key',
    chainFamily: 'bip122',
    bitcoinNetwork: 'testnet'
  })
  expect(getQuoteDepositCapabilities(imported, 'mainnet', 'p2wpkh')).toMatchObject({
    bitcoin: false,
    zcash: { supported: false, messageSigning: false }
  })
  const software = depositAccount({ kind: 'software' })
  expect(getQuoteDepositCapabilities(software, 'mainnet', 'p2tr').bitcoin).toBe(true)
  expect(
    getQuoteDepositCapabilities({ ...software, active: false }, 'mainnet', 'p2tr')
  ).toMatchObject({
    bitcoin: false,
    zcash: { supported: false }
  })
})

test('ZEC deposits bind the reviewed account and never fall back from PCZT to local sending', async () => {
  const scope = { network: 'mainnet', walletId: 'wallet', accountId: 'account' }
  const payment = {
    to: 'deposit',
    amount: '1',
    from: 'source',
    fromType: 'shielded',
    fee: '0.0001',
    quoteBinding: { provider: 'rhea-cross-chain-dex', depositAddress: 'deposit' }
  }
  const sent = []
  const submit = (account, overrides = {}, interact = () => assert.fail('Unexpected signer')) =>
    submitZcashQuoteDeposit(
      { ...scope, account },
      { ...payment, ...overrides },
      async input => {
        sent.push(input)
        return { step: 'success' }
      },
      interact
    )
  const hardware = depositAccount({
    kind: 'hardware',
    hardware: { vendor: 'keystone', capabilities: ['zcash'] }
  })
  expect(getQuoteDepositCapabilities(hardware, 'mainnet', 'p2wpkh')).toMatchObject({
    bitcoin: false,
    zcash: { supported: true, messageSigning: false, restrictedDestinations: false }
  })
  await expect(submit(hardware)).resolves.toEqual({ step: 'refresh-fee' })
  await expect(
    submit(hardware, { feeQuoteId: 'fee-quote', marginalFeeZats: 10000 }, async request => {
      expect(request).toMatchObject({
        kind: 'swap',
        walletId: scope.walletId,
        accountId: scope.accountId,
        to: payment.to,
        quoteBinding: payment.quoteBinding,
        feeQuoteId: 'fee-quote'
      })
      return { status: 'success', txHash: 'tx-hash', accountKey: 'mainnet_wallet_other' }
    })
  ).rejects.toThrow(/account changed/)
  await expect(submit(hardware, { fromType: 'transparent' })).rejects.toThrow(/Transparent/)
  await expect(
    submit(hardware, {
      quoteBinding: {
        provider: 'near-intents',
        depositAddress: payment.to,
        recipientType: 'CONFIDENTIAL_INTENTS',
        fundingSource: 'shielded'
      }
    })
  ).rejects.toThrow(/unavailable/)
  const software = depositAccount({ kind: 'software' })
  await expect(submit({ ...software, accountId: 'other' })).rejects.toThrow(/account changed/)
  await expect(submit(software, { to: 'other' })).rejects.toThrow(/quote changed/)
  await expect(submit(software)).resolves.toEqual({ step: 'success' })
  expect(sent).toEqual([
    { ...payment, txType: 'swap', expectedAccountKey: 'mainnet_wallet_account' }
  ])
})

test('Ledger ZEC swap submission returns the local transaction id created for the broadcast', async () => {
  const accountKey = 'mainnet_wallet_account'
  const transactionId = 'tx-ledger-swap'
  const txHash = 'ledger-swap-hash'
  const sessionStore = new Map()
  const originalChrome = globalThis.chrome
  const originalIndexedDb = globalThis.indexedDB
  globalThis.chrome = {
    storage: {
      session: {
        async set(values) {
          for (const [key, value] of Object.entries(values)) sessionStore.set(key, value)
        },
        async get(key) {
          if (typeof key === 'string') {
            return sessionStore.has(key) ? { [key]: sessionStore.get(key) } : {}
          }
          return {}
        }
      }
    }
  }
  globalThis.indexedDB = {
    open() {
      const request = {}
      queueMicrotask(() => {
        request.result = {
          objectStoreNames: { contains: () => true },
          transaction() {
            return {
              objectStore() {
                return {
                  get() {
                    const read = {}
                    queueMicrotask(() => {
                      read.result = [
                        {
                          id: transactionId,
                          txHash,
                          status: 'pending',
                          type: 'swap',
                          amount: '1',
                          to: 'deposit',
                          from: 'source',
                          fromType: 'shielded',
                          fee: '0.0001',
                          timestamp: 1,
                          network: 'mainnet',
                          quoteBinding: {
                            provider: 'rhea-cross-chain-dex',
                            depositAddress: 'deposit',
                            quoteHandle: 'rhea-quote:ledger'
                          }
                        }
                      ]
                      read.onsuccess()
                    })
                    return read
                  }
                }
              }
            }
          },
          close() {}
        }
        request.onsuccess()
      })
      return request
    }
  }

  markLedgerWalletHostMounted()
  const completed = new Set()
  const stop = subscribeLedgerWalletSession(() => {
    queueMicrotask(() => {
      for (const work of listLedgerWalletWork()) {
        if (completed.has(work.id)) continue
        completed.add(work.id)
        completeRemoteLedgerWalletWork(work.id, txHash)
      }
    })
  })

  try {
    const ledger = depositAccount({
      kind: 'hardware',
      hardware: { vendor: 'ledger', capabilities: ['zcash'] }
    })
    await expect(
      submitZcashQuoteDeposit(
        { network: 'mainnet', walletId: 'wallet', accountId: 'account', account: ledger },
        {
          to: 'deposit',
          amount: '1',
          from: 'source',
          fromType: 'shielded',
          fee: '0.0001',
          marginalFeeZats: 5000,
          feeQuoteId: 'fee-1',
          quoteBinding: {
            provider: 'rhea-cross-chain-dex',
            depositAddress: 'deposit',
            quoteHandle: 'rhea-quote:ledger'
          }
        },
        async () => {
          throw new Error('software send must not run')
        }
      )
    ).resolves.toEqual({
      step: 'success',
      txHash,
      transactionId,
      accountKey,
      monitored: true
    })
  } finally {
    stop()
    cancelLedgerWalletSession()
    unmarkLedgerWalletHostMounted()
    globalThis.chrome = originalChrome
    globalThis.indexedDB = originalIndexedDb
  }
})

function portfolio() {
  const evmChain = {
    chain: {
      id: EVM_CHAIN_ID,
      family: 'evm',
      capabilities: { transaction: { status: 'available' } }
    }
  }
  const bitcoinChain = {
    chain: {
      id: BITCOIN_CHAIN_ID,
      family: 'bitcoin',
      capabilities: { transaction: { status: 'available' } }
    }
  }
  const nearChain = {
    chain: {
      id: NEAR_CHAIN_ID,
      family: 'near',
      capabilities: { transaction: { status: 'available' } }
    }
  }
  return {
    scope: { keyDomainId: 'wallet:test', accountId: 'account:test' },
    chains: [evmChain, bitcoinChain, nearChain],
    assets: [
      {
        asset: { id: EVM_ASSET_ID, chainId: EVM_CHAIN_ID, kind: 'native' },
        metadata: { symbol: 'ETH', decimals: 18 }
      },
      {
        asset: {
          id: USER_TOKEN_ASSET_ID,
          chainId: EVM_CHAIN_ID,
          namespace: 'erc20',
          reference: USER_TOKEN_CONTRACT,
          kind: 'token'
        },
        metadata: { symbol: 'TEST', decimals: 6 }
      },
      {
        asset: { id: BITCOIN_ASSET_ID, chainId: BITCOIN_CHAIN_ID, kind: 'native' },
        metadata: { symbol: 'BTC', decimals: 8 }
      },
      {
        asset: { id: NEAR_ASSET_ID, chainId: NEAR_CHAIN_ID, kind: 'native' },
        metadata: { symbol: 'NEAR', decimals: 24 }
      }
    ]
  }
}

const receiveTargets = {
  generationId: 'storage-v2-generation:test',
  keyDomainId: 'wallet:test',
  accountId: 'account:test',
  targets: [
    {
      chain: ethereum,
      kind: 'evm',
      address: '0x1111111111111111111111111111111111111111'
    },
    {
      chain: { id: BITCOIN_CHAIN_ID },
      kind: 'bitcoin',
      addressType: 'p2wpkh',
      address: 'bc1qsource'
    },
    {
      chain: { id: BSC_CHAIN_ID },
      kind: 'evm',
      address: '0x2222222222222222222222222222222222222222'
    },
    {
      chain: { id: NEAR_CHAIN_ID },
      kind: 'near',
      address: 'alice.near'
    }
  ]
}

const mappings = [
  { assetId: EVM_ASSET_ID, protocolAssetId: 'nep141:eth.omft.near' },
  { assetId: BITCOIN_ASSET_ID, protocolAssetId: 'nep141:btc.omft.near' }
]

function token(assetId, blockchain, decimals) {
  return {
    assetId,
    blockchain,
    decimals,
    price: 1,
    priceUpdatedAt: '2026-08-11T00:00:00.000Z',
    symbol: blockchain.toUpperCase()
  }
}

function review(transactionId, fingerprint = 'a'.repeat(64)) {
  return {
    graph: { root: { id: transactionId } },
    review: { payloadFingerprint: { digestHex: fingerprint } }
  }
}

function bindApproval(context, prepared, calls, mode) {
  const previous = { chrome: globalThis.chrome, flags: globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ }
  context.after(() => {
    globalThis.chrome = previous.chrome
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previous.flags
  })
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.zcash', 'chain.evm', 'chain.bitcoin']
  const { family, source, review } = prepared
  const chainId = source.chain.chain.id
  const { keyDomainId: walletId, accountId } = portfolio().scope
  const address =
    family === 'evm'
      ? { scheme: 'evm', value: '0x1111111111111111111111111111111111111111' }
      : { scheme: 'bitcoin-p2wpkh', value: 'bc1qcr8te4kr609gcawutmrza0j4xv80jy8z306fyu' }
  const privateExecutionAddress = '0x3333333333333333333333333333333333333333'
  const network = {
    chainId,
    addresses: [{ ...address, privacy: 'transparent', preferredForReceive: true }],
    ...(mode === 'private' ? { privateExecutionAddress } : {})
  }
  const account = {
    walletId,
    accountId,
    walletDisplayName: 'Wallet',
    accountDisplayName: 'Account',
    walletSource: { kind: 'software' },
    accountIndex: 0,
    active: true,
    networks: [network]
  }
  const { id } = review.graph.root
  const segment = {
    id: 'segment:quote',
    transactionId: id,
    role: 'origin',
    target: { kind: 'onchain', chainId },
    status: 'broadcast',
    requiredForFinality: true,
    dependsOn: [],
    createdAt: 1,
    updatedAt: 1,
    revision: 0
  }
  const root = {
    id,
    scope: portfolio().scope,
    kind: 'transfer',
    status: 'broadcast',
    segmentIds: [segment.id],
    createdAt: 1,
    updatedAt: 1,
    revision: 0
  }
  const sender = { address: mode === 'private' ? privateExecutionAddress : address.value, chainId }
  review.graph = { root: { ...root, intent: { sender } }, segments: [segment] }
  review.review.chainId = chainId
  globalThis.chrome = {
    runtime: {
      onMessage: { addListener() {} },
      async sendMessage(message) {
        if (message.type === 'GET_ACCOUNT_NETWORKS')
          return {
            result: {
              generationId: 'storage-v2:generation:quote',
              mainKeyDomainId: walletId,
              accounts: [account]
            }
          }
        expect(message.type).toBe(`APPROVE_${family.toUpperCase()}_TRANSFER`)
        calls.push(['approve', message.transactionId, message.payloadFingerprint])
        return { result: { status: 'broadcast', graph: { root, segments: [segment] } } }
      }
    }
  }
  return { network: 'mainnet', walletId, accountId }
}

function nearIntentsBinding(source, depositAddress, amountRaw) {
  return {
    schemaVersion: 1,
    provider: 'near-intents',
    kind: 'swap',
    depositAddress,
    refundAddress: source.refundAddress,
    expiresAt: Date.now() + 60_000,
    origin: {
      chainId: source.chain.chain.id,
      assetId: source.asset.asset.id,
      protocolAssetId: source.sourceAssetId
    },
    destination: {
      chainId: ZCASH_CHAIN_ID,
      assetId: ZCASH_ASSET_ID,
      protocolAssetId: 'nep141:zec.omft.near',
      recipient: 'u1destination',
      expectedAmountRaw: amountRaw,
      minimumAmountRaw: amountRaw
    }
  }
}

test.describe('quote deposit transfer client', () => {
  test('binds custom EVM native swaps to the enabled chain and scoped account', () => {
    const chainId = 'eip155:999'
    const model = portfolio()
    const chain = {
      chain: { id: chainId, family: 'evm', capabilities: { transaction: { status: 'available' } } }
    }
    const asset = {
      asset: { id: `${chainId}/slip44:60`, chainId, kind: 'native' },
      metadata: { symbol: 'HYPE', decimals: 18 }
    }
    model.chains.push(chain)
    model.assets.push(asset)
    const targets = {
      ...receiveTargets,
      targets: [
        ...receiveTargets.targets,
        {
          chain: { id: chainId },
          kind: 'evm',
          address: '0x3333333333333333333333333333333333333333'
        }
      ]
    }
    const native = {
      ...token(asset.asset.id, 'hyperevm', 18),
      rheaChainId: '999',
      isNative: true,
      contractAddress: null
    }
    expect(resolveWalletOwnedQuoteAsset(native, model, targets, mappings)).toMatchObject({
      asset,
      chain,
      refundAddress: targets.targets.at(-1).address
    })
    expect(resolveWalletOwnedQuoteAsset(native, model, receiveTargets, mappings)).toBeNull()
    expect(
      resolveWalletOwnedQuoteAsset(native, model, { ...targets, accountId: 'other' }, mappings)
    ).toBeNull()
    expect(
      resolveWalletOwnedQuoteAsset(
        { ...native, assetId: 'nep141:eth.omft.near' },
        model,
        targets,
        mappings
      )
    ).toBeNull()
  })
  test('wallet-funded swaps proceed through signing or transfer and never external deposit', () => {
    const base = {
      isZecSource: false,
      hasDepositAddress: true,
      hasSigningReview: false,
      hasPreparedTransfer: false
    }
    expect(resolveSwapReviewAction({ ...base, hasPreparedTransfer: true })).toBe('wallet-transfer')
    expect(resolveSwapReviewAction({ ...base, hasSigningReview: true })).toBe('wallet-signing')
    expect(resolveSwapReviewAction(base)).toBe('unavailable')
    expect(resolveSwapReviewAction({ ...base, isZecSource: true })).toBe('zcash-transfer')
  })

  test('requires the native balance to cover the prepared EVM value and maximum network fee', () => {
    const prepared = {
      family: 'evm',
      source: { family: 'evm', networkFeeAsset: { balance: { availableRaw: '100' } } },
      review: {
        review: {
          summary: {
            schema: 'evm.transaction.v1',
            fields: { valueWei: '30', maximumFeeWei: '71' }
          }
        }
      }
    }
    expect(isPreparedSwapFeeUnaffordable(prepared)).toBe(true)
    prepared.review.review.summary.fields.maximumFeeWei = '70'
    expect(isPreparedSwapFeeUnaffordable(prepared)).toBe(false)
    prepared.review.review.summary.fields.valueWei = '0'
    prepared.review.review.summary.fields.maximumFeeWei = '101'
    expect(isPreparedSwapFeeUnaffordable(prepared)).toBe(true)
    // Missing gas alone must not block a Gas Station payment.
    expect(isPreparedSwapPrincipalUnaffordable(prepared)).toBe(false)
    prepared.review.review.summary.fields.valueWei = '100'
    expect(isPreparedSwapPrincipalUnaffordable(prepared)).toBe(false)
    prepared.review.review.summary.fields.valueWei = '101'
    expect(isPreparedSwapPrincipalUnaffordable(prepared)).toBe(true)
    expect(preparedSwapNativePrincipalRaw(prepared)).toBe('101')
    expect(preparedSwapNativePrincipalRaw(null)).toBe(null)
  })

  test('preserves protocol identifiers with underscores in canonical destination asset IDs', () => {
    const protocolId = 'nep245:v2_1.omni.hot.tg:56_12zbnsg6xndDVj25QyL82YMPudb'
    const destination = resolveRheaSwapDestinationIdentity(
      { ...token(protocolId, 'bsc', 18), tokenListChainId: 56, rheaChainId: '56' },
      null
    )
    const parsed = parseAssetId(destination.assetId)
    expect(parsed.chainId).toBe('rhea:56')
    expect(parsed.reference).toBe('nep245%3Av2%5F1.omni.hot.tg%3A56%5F12zbnsg6xndDVj25QyL82YMPudb')
    expect(decodeURIComponent(parsed.reference)).toBe(protocolId)
  })

  test('finds a wallet funding destination without resolving unrelated protocol asset IDs', () => {
    const model = portfolio()
    model.chains[0].chain.family = 'evm'
    const eth = {
      ...token('nep141:eth.omft.near', 'eth', 18),
      tokenListChainId: 1,
      rheaChainId: '1',
      isNative: true,
      sources: ['nearintents']
    }
    const unrelated = {
      ...eth,
      assetId: `nep245:v2_1.omni.hot.tg:${'a_'.repeat(90)}`,
      isNative: false
    }
    const input = {
      tokens: [unrelated, eth],
      destinationChain: '1',
      destinationAsset: EVM_ASSET_ID,
      portfolio: model,
      receiveTargets
    }
    expect(resolveConfidentialFundingDestinationToken(input)).toBe(eth)
    expect(
      resolveConfidentialFundingDestinationToken({ ...input, destinationAsset: eth.assetId })
    ).toBe(eth)
    expect(resolveConfidentialFundingDestinationToken({ ...input, destinationAsset: null })).toBe(
      eth
    )
    expect(
      resolveConfidentialFundingDestinationToken({ ...input, destinationChain: '56' })
    ).toBeNull()
    expect(resolveConfidentialFundingDestinationToken({ ...input, portfolio: null })).toBeNull()
    expect(
      resolveConfidentialFundingDestinationToken({
        ...input,
        tokens: [{ ...eth, sources: ['lifi'] }]
      })
    ).toMatchObject({ assetId: eth.assetId })
    const { sources: _sources, ...legacyEth } = eth
    expect(resolveConfidentialFundingDestinationToken({ ...input, tokens: [legacyEth] })).toBe(
      legacyEth
    )
  })

  test('matches a NEAR Incognito deposit without treating it as an EVM funding asset', () => {
    const model = portfolio()
    const fungibleAssetId = `${NEAR_CHAIN_ID}/nep141:token.near`
    model.assets.push({
      asset: {
        id: fungibleAssetId,
        chainId: NEAR_CHAIN_ID,
        namespace: 'nep141',
        reference: 'token.near',
        kind: 'token'
      },
      metadata: { symbol: 'TOK', decimals: 18 }
    })
    const near = {
      ...token('nep141:wrap.near', 'near', 24),
      tokenListChainId: 900001,
      rheaChainId: 'near',
      rheaAddress: 'wrap.near',
      contractAddress: null,
      isNative: true,
      symbol: 'NEAR'
    }
    const fungible = {
      ...token('nep141:token.near', 'near', 18),
      tokenListChainId: 900001,
      rheaChainId: 'near',
      rheaAddress: 'token.near',
      contractAddress: 'token.near',
      isNative: false,
      symbol: 'TOK'
    }
    const eth = {
      ...token('nep141:eth.omft.near', 'eth', 18),
      tokenListChainId: 1,
      rheaChainId: '1',
      isNative: true
    }
    const input = {
      tokens: [eth, near, fungible],
      destinationChain: 'near',
      destinationAsset: NEAR_ASSET_ID,
      portfolio: model,
      receiveTargets
    }
    expect(resolveConfidentialFundingDestinationToken(input)).toBe(near)
    expect(
      resolveConfidentialFundingDestinationToken({ ...input, destinationAsset: fungibleAssetId })
    ).toBe(fungible)
    expect(resolveConfidentialFundingDestinationToken({ ...input, destinationAsset: null })).toBe(
      near
    )
    expect(
      resolveConfidentialFundingDestinationToken({ ...input, destinationChain: '1' })
    ).toBeNull()
    expect(
      filterConfidentialFundingSourceTokens([eth, near], model, receiveTargets, 'near')
    ).toEqual([near])
    expect(filterConfidentialFundingSourceTokens([eth, near], model, receiveTargets, '1')).toEqual([
      eth
    ])
    expect(filterConfidentialFundingSourceTokens([eth, near], model, receiveTargets)).toEqual([eth])
    expect(
      filterConfidentialFundingSourceTokens([eth, near], model, receiveTargets, '56', NEAR_ASSET_ID)
    ).toEqual([near])
    expect(
      filterConfidentialFundingSourceTokens(
        [eth, near],
        model,
        receiveTargets,
        'near',
        EVM_ASSET_ID
      )
    ).toEqual([eth])
  })

  function nearWrapCatalogRow(isNative) {
    return {
      ...token('nep141:wrap.near', 'near', 24),
      tokenListChainId: 900001,
      rheaChainId: 'near',
      rheaAddress: 'wrap.near',
      contractAddress: isNative ? null : 'wrap.near',
      isNative,
      symbol: isNative ? 'NEAR' : 'wNEAR'
    }
  }

  function portfolioWithWrappedNear(model = portfolio()) {
    model.assets.push({
      asset: {
        id: WNEAR_ASSET_ID,
        chainId: NEAR_CHAIN_ID,
        namespace: 'nep141',
        reference: 'wrap.near',
        kind: 'token'
      },
      metadata: { symbol: 'wNEAR', decimals: 24 }
    })
    return model
  }

  test('selects the native NEAR confidential destination when a wNEAR row shares its asset id', () => {
    const model = portfolioWithWrappedNear()
    const native = nearWrapCatalogRow(true)
    const wrapped = nearWrapCatalogRow(false)
    const select = tokens =>
      resolveConfidentialFundingDestinationToken({
        tokens,
        destinationChain: 'near',
        destinationAsset: NEAR_ASSET_ID,
        portfolio: model,
        receiveTargets
      })
    expect(select([native, wrapped])).toBe(native)
    expect(select([wrapped, native])).toBe(native)
  })

  test('selects the wNEAR confidential destination when it shares the native NEAR asset id', () => {
    const model = portfolioWithWrappedNear()
    const native = nearWrapCatalogRow(true)
    const wrapped = nearWrapCatalogRow(false)
    const select = tokens =>
      resolveConfidentialFundingDestinationToken({
        tokens,
        destinationChain: 'near',
        destinationAsset: WNEAR_ASSET_ID,
        portfolio: model,
        receiveTargets
      })
    expect(select([native, wrapped])).toBe(wrapped)
    expect(select([wrapped, native])).toBe(wrapped)
  })

  test('keeps native NEAR and wNEAR as NEAR-family confidential funding sources', () => {
    const model = portfolioWithWrappedNear()
    const native = nearWrapCatalogRow(true)
    const wrapped = nearWrapCatalogRow(false)
    expect(
      filterConfidentialFundingSourceTokens([native, wrapped], model, receiveTargets, 'near')
    ).toEqual([native, wrapped])
  })

  test('locks the requested NEAR row when native NEAR and wNEAR share a route address', () => {
    const native = nearWrapCatalogRow(true)
    const wrapped = nearWrapCatalogRow(false)

    expect(
      resolveLockedWalletSwapSourceToken({
        requestedAssetId: NEAR_ASSET_ID,
        sourceTokens: [wrapped, native],
        walletSourceTokens: [wrapped, native]
      })
    ).toBe(native)
    expect(
      resolveLockedWalletSwapSourceToken({
        requestedAssetId: WNEAR_ASSET_ID,
        sourceTokens: [native, wrapped],
        walletSourceTokens: [native, wrapped]
      })
    ).toBe(wrapped)
    expect(
      resolveLockedWalletSwapSourceToken({
        requestedAssetId: NEAR_ASSET_ID,
        sourceTokens: [native, wrapped],
        walletSourceTokens: [wrapped]
      })
    ).toBeNull()
    expect(
      resolveLockedWalletSwapSourceToken({
        requestedAssetId: WNEAR_ASSET_ID,
        sourceTokens: [native, wrapped],
        walletSourceTokens: [native]
      })
    ).toBeNull()
  })

  test('never falls back from a locked BNB transfer to a different wallet asset', () => {
    const bnb = {
      ...token('nep245:v2_1.omni.hot.tg:56_11111111111111111111', 'bsc', 18),
      tokenListChainId: 56,
      rheaChainId: '56',
      rheaAddress: '0x0000000000000000000000000000000000000000',
      isNative: true
    }
    const usdc = {
      ...token('nep141:eth-usdc.omft.near', 'eth', 6),
      tokenListChainId: 1,
      rheaChainId: '1',
      rheaAddress: '0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48',
      isNative: false
    }

    expect(
      resolveLockedWalletSwapSourceToken({
        requestedAssetId: bnb.assetId,
        sourceTokens: [usdc, bnb],
        walletSourceTokens: [usdc, bnb]
      })
    ).toBe(bnb)
    expect(
      resolveLockedWalletSwapSourceToken({
        requestedAssetId: bnb.assetId,
        sourceTokens: [usdc],
        walletSourceTokens: [usdc]
      })
    ).toBeNull()
  })

  test('binds EVM signature orders to the signing account instead of the router', () => {
    const source = {
      family: 'evm',
      sourceAssetId: 'nep141:eth.omft.near',
      refundAddress: '0x1111111111111111111111111111111111111111',
      chain: { chain: { id: EVM_CHAIN_ID } },
      asset: { asset: { id: EVM_ASSET_ID } }
    }
    const tokenIn = {
      rheaChainId: '1',
      assetId: source.sourceAssetId,
      rheaAddress: source.sourceAssetId
    }
    const tokenOut = {
      rheaChainId: 'near',
      assetId: 'nep141:wrap.near',
      rheaAddress: 'wrap.near'
    }
    const quote = {
      quoteHandle: 'rhea-quote:signature-binding',
      recipient: 'alice.near',
      estimatedOut: '900',
      minAmountOut: '850',
      router: 'one-inch',
      receivedAt: 1_000,
      expiresAt: 5_000
    }
    const review = {
      executionId: 'execution-signature-binding',
      router: 'one-inch',
      amountIn: '1000',
      estimatedOut: '890',
      minAmountOut: '840',
      isCrossChain: true,
      execution: {
        kind: 'evm-signature',
        target: '0x2222222222222222222222222222222222222222'
      }
    }

    const binding = createRheaSwapBinding({
      source,
      portfolio: null,
      purpose: 'wallet-swap',
      tokenIn,
      tokenOut,
      quote,
      review
    })
    expect(binding.sourceTarget).toBe(source.refundAddress)
    expect(binding.destination).toMatchObject({
      expectedAmountRaw: review.estimatedOut,
      minimumAmountRaw: review.minAmountOut
    })
  })

  test('monitors same-chain Confidential routes through destination settlement', () => {
    const source = {
      family: 'evm',
      refundAddress: '0x1111111111111111111111111111111111111111',
      chain: { chain: { id: 'eip155:1' } },
      asset: { asset: { id: 'eip155:1/slip44:60' } }
    }
    const token = {
      rheaChainId: '1',
      assetId: 'nep141:eth.omft.near',
      rheaAddress: 'native'
    }
    const input = {
      source,
      portfolio: null,
      purpose: 'private-swap',
      tokenIn: token,
      tokenOut: token,
      quote: {
        quoteHandle: 'rhea-quote:private-same-chain',
        recipient: '0x2222222222222222222222222222222222222222',
        estimatedOut: '990',
        minAmountOut: '980',
        router: 'nearintents',
        receivedAt: 1_000,
        expiresAt: 5_000
      },
      review: {
        executionId: 'execution-private-same-chain',
        router: 'nearintents',
        amountIn: '1000',
        estimatedOut: '990',
        minAmountOut: '980',
        isCrossChain: false,
        execution: {
          kind: 'evm-signature',
          target: source.refundAddress
        }
      }
    }

    expect(createRheaSwapBinding(input).isCrossChain).toBe(false)
    expect(createRheaSwapBinding({ ...input, confidentiality: 'basic' }).isCrossChain).toBe(true)
  })

  test('passes the exact Near Intents binding into Solana and NEAR wallet preparation', async () => {
    const calls = []
    const unsupported = {
      prepareTransfer: async () => {
        throw new Error('unexpected prepare')
      },
      rejectTransfer: async () => {
        throw new Error('unexpected reject')
      }
    }
    const protocolClient = family => ({
      prepareTransfer: async (intent, options) => {
        calls.push([family, intent, options])
        return review(`transaction:${family}:quote`)
      },
      rejectTransfer: async () => {
        throw new Error('unexpected reject')
      }
    })
    const client = createQuoteDepositTransferClient({
      evm: unsupported,
      bitcoin: unsupported,
      solana: protocolClient('solana'),
      near: protocolClient('near')
    })

    for (const [family, chainId, assetId, address] of [
      [
        'solana',
        'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp',
        'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp/token:mint',
        'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk'
      ],
      ['near', 'near:mainnet', 'near:mainnet/nep141:token.near', 'alice.near']
    ]) {
      const source = {
        family,
        sourceAssetId: `protocol:${family}`,
        refundAddress: address,
        chain: { chain: { id: chainId } },
        asset: { asset: { id: assetId, kind: 'token' }, balance: { availableRaw: '100' } },
        networkFeeAsset: { metadata: { symbol: family === 'solana' ? 'SOL' : 'NEAR', decimals: 9 } }
      }
      const binding = nearIntentsBinding(source, address, '10')
      await client.prepare({
        source,
        depositAddress: address,
        amountRaw: '10',
        nearIntentsBinding: binding
      })
      expect(calls.at(-1)).toEqual([
        family,
        { assetId, recipient: address, amountRaw: '10' },
        { nearIntentsBinding: binding }
      ])
    }
  })

  test('reserves 25% of the EVM fee cap from a read-only estimate', async () => {
    const calls = []
    const source = {
      family: 'evm',
      asset: {
        asset: { id: EVM_ASSET_ID, kind: 'native' },
        balance: { availableRaw: '100000' }
      },
      networkFeeAsset: { metadata: { symbol: 'POL', decimals: 18 } }
    }
    const client = createQuoteDepositTransferClient({
      evm: {
        estimateTransferFee: async (intent, options) => {
          calls.push(['estimate', intent, options])
          return { maximumFeeWei: '21000', amountIndependent: true }
        },
        rejectTransfer: async transactionId => {
          calls.push(['reject', transactionId])
          return { root: { id: transactionId } }
        }
      },
      bitcoin: {
        prepareTransfer: async () => {
          throw new Error('unexpected Bitcoin prepare')
        },
        rejectTransfer: async () => {
          throw new Error('unexpected Bitcoin reject')
        }
      }
    })

    await expect(
      client.estimateMaximum({
        source,
        depositAddress: '0x2222222222222222222222222222222222222222',
        feeTier: 'fast'
      })
    ).resolves.toEqual({
      amountRaw: '73750',
      networkFeeRaw: '21000',
      networkFeeSymbol: 'POL',
      networkFeeDecimals: 18,
      expiresAt: expect.any(Number),
      evmFeeEstimate: { maximumFeeWei: '21000', amountIndependent: true }
    })
    expect(calls).toEqual([
      [
        'estimate',
        {
          assetId: EVM_ASSET_ID,
          recipient: '0x2222222222222222222222222222222222222222',
          amountRaw: '1'
        },
        { feeTier: 'fast' }
      ]
    ])
  })

  test('deducts NEAR fees and storage without adding the probe amount back into the balance', async () => {
    const rejected = []
    const client = createQuoteDepositTransferClient({
      near: {
        prepareTransfer: async intent => {
          if (BigInt(intent.amountRaw) + 720n > 1000n) throw new Error('Insufficient funds')
          return {
            graph: {
              root: {
                id: 'near-max',
                intent: {
                  feeLimit: { amountRaw: '700' },
                  networkFee: { amountRaw: '5' }
                }
              }
            },
            debit: { maximumFeeRaw: '700', storageReserveRaw: '20', attachedDepositsRaw: '0' },
            review: {
              summary: {
                schema: 'near.transaction.v1',
                fields: { actions: [{ kind: 'transfer', depositYocto: intent.amountRaw }] }
              }
            }
          }
        },
        rejectTransfer: async id => {
          rejected.push(id)
        }
      }
    })
    const source = {
      family: 'near',
      asset: { asset: { id: NEAR_ASSET_ID, kind: 'native' }, balance: { availableRaw: '1000' } },
      networkFeeAsset: { metadata: { symbol: 'NEAR', decimals: 24 } }
    }
    await expect(
      client.estimateMaximum({ source, depositAddress: 'alice.near' })
    ).resolves.toMatchObject({ amountRaw: '280', networkFeeRaw: '5', maximumFeeRaw: '700' })
    expect(rejected).toEqual(['near-max'])
  })

  test('deducts SOL transaction fees and rejects a maximum estimate with missing fee evidence', async () => {
    let fee = '700'
    const rejected = []
    const client = createQuoteDepositTransferClient({
      solana: {
        prepareTransfer: async intent => {
          if (fee && BigInt(intent.amountRaw) + BigInt(fee) > 1000n)
            throw new Error('Insufficient funds')
          return {
            graph: { root: { id: 'sol-max', intent: { feeLimit: { amountRaw: fee } } } },
            review: { summary: { schema: 'solana.transaction.v1' } }
          }
        },
        rejectTransfer: async id => {
          rejected.push(id)
        }
      }
    })
    const source = {
      family: 'solana',
      asset: {
        asset: { id: 'solana:mainnet/slip44:501', kind: 'native' },
        balance: { availableRaw: '1000' }
      },
      networkFeeAsset: { metadata: { symbol: 'SOL', decimals: 9 } }
    }
    await expect(
      client.estimateMaximum({ source, depositAddress: 'recipient' })
    ).resolves.toMatchObject({ amountRaw: '300', networkFeeRaw: '700' })
    fee = undefined
    await expect(client.estimateMaximum({ source, depositAddress: 'recipient' })).rejects.toThrow(
      'valid network fee'
    )
    expect(rejected).toEqual(['sol-max', 'sol-max'])
  })

  test('can estimate native Max even when the live fee consumes most of the source balance', async () => {
    const client = createQuoteDepositTransferClient({
      evm: {
        estimateTransferFee: async intent => {
          if (BigInt(intent.amountRaw) + 700n > 1000n) throw new Error('Insufficient funds')
          return { maximumFeeWei: '700' }
        },
        rejectTransfer: async () => {}
      }
    })
    const source = {
      family: 'evm',
      asset: { asset: { id: EVM_ASSET_ID, kind: 'native' }, balance: { availableRaw: '1000' } },
      networkFeeAsset: { metadata: { symbol: 'ETH', decimals: 18 } }
    }
    await expect(
      client.estimateMaximum({ source, depositAddress: 'recipient' })
    ).resolves.toMatchObject({ amountRaw: '125' })
  })

  for (const mode of ['main', 'private']) {
    test(`reserves actual Swap calldata gas and attached native value for ${mode} Max`, async () => {
      const source = {
        family: 'evm',
        chain: { chain: { id: 'eip155:1' } },
        asset: {
          asset: { id: EVM_ASSET_ID, kind: 'native' },
          balance: { availableRaw: '1000000' }
        },
        networkFeeAsset: { metadata: { symbol: 'ETH', decimals: 18 } }
      }
      const calls = []
      const transaction = {
        chainId: 1,
        to: '0x2222222222222222222222222222222222222222',
        from: null,
        data: '0x12345678aabb',
        value: '500100'
      }
      const client = createQuoteDepositTransferClient({
        evm: {
          estimateTransferFee: async () => {
            throw new Error('must not estimate a plain transfer')
          },
          estimateContractCallFee: async (intent, options) => {
            calls.push([intent, options])
            return { maximumFeeWei: '300000' }
          },
          rejectTransfer: async id => {
            calls.push(id)
          }
        }
      })
      const input = {
        source,
        depositAddress: transaction.to,
        evmTransaction: transaction,
        quotedAmountRaw: '500000',
        executionMode: mode,
        feeTier: 'fast'
      }
      await expect(client.estimateMaximum(input)).resolves.toMatchObject({
        amountRaw: '624900',
        networkFeeRaw: '300000'
      })
      expect(calls).toEqual([
        [
          {
            chainId: 'eip155:1',
            contractAddress: transaction.to,
            valueRaw: '500100',
            calldata: transaction.data
          },
          { executionMode: mode, feeTier: 'fast' }
        ]
      ])
      source.asset.balance.availableRaw = '100'
      await expect(client.estimateMaximum(input)).rejects.toThrow('Insufficient ETH balance')
      expect(calls.at(-1)[0].calldata).toBe(transaction.data)
      await expect(
        client.estimateMaximum({ ...input, evmTransaction: { ...transaction, chainId: 56 } })
      ).rejects.toThrow('does not match')
    })
  }

  test('estimates a plain native Swap route using its exact transfer value', async () => {
    const calls = []
    const client = createQuoteDepositTransferClient({
      evm: {
        estimateTransferFee: async intent => {
          calls.push(intent)
          return { maximumFeeWei: '63000' }
        },
        estimateContractCallFee: async () => {
          throw new Error('not a contract call')
        },
        rejectTransfer: async id => {
          calls.push(id)
        }
      }
    })
    await expect(
      client.estimateMaximum({
        source: {
          family: 'evm',
          chain: { chain: { id: 'eip155:1' } },
          asset: {
            asset: { id: EVM_ASSET_ID, kind: 'native' },
            balance: { availableRaw: '1000000' }
          },
          networkFeeAsset: { metadata: { symbol: 'ETH', decimals: 18 } }
        },
        depositAddress: '0x2222222222222222222222222222222222222222',
        quotedAmountRaw: '500000',
        evmTransaction: {
          chainId: 1,
          from: null,
          to: '0x2222222222222222222222222222222222222222',
          value: '500100',
          data: '0x'
        }
      })
    ).resolves.toMatchObject({ amountRaw: '921150' })
    expect(calls).toEqual([
      {
        assetId: EVM_ASSET_ID,
        recipient: '0x2222222222222222222222222222222222222222',
        amountRaw: '500100'
      }
    ])
  })

  test('uses the Bitcoin max coin-selection result instead of treating its balance as sendable', async () => {
    const calls = []
    const source = {
      family: 'bitcoin',
      bitcoinAddressType: 'p2tr',
      asset: {
        asset: { id: BITCOIN_ASSET_ID, kind: 'native' },
        balance: { availableRaw: '100000' }
      },
      networkFeeAsset: { metadata: { symbol: 'BTC', decimals: 8 } }
    }
    const client = createQuoteDepositTransferClient({
      evm: {
        prepareTransfer: async () => {
          throw new Error('unexpected EVM prepare')
        },
        rejectTransfer: async () => {
          throw new Error('unexpected EVM reject')
        }
      },
      bitcoin: {
        prepareTransfer: async (intent, options) => {
          calls.push(['prepare', intent, options])
          return {
            graph: {
              root: {
                id: 'transaction:bitcoin:max',
                intent: { primaryAmount: { amountRaw: '99860' } }
              }
            },
            review: {
              summary: { schema: 'bitcoin.psbt.v1', fields: { feeSats: '140' } }
            }
          }
        },
        rejectTransfer: async transactionId => {
          calls.push(['reject', transactionId])
          return { root: { id: transactionId } }
        }
      }
    })

    await expect(
      client.estimateMaximum({ source, depositAddress: 'bc1qdestination', feeTier: 'low' })
    ).resolves.toEqual({
      amountRaw: '99860',
      networkFeeRaw: '140',
      networkFeeSymbol: 'BTC',
      networkFeeDecimals: 8
    })
    expect(calls).toEqual([
      [
        'prepare',
        { recipient: 'bc1qdestination', amount: { mode: 'max' } },
        { bitcoinAddressType: 'p2tr', feeTier: 'low' }
      ],
      ['reject', 'transaction:bitcoin:max']
    ])
  })

  test('resolves only exact supported wallet assets with an active refund address', () => {
    const evm = resolveWalletOwnedQuoteAsset(
      token('nep141:eth.omft.near', 'eth', 18),
      portfolio(),
      receiveTargets,
      mappings
    )
    expect(evm).toMatchObject({
      family: 'evm',
      sourceAssetId: 'nep141:eth.omft.near',
      refundAddress: '0x1111111111111111111111111111111111111111',
      networkFeeAsset: { asset: { id: EVM_ASSET_ID }, metadata: { symbol: 'ETH', decimals: 18 } }
    })

    expect(
      resolveWalletOwnedQuoteAsset(
        token('nep141:eth.omft.near', 'eth', 6),
        portfolio(),
        receiveTargets,
        mappings
      )
    ).toBeNull()
    expect(
      resolveWalletOwnedQuoteAsset(
        token('nep141:unknown.omft.near', 'eth', 18),
        portfolio(),
        receiveTargets,
        mappings
      )
    ).toBeNull()
  })

  test('keeps a mapped receive-only asset available as a destination without offering deposits', () => {
    const readOnlyChain = {
      id: 'tron:mainnet',
      family: 'tron',
      capabilities: { transaction: { status: 'unavailable' } }
    }
    const readOnlyAsset = {
      asset: { id: 'tron:mainnet/slip44:195', chainId: readOnlyChain.id, kind: 'native' },
      metadata: { symbol: 'TRX', decimals: 6 }
    }
    const readOnlyToken = token('nep141:trx.omft.near', 'tron', 6)
    const readOnlyTarget = { chain: readOnlyChain, kind: 'tron', address: 'TTestAddress' }
    const snapshot = portfolio()
    const extendedPortfolio = {
      ...snapshot,
      chains: [...snapshot.chains, { chain: readOnlyChain }],
      assets: [...snapshot.assets, readOnlyAsset]
    }
    const targets = { ...receiveTargets, targets: [...receiveTargets.targets, readOnlyTarget] }
    const assetMappings = [
      ...mappings,
      { assetId: readOnlyAsset.asset.id, protocolAssetId: readOnlyToken.assetId }
    ]

    const resolve = candidate =>
      resolveWalletOwnedQuoteAsset(candidate, extendedPortfolio, targets, assetMappings)
    expect(resolve(readOnlyToken)).toBeNull()
    expect(resolve(token('nep141:eth.omft.near', 'eth', 18))).toMatchObject({ family: 'evm' })
    expect(
      resolveWalletQuoteReceiveTarget(readOnlyToken, extendedPortfolio, targets, assetMappings)
    ).toEqual(readOnlyTarget)
  })

  test('selects an exact Main or Private EVM balance and binds the Private Execution Address', () => {
    const source = {
      family: 'evm',
      chain: { chain: ethereum },
      refundAddress: '0x1111111111111111111111111111111111111111',
      asset: {
        asset: { id: USER_TOKEN_ASSET_ID, kind: 'token' },
        balance: {
          totalRaw: '700',
          spendableRaw: '700',
          availableRaw: '700',
          pendingRaw: '0',
          mainRaw: '500',
          privateRaw: '200'
        }
      },
      networkFeeAsset: {
        asset: { id: EVM_ASSET_ID, kind: 'native' },
        balance: {
          totalRaw: '70',
          spendableRaw: '70',
          availableRaw: '70',
          pendingRaw: '0',
          mainRaw: '50',
          privateRaw: '20'
        }
      }
    }

    expect(selectWalletOwnedQuoteAssetExecution(source, 'main')).toMatchObject({
      refundAddress: '0x1111111111111111111111111111111111111111',
      asset: { balance: { availableRaw: '500' } },
      networkFeeAsset: { balance: { availableRaw: '50' } }
    })
    expect(
      selectWalletOwnedQuoteAssetExecution(
        source,
        'private',
        new Map([[EVM_CHAIN_ID, '0x9999999999999999999999999999999999999999']])
      )
    ).toMatchObject({
      refundAddress: '0x9999999999999999999999999999999999999999',
      asset: { balance: { availableRaw: '200' } },
      networkFeeAsset: { balance: { availableRaw: '20' } }
    })
    expect(selectWalletOwnedQuoteAssetExecution(source, 'private')).toBeNull()
    expect(
      selectWalletOwnedQuoteAssetExecution(
        source,
        'private',
        new Map([[BSC_CHAIN_ID, `0x${'9'.repeat(40)}`]])
      )
    ).toBeNull()
  })

  test('lists every wallet-owned Intents source without admitting unsupported chains or assets', () => {
    const tokens = [
      token('nep141:zec.omft.near', 'zec', 8),
      token('nep141:eth.omft.near', 'eth', 18),
      token('nep141:btc.omft.near', 'btc', 8),
      {
        ...token(USER_TOKEN_PROTOCOL_ASSET, 'eth', 6),
        contractAddress: USER_TOKEN_CONTRACT
      },
      token('nep141:sol.omft.near', 'sol', 9),
      token('nep141:unknown.omft.near', 'eth', 18),
      token('nep141:eth.omft.near', 'eth', 6)
    ]

    expect(
      listWalletSwapSourceTokens(tokens, portfolio(), receiveTargets, {
        includeZcash: true,
        mappings
      }).map(candidate => `${candidate.blockchain}:${candidate.assetId}:${candidate.decimals}`)
    ).toEqual([
      'zec:nep141:zec.omft.near:8',
      'eth:nep141:eth.omft.near:18',
      'btc:nep141:btc.omft.near:8',
      `eth:${USER_TOKEN_PROTOCOL_ASSET}:6`
    ])
    expect(
      listWalletSwapSourceTokens(tokens, portfolio(), receiveTargets, {
        includeZcash: false,
        mappings
      }).map(candidate => candidate.blockchain)
    ).toEqual(['eth', 'btc', 'eth'])
  })

  test('resolves a selected NEAR catalog token at zero when the portfolio omitted it', () => {
    const eth = {
      ...token('nep141:eth.bridge.near', 'near', 18),
      rheaChainId: 'near',
      contractAddress: 'eth.bridge.near',
      symbol: 'ETH'
    }
    const model = portfolio()
    expect(resolveWalletOwnedQuoteAsset(eth, model, receiveTargets, mappings)).toBeNull()
    expect(
      listWalletSwapSourceTokens([eth], model, receiveTargets, {
        includeZcash: false,
        mappings
      })
    ).toEqual([])
    expect(
      resolveSelectedWalletOwnedQuoteAsset(eth, model, receiveTargets, mappings)
    ).toMatchObject({
      family: 'near',
      sourceAssetId: 'nep141:eth.bridge.near',
      refundAddress: 'alice.near',
      asset: {
        asset: { id: `${NEAR_CHAIN_ID}/nep141:eth.bridge.near` },
        metadata: { decimals: 18 },
        balance: {
          availableRaw: '0',
          mainRaw: '0',
          privateOnchainRaw: '0'
        }
      },
      networkFeeAsset: { asset: { id: NEAR_ASSET_ID } }
    })

    const held = {
      asset: {
        id: `${NEAR_CHAIN_ID}/nep141:eth.bridge.near`,
        chainId: NEAR_CHAIN_ID,
        namespace: 'nep141',
        reference: 'eth.bridge.near',
        kind: 'token'
      },
      metadata: { symbol: 'ETH', decimals: 18 },
      balance: {
        availableRaw: '2963',
        mainRaw: '2963',
        privateOnchainRaw: '0'
      }
    }
    model.assets.push(held)
    expect(
      resolveSelectedWalletOwnedQuoteAsset(eth, model, receiveTargets, mappings)?.asset.balance
        .availableRaw
    ).toBe('2963')
  })

  test('resolves a managed destination address even when the destination Token is not enabled', () => {
    const target = resolveWalletQuoteReceiveTarget(
      {
        ...token('nep141:bsc-near.omft.near', 'bsc', 18),
        symbol: 'NEAR'
      },
      portfolio(),
      receiveTargets,
      mappings
    )

    expect(target).toMatchObject({
      kind: 'evm',
      address: '0x2222222222222222222222222222222222222222',
      chain: { id: BSC_CHAIN_ID }
    })

    const customTarget = {
      chain: { id: 'eip155:999' },
      kind: 'evm',
      address: '0x3333333333333333333333333333333333333333'
    }
    const customToken = {
      ...token(`eip155:999/erc20:${USER_TOKEN_CONTRACT}`, 'hyperevm', 18),
      rheaChainId: '999',
      contractAddress: USER_TOKEN_CONTRACT
    }
    const customTargets = { ...receiveTargets, targets: [...receiveTargets.targets, customTarget] }
    expect(
      resolveWalletQuoteReceiveTarget(customToken, portfolio(), customTargets, mappings)
    ).toEqual(customTarget)
    expect(
      resolveWalletQuoteReceiveTarget(customToken, portfolio(), receiveTargets, mappings)
    ).toBeNull()
    expect(
      resolveWalletQuoteReceiveTarget(
        customToken,
        portfolio(),
        { ...customTargets, accountId: 'other' },
        mappings
      )
    ).toBeNull()
    expect(
      resolveWalletQuoteReceiveTarget(
        { ...customToken, assetId: 'nep141:eth.omft.near' },
        portfolio(),
        customTargets,
        mappings
      )
    ).toBeNull()
  })

  test('resolves the active wallet address for a native NEAR RHEA destination', () => {
    const target = resolveWalletQuoteReceiveTarget(
      {
        ...token('nep141:wrap.near', 'near', 24),
        contractAddress: null
      },
      portfolio(),
      receiveTargets,
      mappings
    )

    expect(target).toMatchObject({
      kind: 'near',
      address: 'alice.near',
      chain: { id: NEAR_CHAIN_ID }
    })
  })

  test('allows Private swap destinations at the Account EVM Main or PEA address', () => {
    const evm = {
      ...token('nep141:eth.omft.near', 'eth', 18),
      rheaChainId: '1',
      sources: ['nearintents']
    }
    const zec = {
      ...token('nep141:zec.omft.near', 'zec', 8),
      rheaChainId: 'zcash',
      sources: ['nearintents']
    }
    const privateAddresses = new Map([[EVM_CHAIN_ID, '0x3333333333333333333333333333333333333333']])

    expect(
      isPrivateSwapDestinationSupported(evm, portfolio(), receiveTargets, privateAddresses)
    ).toBe(true)
    expect(
      isPrivateSwapDestinationSupported(
        { ...evm, sources: [] },
        portfolio(),
        receiveTargets,
        privateAddresses
      )
    ).toBe(true)
    expect(
      isPrivateSwapDestinationSupported(evm, portfolio(), receiveTargets, new Map(), 'main')
    ).toBe(true)
    expect(
      isPrivateSwapDestinationSupported(zec, portfolio(), receiveTargets, privateAddresses)
    ).toBe(false)
    expect(
      isPrivateSwapDestinationSupported(zec, portfolio(), receiveTargets, privateAddresses, 'main')
    ).toBe(false)
    expect(
      isPrivateSwapDestinationSupported(
        zec,
        portfolio(),
        receiveTargets,
        privateAddresses,
        'private',
        { shielded: 'u1own', transparent: 't1own' }
      )
    ).toBe(true)
    expect(
      isPrivateSwapDestinationSupported(
        evm,
        portfolio(),
        receiveTargets,
        new Map([[EVM_CHAIN_ID, '0x1111111111111111111111111111111111111111']])
      )
    ).toBe(false)
  })

  test('restores an approval only for its original EVM owner and an approval-capable chain', () => {
    const asset = { ...token(USER_TOKEN_PROTOCOL_ASSET, 'eth', 6), rheaChainId: '1' }
    const account = {
      ...depositAccount({ kind: 'software' }),
      networks: [{ chain: ethereum, addresses: [] }]
    }
    const record = {
      owner: receiveTargets.targets[0].address,
      chainId: EVM_CHAIN_ID,
      network: 'mainnet',
      sourceMode: 'main'
    }
    const restore = (changes, current = account) =>
      canRestoreSwapApprovalSource(
        { ...record, ...changes },
        asset,
        current,
        portfolio(),
        receiveTargets,
        new Map()
      )
    expect(restore({})).toBe(true)
    expect(restore({ owner: `0x${'ab'.repeat(20)}` })).toBe(false)
    expect(restore({ chainId: BSC_CHAIN_ID })).toBe(false)
    expect(restore({}, { ...account, networks: [] })).toBe(false)
  })

  test('restores only the reviewed managed recipient for a private swap approval', () => {
    const evm = { ...token('nep141:eth.omft.near', 'eth', 18), rheaChainId: '1' }
    const zec = { ...token('nep141:zec.omft.near', 'zec', 8), rheaChainId: 'zcash' }
    const privateAddress = `0x${'ab'.repeat(20)}`
    const restore = (asset, recipientAddress, customRecipient = false) =>
      resolveSwapApprovalDestination(
        { destinationMode: 'private', recipientAddress, customRecipient },
        asset,
        portfolio(),
        receiveTargets,
        new Map([[EVM_CHAIN_ID, privateAddress]]),
        [
          { type: 'shielded', address: 'u1own' },
          { type: 'transparent', address: 't1own' }
        ]
      )
    expect(restore(evm, `0x${'AB'.repeat(20)}`)).not.toBeNull()
    expect(restore(evm, privateAddress, true)).toBeNull()
    expect(restore(evm, `0x${'11'.repeat(20)}`)).toBeNull()
    expect(restore(zec, 'u1own')).toEqual({ zcashType: 'shielded' })
    expect(restore(zec, 't1own')).toBeNull()
  })

  test('builds a same-asset quote pair for a wallet ERC-20 absent from the RHEA catalog', () => {
    const model = portfolio()
    model.assets[0].balance = { mainRaw: '1000000000000000000' }
    model.assets[1].balance = { mainRaw: '1000000' }
    const pair = resolvePublicPrivateSendQuotePair({
      assetId: USER_TOKEN_ASSET_ID,
      chainId: EVM_CHAIN_ID,
      sender: receiveTargets.targets[0].address,
      portfolio: model,
      receiveTargets,
      sourceTokens: [],
      destinationTokens: []
    })
    expect(pair?.sourceToken).toMatchObject({
      rheaChainId: '1',
      rheaAddress: USER_TOKEN_CONTRACT,
      decimals: 6,
      sources: []
    })
    expect(pair?.destinationToken).toBe(pair?.sourceToken)

    const mismatchedCatalogToken = {
      ...pair.sourceToken,
      contractAddress: '0x4444444444444444444444444444444444444444'
    }
    const withMismatchedCatalog = resolvePublicPrivateSendQuotePair({
      assetId: USER_TOKEN_ASSET_ID,
      chainId: EVM_CHAIN_ID,
      sender: receiveTargets.targets[0].address,
      portfolio: model,
      receiveTargets,
      sourceTokens: [mismatchedCatalogToken],
      destinationTokens: []
    })
    expect(withMismatchedCatalog?.sourceToken.rheaAddress).toBe(USER_TOKEN_CONTRACT)
    expect(withMismatchedCatalog?.sourceToken.contractAddress).toBe(USER_TOKEN_CONTRACT)
  })

  test('pairs a NEAR mainnet asset with its direct catalog token', () => {
    const model = portfolioWithWrappedNear()
    const usdtAssetId = `${NEAR_CHAIN_ID}/nep141:usdt.tether-token.near`
    model.assets.push({
      asset: {
        id: usdtAssetId,
        chainId: NEAR_CHAIN_ID,
        namespace: 'nep141',
        reference: 'usdt.tether-token.near',
        kind: 'token'
      },
      metadata: { symbol: 'USDT', decimals: 6 }
    })
    for (const asset of model.assets) {
      if (asset.asset.chainId === NEAR_CHAIN_ID) asset.balance = { mainRaw: '1000' }
    }
    const native = nearWrapCatalogRow(true)
    const wrapped = nearWrapCatalogRow(false)
    const usdt = {
      ...token('nep141:usdt.tether-token.near', 'near', 6),
      tokenListChainId: 900001,
      rheaChainId: 'near',
      rheaAddress: 'usdt.tether-token.near',
      contractAddress: 'usdt.tether-token.near',
      isNative: false,
      symbol: 'USDT',
      sources: []
    }
    const nearPair = (
      assetId,
      sourceTokens = [native, wrapped, usdt],
      destinationTokens = sourceTokens
    ) =>
      resolvePublicPrivateSendQuotePair({
        assetId,
        chainId: NEAR_CHAIN_ID,
        sender: 'alice.near',
        portfolio: model,
        receiveTargets,
        sourceTokens,
        destinationTokens
      })
    const nativePair = nearPair(NEAR_ASSET_ID)
    expect(nativePair?.sourceToken).toBe(native)
    expect(nativePair?.destinationToken).toBe(native)
    expect(nearPair(WNEAR_ASSET_ID)?.sourceToken).toBe(wrapped)
    expect(nearPair(usdtAssetId)?.sourceToken).toBe(usdt)
    expect(nearPair(NEAR_ASSET_ID, [native], [])?.destinationToken).toBe(native)
    expect(
      resolvePublicPrivateSendQuotePair({
        assetId: NEAR_ASSET_ID,
        chainId: NEAR_CHAIN_ID,
        sender: 'Alice.near',
        portfolio: model,
        receiveTargets,
        sourceTokens: [native],
        destinationTokens: [native]
      })
    ).toBeNull()
    const bridgeAssetId = `${NEAR_CHAIN_ID}/nep141:usdc.omft.near`
    model.assets.push({
      asset: {
        id: bridgeAssetId,
        chainId: NEAR_CHAIN_ID,
        namespace: 'nep141',
        reference: 'usdc.omft.near',
        kind: 'token'
      },
      metadata: { symbol: 'USDC', decimals: 6 },
      balance: { mainRaw: '1' }
    })
    expect(
      resolvePublicPrivateSendQuotePair({
        assetId: bridgeAssetId,
        chainId: NEAR_CHAIN_ID,
        sender: 'alice.near',
        portfolio: model,
        receiveTargets,
        sourceTokens: [
          {
            ...token('nep141:usdc.omft.near', 'near', 6),
            rheaChainId: 'near',
            rheaAddress: 'usdc.omft.near',
            contractAddress: 'usdc.omft.near',
            isNative: false,
            symbol: 'USDC',
            sources: []
          }
        ],
        destinationTokens: []
      })
    ).toBeNull()

    const amountRaw = `1${'0'.repeat(24)}`
    const previewInput = {
      network: 'mainnet',
      walletId: 'wallet:test',
      accountId: 'account:test',
      endpointKey: 'rpc',
      portfolioWalletId: 'wallet:test',
      portfolioAccountId: 'account:test',
      assetId: NEAR_ASSET_ID,
      assetReference: '397',
      assetDecimals: 24,
      chainId: NEAR_CHAIN_ID,
      sender: 'alice.near',
      recipient: 'bob.near',
      amount: '1',
      amountRaw,
      slippage: 1,
      quoteMode: 'best-price',
      feeSelectionKey: 'standard',
      sourceToken: nativePair.sourceToken,
      destinationToken: nativePair.destinationToken
    }
    const preview = buildPublicPrivateSendPreviewRequest(previewInput)
    expect(preview?.request).toMatchObject({
      fromChain: 'near',
      toChain: 'near',
      sender: 'alice.near',
      recipient: 'bob.near',
      confidentiality: 'basic',
      amountIn: amountRaw,
      swapType: 'EXACT_INPUT'
    })
    const coverPreview = buildPublicPrivateSendPreviewRequest({
      ...previewInput,
      swapType: 'EXACT_OUTPUT'
    })
    expect(coverPreview?.request).toMatchObject({
      fromChain: 'near',
      toChain: 'near',
      sender: 'alice.near',
      recipient: 'bob.near',
      confidentiality: 'basic',
      amountIn: amountRaw,
      swapType: 'EXACT_OUTPUT'
    })
    expect(coverPreview?.key).not.toBe(preview.key)
    expect(JSON.parse(preview.key).slice(8, 10)).toEqual(['alice.near', 'bob.near'])
    const switched = { ...previewInput, accountId: 'account:other' }
    expect(createPublicPrivateSendPreviewKey(switched)).toBeNull()
    const nextKey = createPublicPrivateSendPreviewKey({
      ...switched,
      portfolioAccountId: switched.accountId
    })
    expect(nextKey).not.toBeNull()
    expect(nextKey).not.toBe(preview.key)
    expect(createPublicPrivateSendPreviewKey({ ...previewInput, sender: 'Alice.near' })).toBeNull()
    const evmSender = `0x${'A'.repeat(40)}`
    const evmRecipient = `0x${'B'.repeat(40)}`
    const evmKey = createPublicPrivateSendPreviewKey({
      network: 'mainnet',
      walletId: 'wallet:test',
      accountId: 'account:test',
      endpointKey: 'rpc',
      portfolioWalletId: 'wallet:test',
      portfolioAccountId: 'account:test',
      assetId: EVM_ASSET_ID,
      assetReference: '60',
      assetDecimals: 18,
      chainId: EVM_CHAIN_ID,
      sender: evmSender,
      recipient: evmRecipient,
      amountRaw: '1',
      slippage: 1,
      quoteMode: 'fast',
      feeSelectionKey: 'standard'
    })
    expect(evmKey).toContain(evmSender.toLowerCase())
    expect(evmKey).not.toContain(evmSender)
    expect(evmKey).toContain(evmRecipient)
  })

  test('maps an Asset details wallet ID back to its Intents Swap source', () => {
    const eth = token('nep141:eth.omft.near', 'eth', 18)
    expect(
      resolveWalletSwapSourceToken(
        EVM_ASSET_ID,
        [token('nep141:zec.omft.near', 'zec', 8), eth],
        portfolio(),
        receiveTargets,
        mappings
      )
    ).toEqual(eth)
    expect(resolveWalletSwapSourceToken(EVM_ASSET_ID, [eth], null, null, mappings)).toEqual(eth)

    const contract = '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'
    const walletAssetId = `${BSC_CHAIN_ID}/erc20:${contract}`
    const bsc = portfolio()
    bsc.chains.push({
      chain: {
        id: BSC_CHAIN_ID,
        family: 'evm',
        capabilities: { transaction: { status: 'available' } }
      }
    })
    bsc.assets.push(
      {
        asset: { id: `${BSC_CHAIN_ID}/slip44:714`, chainId: BSC_CHAIN_ID, kind: 'native' },
        metadata: { symbol: 'BNB', decimals: 18 }
      },
      {
        asset: {
          id: walletAssetId,
          chainId: BSC_CHAIN_ID,
          namespace: 'erc20',
          reference: contract,
          kind: 'token'
        },
        metadata: { symbol: 'USDC', decimals: 18 }
      }
    )
    const deprecated = {
      ...token('nep245:v2_1.omni.hot.tg:56_2w93GqMcEmQFDru84j3HZZWt557r', 'bsc', 18),
      contractAddress: contract,
      symbol: 'USDC(DEPRECATED)',
      rheaChainId: '56',
      rheaAddress: contract
    }
    const current = {
      ...deprecated,
      assetId: `nep141:bnb-${contract}.omdep.near`,
      symbol: 'USDC'
    }
    const available = mergeTokenCatalogs([current, deprecated])
    expect(resolveWalletSwapSourceToken(walletAssetId, available, bsc, receiveTargets)).toEqual(
      current
    )
  })

  test('binds an exact user-added EVM Token as a wallet destination', () => {
    const source = resolveWalletOwnedQuoteAsset(
      token('nep141:eth.omft.near', 'eth', 18),
      portfolio(),
      receiveTargets,
      mappings
    )
    const destinationToken = {
      ...token(USER_TOKEN_PROTOCOL_ASSET, 'eth', 6),
      contractAddress: USER_TOKEN_CONTRACT
    }
    const destination = resolveWalletOwnedQuoteAsset(
      destinationToken,
      portfolio(),
      receiveTargets,
      mappings
    )
    const binding = createNearIntentsSwapBinding({
      source,
      destination,
      tokenIn: token('nep141:eth.omft.near', 'eth', 18),
      tokenOut: destinationToken,
      amountInRaw: '1000000000000000',
      recipient: '0x1111111111111111111111111111111111111111',
      quote: {
        amountIn: '1000000000000000',
        amountOut: '900000',
        minAmountOut: '895000',
        amountInFormatted: '0.001',
        amountOutFormatted: '0.9',
        depositAddress: '0x2222222222222222222222222222222222222222',
        deadline: '2026-08-11T01:00:00.000Z'
      },
      now: Date.parse('2026-08-11T00:00:00.000Z')
    })

    expect(binding.destination).toEqual({
      chainId: EVM_CHAIN_ID,
      assetId: USER_TOKEN_ASSET_ID,
      protocolAssetId: USER_TOKEN_PROTOCOL_ASSET,
      recipient: '0x1111111111111111111111111111111111111111',
      expectedAmountRaw: '900000',
      minimumAmountRaw: '895000'
    })
  })

  test('binds a canonical Base source to its Intents protocol ID and Shield recipient', () => {
    const assetId = 'eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
    const protocolAssetId = 'nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near'
    const recipient =
      'u1nvgt6yr35mhc9wdf4wckvl38476vqy96dx3cwkfdwy4jet9300l5v8l2yg27ql7w9qwm0lf8kncnj9nus4mgete06j3cu3mhrqvstg6swvdya6xgzwhh6a9xxdhxkavvvmztqeuaurjtqfk3dzetuzgnu0zjvmdpe8ehvj53sy6yhzxj'
    const source = {
      sourceAssetId: assetId,
      refundAddress: '0x1111111111111111111111111111111111111111',
      chain: { chain: { id: 'eip155:8453' } },
      asset: { metadata: { decimals: 6 }, asset: { id: assetId } }
    }
    const binding = createNearIntentsSwapBinding({
      source,
      tokenIn: token(assetId, 'base', 6),
      tokenOut: token('nep141:zec.omft.near', 'zec', 8),
      originProtocolAssetId: protocolAssetId,
      amountInRaw: '100000000',
      recipient,
      quote: {
        amountIn: '100000000',
        amountOut: '11000000',
        minAmountOut: '10900000',
        depositAddress: '0x2222222222222222222222222222222222222222',
        deadline: new Date(Date.now() + 600_000).toISOString()
      }
    })
    expect(binding.origin).toMatchObject({ assetId, protocolAssetId })
    expect(binding.destination).toMatchObject({
      assetId: ZCASH_ASSET_ID,
      protocolAssetId: 'nep141:zec.omft.near',
      recipient
    })
  })

  test('routes EVM quote deposits through prepare, fingerprint-bound approve, and reject', async context => {
    const calls = []
    const evmReview = review('transaction:evm:quote')
    const client = createQuoteDepositTransferClient({
      evm: {
        prepareTransfer: async (intent, protocol) => {
          calls.push(['prepare', intent, protocol])
          return evmReview
        },
        rejectTransfer: async transactionId => {
          calls.push(['reject', transactionId])
          return { root: { id: transactionId } }
        }
      },
      bitcoin: {
        prepareTransfer: async () => {
          throw new Error('unexpected Bitcoin prepare')
        },
        rejectTransfer: async () => {
          throw new Error('unexpected Bitcoin reject')
        }
      }
    })
    const source = resolveWalletOwnedQuoteAsset(
      token('nep141:eth.omft.near', 'eth', 18),
      portfolio(),
      receiveTargets,
      mappings
    )
    expect(source).not.toBeNull()

    const binding = nearIntentsBinding(
      source,
      '0x2222222222222222222222222222222222222222',
      '1000000000000000'
    )
    const prepared = await client.prepare({
      source,
      depositAddress: '0x2222222222222222222222222222222222222222',
      amountRaw: '1000000000000000',
      nearIntentsBinding: binding,
      executionMode: 'private'
    })
    const scope = bindApproval(context, prepared, calls, 'private')
    await expect(
      client.approve(prepared, { ...scope, accountId: 'account:other' }, 'private')
    ).rejects.toThrow(/Unknown or ambiguous/)
    await expect(client.approve(prepared, scope, 'main')).rejects.toThrow(
      /Transfer review does not match/
    )
    await client.approve(prepared, scope, 'private')
    await client.reject(prepared)

    expect(calls).toEqual([
      [
        'prepare',
        {
          assetId: EVM_ASSET_ID,
          recipient: '0x2222222222222222222222222222222222222222',
          amountRaw: '1000000000000000'
        },
        { nearIntentsBinding: binding, executionMode: 'private' }
      ],
      ['approve', 'transaction:evm:quote', 'a'.repeat(64)],
      ['reject', 'transaction:evm:quote']
    ])
  })

  test('binds the exact quote assets, amounts, recipient, refund target, and deadline', () => {
    const source = resolveWalletOwnedQuoteAsset(
      token('nep141:eth.omft.near', 'eth', 18),
      portfolio(),
      receiveTargets,
      mappings
    )
    const deadline = '2026-08-11T01:00:00.000Z'
    const binding = createNearIntentsSwapBinding({
      source,
      tokenIn: token('nep141:eth.omft.near', 'eth', 18),
      tokenOut: token('nep141:zec.omft.near', 'zec', 8),
      amountInRaw: '1000000000000000',
      recipient: 'u1destination',
      quote: {
        amountIn: '1000000000000000',
        amountOut: '900000',
        minAmountOut: '895000',
        amountInFormatted: '0.001',
        amountOutFormatted: '0.009',
        depositAddress: '0x2222222222222222222222222222222222222222',
        deadline
      },
      now: Date.parse('2026-08-11T00:00:00.000Z')
    })

    expect(binding).toEqual({
      schemaVersion: 1,
      provider: 'near-intents',
      kind: 'swap',
      depositAddress: '0x2222222222222222222222222222222222222222',
      refundAddress: '0x1111111111111111111111111111111111111111',
      expiresAt: Date.parse(deadline),
      origin: {
        chainId: EVM_CHAIN_ID,
        assetId: EVM_ASSET_ID,
        protocolAssetId: 'nep141:eth.omft.near'
      },
      destination: {
        chainId: ZCASH_CHAIN_ID,
        assetId: ZCASH_ASSET_ID,
        protocolAssetId: 'nep141:zec.omft.near',
        recipient: 'u1destination',
        expectedAmountRaw: '900000',
        minimumAmountRaw: '895000'
      }
    })
  })

  test('binds the Optimism ETH to Monad MON route with the configured destination', () => {
    const source = {
      family: 'evm',
      sourceAssetId: 'nep245:v2_1.omni.hot.tg:10_11111111111111111111',
      asset: {
        asset: { id: OPTIMISM_ETH_ASSET_ID, chainId: OPTIMISM_CHAIN_ID, kind: 'native' },
        metadata: { symbol: 'ETH', decimals: 18 }
      },
      networkFeeAsset: {
        asset: { id: OPTIMISM_ETH_ASSET_ID, chainId: OPTIMISM_CHAIN_ID, kind: 'native' },
        metadata: { symbol: 'ETH', decimals: 18 }
      },
      chain: {
        chain: {
          id: OPTIMISM_CHAIN_ID,
          family: 'evm',
          capabilities: { transaction: { status: 'available' } }
        }
      },
      refundAddress: '0xa22a000000000000000000000000000000921d85'
    }
    const deadline = '2026-08-28T07:49:25.501Z'
    const binding = createNearIntentsSwapBinding({
      source,
      destination: {
        sourceAssetId: 'nep245:v2_1.omni.hot.tg:143_11111111111111111111',
        asset: {
          asset: { id: MONAD_ASSET_ID, chainId: MONAD_CHAIN_ID, kind: 'native' },
          metadata: { symbol: 'MON', decimals: 18 }
        }
      },
      tokenIn: token(source.sourceAssetId, 'op', 18),
      tokenOut: token('nep245:v2_1.omni.hot.tg:143_11111111111111111111', 'monad', 18),
      amountInRaw: '100000000000000',
      recipient: source.refundAddress,
      quote: {
        amountIn: '100000000000000',
        amountOut: '8297834135987235798',
        minAmountOut: '8293685218919242180',
        amountInFormatted: '0.0001',
        amountOutFormatted: '8.297834135987235798',
        depositAddress: '0x555b0000000000000000000000000000006e64fc',
        deadline
      },
      now: Date.parse('2026-08-25T07:49:25.501Z')
    })

    expect(binding.origin).toMatchObject({
      chainId: OPTIMISM_CHAIN_ID,
      assetId: OPTIMISM_ETH_ASSET_ID
    })
    expect(binding.destination).toMatchObject({
      chainId: MONAD_CHAIN_ID,
      assetId: MONAD_ASSET_ID,
      protocolAssetId: 'nep245:v2_1.omni.hot.tg:143_11111111111111111111'
    })
  })

  test('rejects a quote with a mismatched source amount or expired deadline', () => {
    const source = resolveWalletOwnedQuoteAsset(
      token('nep141:eth.omft.near', 'eth', 18),
      portfolio(),
      receiveTargets,
      mappings
    )
    const create = overrides =>
      createNearIntentsSwapBinding({
        source,
        tokenIn: token('nep141:eth.omft.near', 'eth', 18),
        tokenOut: token('nep141:zec.omft.near', 'zec', 8),
        amountInRaw: '1000',
        recipient: 'u1destination',
        quote: {
          amountIn: '1000',
          amountOut: '900',
          minAmountOut: '895',
          amountInFormatted: '0.000000000000001',
          amountOutFormatted: '0.000009',
          depositAddress: '0x2222222222222222222222222222222222222222',
          deadline: '2026-08-11T01:00:00.000Z',
          ...overrides
        },
        now: Date.parse('2026-08-11T00:00:00.000Z')
      })

    expect(() => create({ amountIn: '999' })).toThrow(/does not match/)
    expect(() => create({ deadline: '2026-08-10T23:59:59.000Z' })).toThrow(/expired/)
  })

  test('routes Bitcoin quote deposits as exact-value PSBT transfers', async context => {
    const calls = []
    const bitcoinReview = review('transaction:bitcoin:quote', 'b'.repeat(64))
    const client = createQuoteDepositTransferClient({
      evm: {
        prepareTransfer: async () => {
          throw new Error('unexpected EVM prepare')
        },
        rejectTransfer: async () => {
          throw new Error('unexpected EVM reject')
        }
      },
      bitcoin: {
        prepareTransfer: async (intent, protocol) => {
          calls.push(['prepare', intent, protocol])
          return bitcoinReview
        },
        rejectTransfer: async transactionId => ({ root: { id: transactionId } })
      }
    })
    const taprootTargets = {
      ...receiveTargets,
      targets: receiveTargets.targets.map(target =>
        target.kind === 'bitcoin'
          ? { ...target, addressType: 'p2tr', address: 'bc1psource' }
          : target
      )
    }
    const source = resolveWalletOwnedQuoteAsset(
      token('nep141:btc.omft.near', 'btc', 8),
      portfolio(),
      taprootTargets,
      mappings
    )
    expect(source).not.toBeNull()

    const binding = nearIntentsBinding(source, 'bc1qdestination', '1200')
    const deposit = {
      source,
      depositAddress: 'bc1qdestination',
      amountRaw: '1200',
      nearIntentsBinding: binding
    }
    const privateDeposit = { ...deposit, executionMode: 'private' }
    await expect(client.estimateMaximum(privateDeposit)).rejects.toThrow(/public account/)
    await expect(client.prepare(privateDeposit)).rejects.toThrow(/public account/)
    const prepared = await client.prepare(deposit)
    const scope = bindApproval(context, prepared, calls, 'main')
    await client.approve(prepared, scope, 'main')

    expect(calls).toEqual([
      [
        'prepare',
        {
          recipient: 'bc1qdestination',
          amount: { mode: 'exact', valueSats: '1200' }
        },
        { nearIntentsBinding: binding, bitcoinAddressType: 'p2tr' }
      ],
      ['approve', 'transaction:bitcoin:quote', 'b'.repeat(64)]
    ])
  })

  test('rejects unsupported and mismatched quote routes before invoking a wallet', async context => {
    const calls = []
    const previousChrome = globalThis.chrome
    context.after(() => {
      globalThis.chrome = previousChrome
    })
    globalThis.chrome = { runtime: { sendMessage: async message => calls.push(message.type) } }
    const { keyDomainId: walletId, accountId } = portfolio().scope
    const scope = { network: 'mainnet', walletId, accountId }
    const wallet = {
      prepareTransfer: async () => calls.push('prepare'),
      rejectTransfer: async () => calls.push('reject')
    }
    const client = createQuoteDepositTransferClient({ bitcoin: wallet, evm: wallet })
    const source = resolveWalletOwnedQuoteAsset(
      token('nep141:eth.omft.near', 'eth', 18),
      portfolio(),
      receiveTargets,
      mappings
    )
    const depositAddress = '0x2222222222222222222222222222222222222222'
    const input = { source, depositAddress, amountRaw: '1' }
    const binding = nearIntentsBinding(source, depositAddress, '1')
    for (const family of ['zcash', 'unknown', 'constructor', 'bitcoin']) {
      const invalid = { ...input, source: { ...source, family } }
      await expect(client.estimateMaximum(invalid)).rejects.toThrow(/unavailable/)
      await expect(client.prepare({ ...invalid, nearIntentsBinding: binding })).rejects.toThrow(
        /unavailable/
      )
      const prepared = { family, source, review: review('transaction:evm:quote') }
      await expect(client.approve(prepared, scope, 'main')).rejects.toThrow(/unavailable/)
      await expect(client.reject(prepared)).rejects.toThrow(/unavailable/)
    }
    const mismatched = { family: 'evm', source, review: review('transaction:evm:quote') }
    mismatched.review.review.chainId = 'eip155:10'
    await expect(client.approve(mismatched, scope, 'main')).rejects.toThrow(/unavailable/)
    await expect(client.reject(mismatched)).rejects.toThrow(/unavailable/)
    const bitcoinOnly = createQuoteDepositTransferClient({ bitcoin: wallet })
    await expect(bitcoinOnly.prepare({ ...input, nearIntentsBinding: binding })).rejects.toThrow(
      /unavailable/
    )
    await expect(client.prepare({ ...input, rheaSwapBinding: {} })).rejects.toThrow(/unavailable/)
    await expect(
      client.prepare({ ...input, nearIntentsBinding: binding, rheaSwapBinding: {} })
    ).rejects.toThrow(/exactly one/)
    expect(calls).toEqual([])
  })

  test('rejects zero, signed, fractional, and oversized base-unit amounts before routing', async () => {
    let called = false
    const client = createQuoteDepositTransferClient({
      evm: {
        prepareTransfer: async () => {
          called = true
          return review('transaction:evm:quote')
        },
        rejectTransfer: async () => {
          throw new Error('unexpected reject')
        }
      },
      bitcoin: {
        prepareTransfer: async () => {
          called = true
          return review('transaction:bitcoin:quote')
        },
        rejectTransfer: async () => {
          throw new Error('unexpected reject')
        }
      }
    })
    const source = resolveWalletOwnedQuoteAsset(
      token('nep141:eth.omft.near', 'eth', 18),
      portfolio(),
      receiveTargets,
      mappings
    )
    for (const amountRaw of ['0', '-1', '1.5', `1${'0'.repeat(78)}`]) {
      await expect(
        client.prepare({
          source,
          depositAddress: '0x2222222222222222222222222222222222222222',
          amountRaw,
          nearIntentsBinding: nearIntentsBinding(
            source,
            '0x2222222222222222222222222222222222222222',
            '1'
          )
        })
      ).rejects.toThrow(/positive base-unit integer/)
    }
    expect(called).toBe(false)
  })
})

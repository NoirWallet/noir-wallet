import { test } from 'node:test'
import { expect } from '@playwright/test'
import { ConfidentialFundingApi } from '../../../src/services/clients/near-intents/confidential/funding-api.ts'
import { ConfidentialFundingApiError } from '../../../src/services/clients/near-intents/confidential/funding-api.ts'
import { ConfidentialFundingCoordinator } from '../../../src/background/confidential/confidential-funding-coordinator.ts'
import {
  createNearShieldDeposit,
  createNearShieldDepositSigning
} from '../../../src/background/confidential/confidential-funding.ts'
import { NearConfidentialDepositAdapter } from '../../../src/background/confidential/confidential-funding-adapters.ts'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledInitialProductAssetDefinitions
} from '../../../src/core/chains/registry/index.ts'
import { getEvmNetworkConfig, getEvmNetworkConfigs } from '../../../src/config/networks.ts'
import { confidentialPrivateTokenId } from '../../../src/core/portfolio/confidential-balances.ts'
import { NEAR_ML_DSA_VIEWER_UNAVAILABLE } from '../../../src/services/clients/crosschain-dex/protocol.ts'
import { prepareNearIntentsDeposit } from '../../../src/infrastructure/chains/near/index.ts'
import { encodeNearBase58 } from '../../../src/core/chains/near/identifiers.ts'
import { parseNearAnyPublicKey } from '../../../src/core/chains/near/keys/public-key.ts'
import { NEAR_FULL_ACCESS_KEYS_STORAGE_KEY } from '../../../src/core/chains/near/access-keys/store.ts'
import { IndexedDbStorageV2Repository } from '../../../src/infrastructure/persistence/repositories/indexed-db-storage-v2-repository.ts'
import { InMemoryTransactionRepository } from '../../../src/infrastructure/persistence/repositories/in-memory-transaction-repository.ts'
import {
  applyConfidentialFundingFeeSelection,
  createConfidentialFundingClient
} from '../../../src/services/shield/funding/client.ts'

const apiConfig = {
  oneClickApiUrl: 'https://example.test/1click',
  oneClickDirectApiUrl: 'https://direct.example.test/v0',
  rheaSwapApiUrl: 'https://example.test'
}
const unusedNearContractView = async () => {
  throw new Error('NEAR contract view is unavailable')
}
const checksummedRecipient = '0x52908400098527886E0F7030069857D2E4169EE7'
const lowercaseRecipient = checksummedRecipient.toLowerCase()
const nearAccount = 'a'.repeat(64)
const scope = { keyDomainId: 'wallet:one', accountId: 'account:one' }
const evmPrincipalViewer = {
  chainFamily: 'evm',
  walletAddress: lowercaseRecipient,
  signingMode: 'public'
}

function nearAccessKeyCatalog(scheme) {
  const publicKey =
    scheme === 'ed25519'
      ? `ed25519:${encodeNearBase58(new Uint8Array(32).fill(7))}`
      : `ml-dsa-65:${encodeNearBase58(
          Uint8Array.from({ length: 1952 }, (_, index) => (index + 3) % 251)
        )}`
  const parsed = parseNearAnyPublicKey(publicKey)
  const record = {
    walletId: scope.keyDomainId,
    accountId: scope.accountId,
    chainId: 'near:mainnet',
    nearAccountId: nearAccount,
    scheme,
    publicKey: parsed.publicKey,
    signer: { kind: 'account' },
    addedAt: 1,
    ...(parsed.scheme === 'ml-dsa-65' ? { publicKeyHash: parsed.publicKeyHash } : {})
  }
  return {
    version: 1,
    records: [record],
    primaries: [
      {
        walletId: scope.keyDomainId,
        accountId: scope.accountId,
        chainId: 'near:mainnet',
        publicKey: parsed.publicKey
      }
    ]
  }
}

function installNearKeyCatalog(catalog) {
  globalThis.chrome = {
    storage: {
      local: {
        async get(keys) {
          const names =
            keys === null || keys === undefined
              ? [NEAR_FULL_ACCESS_KEYS_STORAGE_KEY]
              : [].concat(keys)
          const result = {}
          for (const key of names) {
            if (key === NEAR_FULL_ACCESS_KEYS_STORAGE_KEY) result[key] = catalog
          }
          return result
        },
        async set() {}
      }
    }
  }
}

function quoteBody(request) {
  return {
    correlationId: 'near-quote',
    quoteRequest: { ...request, appFees: [{ recipient: 'noir_swap.near', fee: 2 }] },
    quote: {
      amountIn: request.amount,
      amountOut: request.amount,
      minAmountOut: request.amount,
      depositAddress: nearAccount,
      deadline: request.deadline
    }
  }
}

test('NEAR Shield quotes lowercase a confidential EVM recipient and omit order chain id', async () => {
  const originalFetch = globalThis.fetch
  const bodies = []
  const statusUrls = []
  globalThis.fetch = async (url, init) => {
    const href = String(url)
    if (href.includes('/api/swap/order-status')) {
      statusUrls.push(href)
      return new Response(JSON.stringify({ status: 'PENDING_DEPOSIT' }), { status: 200 })
    }
    expect(href).toBe('https://api.rhea.finance/proxy/1click/quote')
    expect(new Headers(init.headers).get('Authentication')).toBe('Bearer test-token')
    const request = JSON.parse(init.body)
    expect(request).not.toHaveProperty('appFees')
    bodies.push(request)
    return new Response(JSON.stringify(quoteBody(request)), { status: 200 })
  }
  try {
    const api = new ConfidentialFundingApi(apiConfig, unusedNearContractView, {
      send: 'test-token',
      swap: 'swap-token'
    })
    await api.quote({
      referral: 'noir_receive',
      originAsset: 'nep141:wrap.near',
      destinationAsset: 'nep141:wrap.near',
      amountRaw: '1000',
      signerId: lowercaseRecipient,
      refundTo: checksummedRecipient,
      recipient: checksummedRecipient,
      depositType: 'ORIGIN_CHAIN',
      refundType: 'ORIGIN_CHAIN',
      recipientType: 'CONFIDENTIAL_INTENTS',
      slippageBps: 50,
      dry: false
    })
    expect(bodies).toHaveLength(1)
    expect(bodies[0]).toMatchObject({
      dry: false,
      recipient: lowercaseRecipient,
      refundTo: lowercaseRecipient,
      originAsset: 'nep141:wrap.near',
      destinationAsset: 'nep141:wrap.near',
      depositType: 'ORIGIN_CHAIN',
      refundType: 'ORIGIN_CHAIN',
      recipientType: 'CONFIDENTIAL_INTENTS',
      depositMode: 'SIMPLE',
      confidentiality: 'basic'
    })
    expect(bodies[0].memo).toBeUndefined()
    expect(bodies[0].recipient).not.toBe(checksummedRecipient)
    expect(JSON.stringify(bodies[0])).not.toContain(checksummedRecipient)

    const evmStart = bodies.length
    await api.quote({
      referral: 'noir_receive',
      originAsset: 'nep141:eth.omft.near',
      destinationAsset: 'nep141:eth.omft.near',
      amountRaw: '1000',
      signerId: checksummedRecipient,
      refundTo: checksummedRecipient,
      recipient: checksummedRecipient,
      depositType: 'ORIGIN_CHAIN',
      refundType: 'ORIGIN_CHAIN',
      recipientType: 'CONFIDENTIAL_INTENTS',
      slippageBps: 50,
      dry: false
    })
    expect(bodies[evmStart].recipient).toBe(checksummedRecipient)
    expect(bodies[evmStart].depositMode).toBeUndefined()

    const withdrawStart = bodies.length
    await api.quote({
      referral: 'noir_send',
      originAsset: 'nep141:wrap.near',
      destinationAsset: 'nep141:wrap.near',
      amountRaw: '1000',
      signerId: lowercaseRecipient,
      recipient: nearAccount,
      depositType: 'CONFIDENTIAL_INTENTS',
      refundType: 'CONFIDENTIAL_INTENTS',
      recipientType: 'DESTINATION_CHAIN',
      slippageBps: 50,
      dry: false
    })
    const withdraw = bodies[withdrawStart]
    expect(withdraw.refundTo).toBe(nearAccount)
    expect(withdraw.recipient).toBe(nearAccount)
    expect(withdraw.memo).toBeUndefined()
    expect(withdraw.depositMode).toBe('SIMPLE')

    for (const chainId of ['1', '900001', 'near', 'near:mainnet']) {
      await api.getStatus(nearAccount, chainId)
    }
    expect(statusUrls).toHaveLength(4)
    for (const href of statusUrls) {
      const query = new URL(href).searchParams
      expect(query.get('router')).toBe('nearintents')
      expect(query.get('orderId')).toBe(nearAccount)
    }
    expect(new URL(statusUrls[0]).searchParams.get('chainId')).toBe('1')
    for (const href of statusUrls.slice(1)) {
      expect(new URL(href).searchParams.has('chainId')).toBe(false)
      expect(href).not.toContain('chainId')
    }
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('a NEAR Shield quote with a memo is rejected before use', async () => {
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(init.body)
    return new Response(
      JSON.stringify({
        ...quoteBody(request),
        quote: { ...quoteBody(request).quote, ...(request.dry ? {} : { depositMemo: 'memo' }) }
      }),
      { status: 200 }
    )
  }
  try {
    const api = new ConfidentialFundingApi(apiConfig, unusedNearContractView, {
      send: 'test-token',
      swap: 'swap-token'
    })
    await expect(
      api.quote({
        referral: 'noir_receive',
        originAsset: 'nep141:wrap.near',
        destinationAsset: 'nep141:wrap.near',
        amountRaw: '1000',
        signerId: lowercaseRecipient,
        refundTo: nearAccount,
        recipient: lowercaseRecipient,
        depositType: 'ORIGIN_CHAIN',
        refundType: 'ORIGIN_CHAIN',
        recipientType: 'CONFIDENTIAL_INTENTS',
        slippageBps: 50,
        dry: false
      })
    ).rejects.toThrow('NEAR Shield quote must not include a memo')
  } finally {
    globalThis.fetch = originalFetch
  }
})

test('NEAR Shield deposit preparation requires a 64-hex deposit address', async () => {
  const prepared = []
  const account = {
    accountIndex: 0,
    mainAccountId: nearAccount,
    publicKey: 'ed25519:11111111111111111111111111111111',
    peaAccountId: 'b'.repeat(64)
  }
  const adapter = new NearConfidentialDepositAdapter(
    { resolve: async () => account },
    {
      prepare: async () => ({
        commandId: 'command-one',
        payloadFingerprint: 'c'.repeat(64),
        expiresAt: 10_000
      }),
      confirm: async () => {
        throw new Error('confirm was not expected')
      },
      cancel: async () => {}
    },
    {},
    async input => {
      prepared.push(input)
      return {
        kind: 'intents-deposit',
        recipientId: input.depositAddress,
        signerId: input.signerId,
        amountRaw: input.amountRaw,
        tokenContractId: 'wrap.near',
        memo: input.memo
      }
    }
  )
  const identity = { address: lowercaseRecipient }
  const base = {
    identity,
    chainId: 'near:mainnet',
    assetId: 'near:mainnet/slip44:397',
    amountRaw: '1',
    sourceDomain: 'public'
  }
  for (const recipient of [
    'deposit.near',
    'A'.repeat(64),
    `0x${'ab'.repeat(20)}`,
    'a'.repeat(63)
  ]) {
    await expect(adapter.prepareDeposit({ ...base, recipient })).rejects.toThrow(
      'NEAR Shield deposit address is invalid'
    )
  }
  expect(prepared).toEqual([])
  await adapter.prepareDeposit({ ...base, recipient: nearAccount })
  expect(prepared).toHaveLength(1)
  expect(prepared[0].depositAddress).toBe(nearAccount)
  expect(prepared[0].signerId).toBe(nearAccount)
  expect(prepared[0].chainId).toBe('near:mainnet')
  expect(prepared[0].wrapShortfall).toBe(true)
  expect(prepared[0].wrappedBalanceRaw).toBe('0')
  expect(Object.hasOwn(prepared[0], 'memo')).toBe(false)
  await expect(
    adapter.prepareDeposit({ ...base, chainId: 'near:testnet', recipient: nearAccount })
  ).rejects.toThrow('NEAR mainnet')
  expect(prepared).toHaveLength(1)
  await adapter.prepareDeposit({
    ...base,
    assetId: 'near:mainnet/nep141:wrap.near',
    recipient: nearAccount
  })
  expect(prepared).toHaveLength(2)
  expect(prepared[1].amountRaw).toBe('1')
  expect(prepared[1].wrapShortfall).toBe(false)
  expect(prepared[1].wrappedBalanceRaw).toBeUndefined()
})

test('NEAR Shield USDT deposit transfers the token contract instead of wrap.near', async () => {
  const intents = []
  const fungible = []
  const usdtAssetId = 'near:mainnet/nep141:usdt.tether-token.near'
  const account = {
    accountIndex: 0,
    mainAccountId: nearAccount,
    publicKey: 'ed25519:11111111111111111111111111111111',
    peaAccountId: 'b'.repeat(64)
  }
  const signing = {
    prepare: async () => ({
      commandId: 'command-one',
      payloadFingerprint: 'c'.repeat(64),
      expiresAt: 10_000
    }),
    confirm: async () => {
      throw new Error('confirm was not expected')
    },
    cancel: async () => {}
  }
  const adapter = new NearConfidentialDepositAdapter(
    { resolve: async () => account },
    signing,
    {},
    async input => {
      intents.push(input)
      throw new Error('USDT deposit must not wrap NEAR')
    },
    async input => {
      fungible.push(input)
      return {
        kind: 'confidential-ft-deposit',
        recipientId: input.depositAddress,
        amountRaw: input.amountRaw,
        assetId: input.assetId,
        tokenContractId: 'usdt.tether-token.near',
        transaction: {
          receiverId: 'usdt.tether-token.near',
          actions: [{ type: 'functionCall', methodName: 'ft_transfer' }]
        }
      }
    }
  )
  const identity = { address: lowercaseRecipient }
  await adapter.prepareDeposit({
    identity,
    chainId: 'near:mainnet',
    assetId: usdtAssetId,
    amountRaw: '100000',
    recipient: nearAccount,
    sourceDomain: 'public'
  })
  expect(intents).toEqual([])
  expect(fungible).toHaveLength(1)
  expect(fungible[0]).toMatchObject({
    assetId: usdtAssetId,
    depositAddress: nearAccount,
    amountRaw: '100000',
    signerId: nearAccount
  })
  const rejected = new NearConfidentialDepositAdapter(
    { resolve: async () => account },
    signing,
    {},
    async () => {
      throw new Error('USDT deposit must not wrap NEAR')
    },
    async input => ({
      kind: 'confidential-ft-deposit',
      recipientId: input.depositAddress,
      amountRaw: input.amountRaw,
      assetId: input.assetId,
      tokenContractId: 'usdt.tether-token.near',
      transaction: {
        receiverId: 'usdt.tether-token.near',
        actions: [
          { type: 'functionCall', methodName: 'near_deposit' },
          { type: 'functionCall', methodName: 'ft_transfer' }
        ]
      }
    })
  )
  await expect(
    rejected.prepareDeposit({
      identity,
      chainId: 'near:mainnet',
      assetId: usdtAssetId,
      amountRaw: '100000',
      recipient: nearAccount,
      sourceDomain: 'public'
    })
  ).rejects.toThrow('NEAR Shield deposit does not match its quote')
})

test('a failed NEAR Shield quote does not prepare a transfer', async () => {
  const chains = createInitialProductChainRegistry('mainnet')
  const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('mainnet'))
  const state = { prepared: 0, broadcasts: 0, quotes: [] }
  const now = 1_000_000
  const serviceError = new ConfidentialFundingApiError('recipient is not valid', 400, false)
  const coordinator = new ConfidentialFundingCoordinator({
    network: 'mainnet',
    api: {
      async getBalances() {
        return []
      },
      async quote(input) {
        state.quotes.push(input)
        throw serviceError
      }
    },
    store: {
      async listPlans() {
        return []
      },
      async getSession() {
        return {
          accessToken: 'session-token',
          refreshToken: 'refresh-token',
          expiresAt: now + 1_000_000,
          refreshExpiresAt: now + 2_000_000
        }
      },
      async putBalances() {}
    },
    signer: {
      async assertNamedAccountSigningKey() {},
      async nearShieldLoginKind() {
        return 'evm'
      },
      async resolveIdentity() {
        return {
          address: checksummedRecipient,
          peaAddress: '0x2222222222222222222222222222222222222222',
          addressIndex: 0,
          context: { chainAccount: { scope: { ...scope, chainId: 'eip155:1' } } }
        }
      }
    },
    repository: new InMemoryTransactionRepository(),
    assets,
    evmNetworks: [getEvmNetworkConfigs('mainnet')[0]],
    assetMappings: Object.freeze([
      { assetId: 'near:mainnet/slip44:397', protocolAssetId: 'nep141:wrap.near' }
    ]),
    now: () => now,
    nearDeposit: {
      async resolveAccount() {
        return {
          accountIndex: 0,
          mainAccountId: nearAccount,
          publicKey: 'ed25519:11111111111111111111111111111111',
          peaAccountId: null
        }
      },
      adapter: {
        kind: 'near',
        async prepareDeposit() {
          state.prepared += 1
          throw new Error('public NEAR transfer')
        },
        async confirmDeposit() {
          throw new Error('public NEAR transfer')
        },
        async cancelDeposit() {}
      },
      async broadcastSignedTransaction() {
        state.broadcasts += 1
        throw new Error('public NEAR transfer')
      },
      async getTransactionStatus() {
        return { status: 'unknown' }
      }
    }
  })
  await expect(
    coordinator.prepare({
      network: 'mainnet',
      ...scope,
      operation: 'deposit',
      sourceDomain: 'public',
      destinationDomain: 'shield',
      source: {
        chainId: 'near:mainnet',
        chainName: 'near',
        assetId: 'near:mainnet/slip44:397',
        protocolAssetId: 'nep141:wrap.near',
        amountRaw: '1000'
      },
      destination: {
        chainId: 'near:mainnet',
        chainName: 'near',
        assetId: 'near:mainnet/slip44:397',
        protocolAssetId: 'nep141:wrap.near'
      },
      slippageBps: 50
    })
  ).rejects.toThrow('recipient is not valid')
  expect(state.prepared).toBe(0)
  expect(state.broadcasts).toBe(0)
  expect(state.quotes).toHaveLength(1)
  expect(state.quotes[0].recipient).toBe(lowercaseRecipient)
  expect(state.quotes[0].recipient).not.toBe(checksummedRecipient)
  expect(state.quotes[0].refundTo).toBe(nearAccount)
  expect(state.quotes[0].originAsset).toBe('nep141:wrap.near')
  expect(state.quotes[0].destinationAsset).toBe('nep141:wrap.near')
  expect(JSON.stringify(state.quotes[0])).not.toContain(`"recipient":"${checksummedRecipient}"`)
})

test('NEAR Incognito cluster preview uses the Shield confidential principal', async () => {
  const peaAccount = 'b'.repeat(64)
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
  const chains = createInitialProductChainRegistry('mainnet')
  const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('mainnet'))
  const now = 1_000_000
  const state = {
    quotes: [],
    plans: 0,
    identityChains: [],
    walletSource: { kind: 'software' },
    prepared: 0,
    feeCalls: []
  }
  const coordinator = new ConfidentialFundingCoordinator({
    network: 'mainnet',
    api: {
      async quote(input) {
        state.quotes.push(input)
        const deadline = new Date(now + 60_000).toISOString()
        return {
          correlationId: 'near-cluster',
          quoteRequest: {
            swapType: 'EXACT_INPUT',
            confidentiality: 'basic',
            originAsset: input.originAsset,
            destinationAsset: input.destinationAsset,
            amount: input.amountRaw,
            refundTo: input.refundTo ?? input.signerId,
            depositType: input.depositType,
            refundType: input.refundType,
            recipient: input.recipient,
            recipientType: input.recipientType,
            slippageTolerance: input.slippageBps,
            deadline,
            dry: input.dry
          },
          quote: {
            amountIn: input.amountRaw,
            amountOut: input.amountRaw,
            minAmountOut: input.amountRaw,
            depositAddress: nearAccount,
            deadline
          }
        }
      }
    },
    store: {
      async getSession() {
        return null
      },
      async putPlan() {
        state.plans += 1
      },
      async listPlans() {
        return []
      }
    },
    signer: {
      async assertNamedAccountSigningKey() {},
      async nearShieldLoginKind() {
        return state.walletSource.kind === 'private-key' &&
          state.walletSource.chainFamily === 'near'
          ? 'near'
          : 'evm'
      },
      async resolveIdentity(chainId) {
        state.identityChains.push(chainId)
        const evm = String(chainId).startsWith('eip155:')
        return {
          kind: evm ? 'evm' : 'near',
          address: evm ? lowercaseRecipient : nearAccount,
          peaAddress: evm ? lowercaseRecipient : peaAccount,
          addressIndex: 0,
          context: { chainAccount: { scope: { ...scope, chainId } } }
        }
      }
    },
    repository: new InMemoryTransactionRepository(),
    assets,
    evmNetworks: [getEvmNetworkConfigs('mainnet')[0]],
    assetMappings: Object.freeze([
      { assetId: 'near:mainnet/slip44:397', protocolAssetId: 'nep141:wrap.near' }
    ]),
    now: () => now,
    nearDeposit: {
      async resolveAccount() {
        return {
          accountIndex: 0,
          mainAccountId: nearAccount,
          publicKey: 'ed25519:11111111111111111111111111111111',
          peaAccountId: peaAccount,
          walletSource: state.walletSource
        }
      },
      adapter: {
        kind: 'near',
        async prepareDeposit() {
          throw new Error('cluster fee preview must not prepare a deposit')
        },
        async estimateNetworkFee(input) {
          state.feeCalls.push(input)
          return {
            expectedFeeYocto: '541000000000000000000',
            maximumFeeYocto: '2100000000000000000000',
            storageReserveYocto: '1000000000000000000000',
            attachedDepositsYocto: '1250000000000000000001',
            storageFeeYocto: '1250000000000000000000'
          }
        },
        async confirmDeposit() {
          throw new Error('cluster preview must not confirm a deposit')
        },
        async cancelDeposit() {}
      },
      async broadcastSignedTransaction() {
        throw new Error('cluster preview must not broadcast')
      },
      async getTransactionStatus() {
        return { status: 'unknown' }
      }
    }
  })
  const route = {
    network: 'mainnet',
    ...scope,
    operation: 'cluster',
    sourceDomain: 'public',
    destinationDomain: 'private',
    source: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId: 'near:mainnet/slip44:397',
      protocolAssetId: 'nep141:wrap.near',
      amountRaw: '1000'
    },
    destination: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId: 'near:mainnet/slip44:397',
      protocolAssetId: 'nep141:wrap.near'
    },
    slippageBps: 50
  }
  try {
    await expect(
      coordinator.preview({
        ...route,
        destination: {
          ...route.destination,
          chainId: 'eip155:1',
          assetId: 'eip155:1/slip44:60'
        }
      })
    ).rejects.toThrow('Confidential funding requires an EVM signing chain')
    expect(state.quotes).toEqual([])

    const preview = await coordinator.preview(route)
    expect(preview).toEqual({
      amountOutRaw: '1000',
      minimumOutputRaw: '1000',
      expiresAt: now + 60_000
    })
    expect(state.quotes).toHaveLength(4)
    expect(state.quotes.every(quote => quote.dry === true)).toBe(true)
    expect(state.quotes.slice(1)).toHaveLength(3)
    expect(state.quotes.slice(1).reduce((sum, quote) => sum + BigInt(quote.amountRaw), 0n)).toBe(
      1000n
    )
    expect(state.quotes[0]).toMatchObject({
      originAsset: 'nep141:wrap.near',
      destinationAsset: 'nep141:wrap.near',
      amountRaw: '1000',
      signerId: lowercaseRecipient,
      refundTo: nearAccount,
      recipient: lowercaseRecipient,
      depositType: 'ORIGIN_CHAIN',
      refundType: 'ORIGIN_CHAIN',
      recipientType: 'CONFIDENTIAL_INTENTS'
    })
    expect(state.quotes.slice(1).every(quote => quote.signerId === lowercaseRecipient)).toBe(true)
    expect(state.quotes.slice(1).every(quote => quote.refundTo === lowercaseRecipient)).toBe(true)
    expect(state.quotes.slice(1).every(quote => quote.recipient === peaAccount)).toBe(true)
    expect(state.quotes.slice(1).every(quote => quote.depositType === 'CONFIDENTIAL_INTENTS')).toBe(
      true
    )
    expect(state.identityChains).toContain('near:mainnet')
    expect(state.identityChains).toContain('eip155:1')
    expect(state.plans).toBe(0)

    state.walletSource = { kind: 'private-key', chainFamily: 'near', accountIndex: 0 }
    state.quotes.length = 0
    state.identityChains.length = 0
    await coordinator.preview({
      ...route,
      source: { ...route.source, amountRaw: '1001' }
    })
    expect(state.identityChains.every(chainId => chainId === 'near:mainnet')).toBe(true)
    expect(state.identityChains).not.toContain('eip155:1')
    expect(state.quotes[0]).toMatchObject({
      signerId: nearAccount,
      refundTo: nearAccount,
      recipient: nearAccount,
      recipientType: 'CONFIDENTIAL_INTENTS'
    })
    expect(state.quotes.slice(1).every(quote => quote.signerId === nearAccount)).toBe(true)
    expect(state.quotes.slice(1).every(quote => quote.refundTo === nearAccount)).toBe(true)
    expect(state.quotes.slice(1).every(quote => quote.recipient === peaAccount)).toBe(true)

    state.quotes.length = 0
    await expect(coordinator.preview(route, true)).resolves.toEqual({
      raw: '2100000000000000000000',
      symbol: 'NEAR',
      decimals: 24,
      storageReserveRaw: '1000000000000000000000',
      attachedDepositsRaw: '1250000000000000000001',
      storageFeeRaw: '1250000000000000000000'
    })
    expect(state.prepared).toBe(0)
    expect(state.plans).toBe(0)
    expect(state.feeCalls).toEqual([
      expect.objectContaining({
        chainId: 'near:mainnet',
        assetId: 'near:mainnet/slip44:397',
        amountRaw: '1000',
        sourceDomain: 'public'
      })
    ])
    expect(state.quotes.some(quote => quote.dry === false)).toBe(true)
  } finally {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  }
})

test('NEAR Incognito cluster quote uses the EVM principal when the NEAR key is ML-DSA-65', async t => {
  const peaAccount = 'b'.repeat(64)
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
  const chains = createInitialProductChainRegistry('mainnet')
  const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('mainnet'))
  const now = 1_000_000
  const state = {
    quotes: [],
    walletSource: { kind: 'software' }
  }
  const coordinator = new ConfidentialFundingCoordinator({
    network: 'mainnet',
    api: {
      async quote(input) {
        state.quotes.push(input)
        const deadline = new Date(now + 60_000).toISOString()
        return {
          correlationId: 'near-cluster-viewer',
          quoteRequest: {
            swapType: 'EXACT_INPUT',
            confidentiality: 'basic',
            originAsset: input.originAsset,
            destinationAsset: input.destinationAsset,
            amount: input.amountRaw,
            refundTo: input.refundTo ?? input.signerId,
            depositType: input.depositType,
            refundType: input.refundType,
            recipient: input.recipient,
            recipientType: input.recipientType,
            slippageTolerance: input.slippageBps,
            deadline,
            dry: input.dry
          },
          quote: {
            amountIn: input.amountRaw,
            amountOut: input.amountRaw,
            minAmountOut: input.amountRaw,
            depositAddress: nearAccount,
            deadline
          }
        }
      }
    },
    store: {
      async getSession() {
        return null
      },
      async putPlan() {},
      async listPlans() {
        return []
      }
    },
    signer: {
      async assertNamedAccountSigningKey() {},
      async nearShieldLoginKind() {
        return state.walletSource.kind === 'private-key' &&
          state.walletSource.chainFamily === 'near'
          ? 'near'
          : 'evm'
      },
      async resolveIdentity(chainId) {
        const evm = String(chainId).startsWith('eip155:')
        return {
          kind: evm ? 'evm' : 'near',
          address: evm ? lowercaseRecipient : nearAccount,
          peaAddress: evm ? lowercaseRecipient : peaAccount,
          addressIndex: 0,
          context: { chainAccount: { scope: { ...scope, chainId } } }
        }
      }
    },
    repository: new InMemoryTransactionRepository(),
    assets,
    evmNetworks: [getEvmNetworkConfigs('mainnet')[0]],
    assetMappings: Object.freeze([
      { assetId: 'near:mainnet/slip44:397', protocolAssetId: 'nep141:wrap.near' }
    ]),
    now: () => now,
    nearDeposit: {
      async resolveAccount() {
        return {
          accountIndex: 0,
          mainAccountId: nearAccount,
          publicKey: 'ed25519:11111111111111111111111111111111',
          peaAccountId: peaAccount,
          walletSource: state.walletSource
        }
      },
      adapter: {
        kind: 'near',
        async prepareDeposit() {
          throw new Error('cluster fee preview must not prepare a deposit')
        },
        async estimateNetworkFee() {
          return {
            expectedFeeYocto: '541000000000000000000',
            maximumFeeYocto: '2100000000000000000000',
            storageReserveYocto: '1000000000000000000000',
            attachedDepositsYocto: '0'
          }
        },
        async confirmDeposit() {
          throw new Error('cluster fee preview must not confirm a deposit')
        },
        async cancelDeposit() {}
      },
      async broadcastSignedTransaction() {
        throw new Error('cluster fee preview must not broadcast')
      },
      async getTransactionStatus() {
        return { status: 'unknown' }
      }
    }
  })
  const publicRoute = {
    network: 'mainnet',
    ...scope,
    operation: 'cluster',
    sourceDomain: 'public',
    destinationDomain: 'private',
    source: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId: 'near:mainnet/slip44:397',
      protocolAssetId: 'nep141:wrap.near',
      amountRaw: '1000'
    },
    destination: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId: 'near:mainnet/slip44:397',
      protocolAssetId: 'nep141:wrap.near'
    },
    slippageBps: 50
  }
  const liveQuote = () => state.quotes.filter(quote => quote.dry === false).at(-1)
  const storedNear = activeNearStorage({ kind: 'software' })
  t.mock.method(IndexedDbStorageV2Repository.prototype, 'getActivePointer', () =>
    storedNear.getActivePointer()
  )
  t.mock.method(IndexedDbStorageV2Repository.prototype, 'getSnapshot', () =>
    storedNear.getSnapshot()
  )
  const previousChrome = globalThis.chrome
  try {
    installNearKeyCatalog(nearAccessKeyCatalog('ml-dsa-65'))
    await coordinator.preview(publicRoute, true)
    expect(liveQuote()).toMatchObject({
      refundTo: nearAccount,
      viewer: evmPrincipalViewer
    })

    state.quotes.length = 0
    await coordinator.preview(
      {
        ...publicRoute,
        sourceDomain: 'private',
        destinationDomain: 'public',
        source: { ...publicRoute.source, amountRaw: '1001' }
      },
      true
    )
    expect(liveQuote()).toMatchObject({
      refundTo: peaAccount,
      viewer: evmPrincipalViewer
    })

    installNearKeyCatalog(nearAccessKeyCatalog('ed25519'))
    state.quotes.length = 0
    await coordinator.preview(
      { ...publicRoute, source: { ...publicRoute.source, amountRaw: '1002' } },
      true
    )
    expect(liveQuote()).toMatchObject({
      refundTo: nearAccount,
      viewer: { chainFamily: 'near', walletAddress: nearAccount }
    })

    state.walletSource = { kind: 'private-key', chainFamily: 'near', accountIndex: 0 }
    installNearKeyCatalog(nearAccessKeyCatalog('ml-dsa-65'))
    state.quotes.length = 0
    await coordinator.preview(
      { ...publicRoute, source: { ...publicRoute.source, amountRaw: '1003' } },
      true
    )
    expect(liveQuote()).toMatchObject({
      refundTo: nearAccount,
      viewer: { chainFamily: 'near', walletAddress: nearAccount }
    })
  } finally {
    if (previousChrome === undefined) delete globalThis.chrome
    else globalThis.chrome = previousChrome
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  }
})

test('NEAR Incognito cluster preview accepts wNEAR and a wNEAR shield deposit', async () => {
  const wrappedAssetId = 'near:mainnet/nep141:wrap.near'
  const protocolAssetId = 'nep141:wrap.near'
  const peaAccount = 'b'.repeat(64)
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
  const chains = createInitialProductChainRegistry('mainnet')
  const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('mainnet'))
  const now = 1_000_000
  const state = { quotes: [] }
  const coordinator = new ConfidentialFundingCoordinator({
    network: 'mainnet',
    api: {
      async quote(input) {
        state.quotes.push(input)
        const deadline = new Date(now + 60_000).toISOString()
        return {
          correlationId: 'wnear-cluster',
          quoteRequest: {
            swapType: 'EXACT_INPUT',
            confidentiality: 'basic',
            originAsset: input.originAsset,
            destinationAsset: input.destinationAsset,
            amount: input.amountRaw,
            refundTo: input.refundTo ?? input.signerId,
            depositType: input.depositType,
            refundType: input.refundType,
            recipient: input.recipient,
            recipientType: input.recipientType,
            slippageTolerance: input.slippageBps,
            deadline,
            dry: input.dry
          },
          quote: {
            amountIn: input.amountRaw,
            amountOut: input.amountRaw,
            minAmountOut: input.amountRaw,
            depositAddress: nearAccount,
            deadline
          }
        }
      }
    },
    store: {
      async getSession() {
        return null
      },
      async putPlan() {},
      async listPlans() {
        return []
      }
    },
    signer: {
      async assertNamedAccountSigningKey() {},
      async nearShieldLoginKind() {
        return 'evm'
      },
      async resolveIdentity(chainId) {
        const evm = String(chainId).startsWith('eip155:')
        return {
          kind: evm ? 'evm' : 'near',
          address: evm ? lowercaseRecipient : nearAccount,
          peaAddress: evm ? lowercaseRecipient : peaAccount,
          addressIndex: 0,
          context: { chainAccount: { scope: { ...scope, chainId } } }
        }
      }
    },
    repository: new InMemoryTransactionRepository(),
    assets,
    evmNetworks: [getEvmNetworkConfigs('mainnet')[0]],
    assetMappings: Object.freeze([
      { assetId: 'near:mainnet/slip44:397', protocolAssetId: 'nep141:wrap.near' }
    ]),
    now: () => now,
    nearDeposit: {
      async resolveAccount() {
        return {
          accountIndex: 0,
          mainAccountId: nearAccount,
          publicKey: 'ed25519:11111111111111111111111111111111',
          peaAccountId: peaAccount,
          walletSource: { kind: 'software' }
        }
      },
      adapter: {
        kind: 'near',
        async prepareDeposit() {
          throw new Error('cluster preview must not prepare a deposit')
        },
        async confirmDeposit() {
          throw new Error('cluster preview must not confirm a deposit')
        },
        async cancelDeposit() {}
      },
      async broadcastSignedTransaction() {
        throw new Error('cluster preview must not broadcast')
      },
      async getTransactionStatus() {
        return { status: 'unknown' }
      }
    }
  })
  const route = {
    network: 'mainnet',
    ...scope,
    operation: 'cluster',
    sourceDomain: 'public',
    destinationDomain: 'private',
    source: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId: wrappedAssetId,
      protocolAssetId,
      amountRaw: '1000'
    },
    destination: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId: wrappedAssetId,
      protocolAssetId
    },
    slippageBps: 50
  }
  try {
    await expect(
      coordinator.preview({
        ...route,
        operation: 'deposit',
        destinationDomain: 'shield'
      })
    ).resolves.toMatchObject({
      amountOutRaw: '1000',
      minimumOutputRaw: '1000'
    })
    expect(state.quotes.length).toBeGreaterThan(0)
    state.quotes.length = 0
    await expect(
      coordinator.preview({
        ...route,
        operation: 'withdraw',
        sourceDomain: 'shield',
        destinationDomain: 'public'
      })
    ).rejects.toThrow('Confidential funding request is invalid')

    const preview = await coordinator.preview(route)
    expect(preview).toEqual({
      amountOutRaw: '1000',
      minimumOutputRaw: '1000',
      expiresAt: now + 60_000
    })
    expect(state.quotes.length).toBeGreaterThan(0)
    expect(state.quotes.every(quote => quote.originAsset === protocolAssetId)).toBe(true)
    expect(state.quotes[0].originAsset).toBe('nep141:wrap.near')
  } finally {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  }
})

test('a direct NEAR Shield deposit uses the EVM confidential principal', async t => {
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
  const chains = createInitialProductChainRegistry('mainnet')
  const assets = createAssetRegistry(chains, [
    ...getBundledInitialProductAssetDefinitions('mainnet'),
    {
      chainId: 'near:mainnet',
      namespace: 'nep141',
      reference: 'usdt.tether-token.near',
      kind: 'token',
      metadata: { name: 'USDT', symbol: 'USDT', decimals: 6 },
      source: 'protocol',
      verification: 'trusted'
    }
  ])
  const now = 1_000_000
  const evmSession = {
    accessToken: 'evm-access',
    refreshToken: 'evm-refresh',
    expiresAt: now + 1_000_000,
    refreshExpiresAt: now + 2_000_000,
    signerId: lowercaseRecipient
  }
  const nearSession = {
    accessToken: 'near-access',
    refreshToken: 'near-refresh',
    expiresAt: now + 1_000_000,
    refreshExpiresAt: now + 2_000_000,
    signerId: nearAccount
  }
  const createCoordinator = walletSource => {
    const state = {
      quotes: [],
      sessionSigners: [],
      depositIdentities: [],
      confirmIdentities: [],
      plans: new Map()
    }
    const coordinator = new ConfidentialFundingCoordinator({
      network: 'mainnet',
      api: {
        async getBalances() {
          return []
        },
        async quote(input) {
          state.quotes.push(input)
          const deadline = new Date(now + 60_000).toISOString()
          return {
            correlationId: 'near-direct',
            quoteRequest: {
              swapType: 'EXACT_INPUT',
              confidentiality: 'basic',
              originAsset: input.originAsset,
              destinationAsset: input.destinationAsset,
              amount: input.amountRaw,
              refundTo: input.refundTo ?? input.signerId,
              depositType: input.depositType,
              refundType: input.refundType,
              recipient: input.recipient,
              recipientType: input.recipientType,
              slippageTolerance: input.slippageBps,
              deadline,
              dry: input.dry
            },
            quote: {
              amountIn: input.amountRaw,
              amountOut: input.amountRaw,
              minAmountOut: input.amountRaw,
              depositAddress: nearAccount,
              deadline
            }
          }
        }
      },
      store: {
        async getSession(_network, _keyDomainId, _accountId, signerId) {
          state.sessionSigners.push(signerId ?? null)
          if (walletSource.kind === 'software' && signerId === lowercaseRecipient) return evmSession
          if (walletSource.kind === 'private-key' && signerId === nearAccount) return nearSession
          return null
        },
        async putBalances() {},
        async putPlan(plan) {
          state.plans.set(plan.planId, plan)
        },
        async getPlan(planId) {
          return state.plans.get(planId) ?? null
        },
        async listPlans() {
          return [...state.plans.values()]
        },
        async deletePlan(planId) {
          state.plans.delete(planId)
        }
      },
      signer: {
        async assertNamedAccountSigningKey() {},
        async nearShieldLoginKind() {
          return walletSource.kind === 'private-key' && walletSource.chainFamily === 'near'
            ? 'near'
            : walletSource.kind === 'hardware'
              ? 'near'
              : 'evm'
        },
        async resolveIdentity(chainId) {
          const evm = String(chainId).startsWith('eip155:')
          return {
            kind: evm ? 'evm' : 'near',
            address: evm ? lowercaseRecipient : nearAccount,
            peaAddress: evm ? lowercaseRecipient : 'b'.repeat(64),
            addressIndex: 0,
            context: { chainAccount: { scope: { ...scope, chainId } } }
          }
        }
      },
      repository: new InMemoryTransactionRepository(),
      assets,
      evmNetworks: [getEvmNetworkConfigs('mainnet')[0]],
      assetMappings: Object.freeze([
        { assetId: 'near:mainnet/slip44:397', protocolAssetId: 'nep141:wrap.near' },
        {
          assetId: 'near:mainnet/nep141:usdt.tether-token.near',
          protocolAssetId: 'nep141:usdt.tether-token.near'
        }
      ]),
      now: () => now,
      nearDeposit: {
        async resolveAccount() {
          return {
            accountIndex: 0,
            mainAccountId: nearAccount,
            publicKey: 'ed25519:11111111111111111111111111111111',
            peaAccountId: 'b'.repeat(64),
            walletSource
          }
        },
        adapter: {
          kind: 'near',
          async prepareDeposit(input) {
            state.depositIdentities.push(input.identity)
            return {
              commandId: 'command-one',
              payloadFingerprint: 'c'.repeat(64),
              expiresAt: now + 60_000,
              preparedTransfer: { kind: 'intents-deposit' }
            }
          },
          async confirmDeposit(input) {
            state.confirmIdentities.push(input.identity)
            throw new Error('confirm-reached')
          },
          async cancelDeposit() {}
        },
        async broadcastSignedTransaction() {
          throw new Error('broadcast was not expected')
        },
        async getTransactionStatus() {
          return { status: 'unknown' }
        }
      }
    })
    return { coordinator, state }
  }
  const deposit = (assetId, protocolAssetId) => ({
    network: 'mainnet',
    ...scope,
    operation: 'deposit',
    sourceDomain: 'public',
    destinationDomain: 'shield',
    source: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId,
      protocolAssetId,
      amountRaw: '1000'
    },
    destination: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId,
      protocolAssetId
    },
    slippageBps: 50
  })
  try {
    const evm = createCoordinator({ kind: 'software' })
    for (const asset of [
      ['near:mainnet/slip44:397', 'nep141:wrap.near'],
      ['near:mainnet/nep141:usdt.tether-token.near', 'nep141:usdt.tether-token.near']
    ]) {
      const review = await evm.coordinator.prepare(deposit(asset[0], asset[1]))
      expect(review.sourceAddress).toBe(nearAccount)
      expect(review.requiresDeposit).toBe(true)
    }
    expect(evm.state.quotes).toHaveLength(2)
    for (const quote of evm.state.quotes) {
      expect(quote.recipient).toBe(lowercaseRecipient)
      expect(quote.signerId).toBe(lowercaseRecipient)
      expect(quote.refundTo).toBe(nearAccount)
      expect(quote.viewer).toEqual(evmPrincipalViewer)
    }
    expect(evm.state.quotes.map(quote => quote.originAsset)).toEqual([
      'nep141:wrap.near',
      'nep141:usdt.tether-token.near'
    ])
    expect(evm.state.sessionSigners.every(signer => signer === lowercaseRecipient)).toBe(true)
    expect(evm.state.depositIdentities.every(identity => identity.kind === 'near')).toBe(true)
    expect(evm.state.depositIdentities.every(identity => identity.address === nearAccount)).toBe(
      true
    )
    const prepared = [...evm.state.plans.values()][0]
    await expect(
      evm.coordinator.confirm(prepared.planId, prepared.approvalFingerprint)
    ).rejects.toThrow('confirm-reached')
    expect(evm.state.confirmIdentities).toHaveLength(1)
    expect(evm.state.confirmIdentities[0].kind).toBe('near')
    expect(evm.state.confirmIdentities[0].address).toBe(nearAccount)

    const nearOnly = createCoordinator({
      kind: 'private-key',
      chainFamily: 'near',
      accountIndex: 0
    })
    const nearReview = await nearOnly.coordinator.prepare(
      deposit('near:mainnet/slip44:397', 'nep141:wrap.near')
    )
    expect(nearReview.sourceAddress).toBe(nearAccount)
    expect(nearOnly.state.quotes[0].recipient).toBe(nearAccount)
    expect(nearOnly.state.quotes[0].signerId).toBe(nearAccount)
    expect(nearOnly.state.quotes[0].refundTo).toBe(nearAccount)
    expect(nearOnly.state.sessionSigners.every(signer => signer === nearAccount)).toBe(true)

    const ledger = createCoordinator({ kind: 'hardware' })
    const ledgerReview = await ledger.coordinator.prepare(
      deposit('near:mainnet/slip44:397', 'nep141:wrap.near')
    )
    expect(ledgerReview.sourceAddress).toBe(nearAccount)
    expect(ledger.state.quotes[0].signerId).toBe(nearAccount)
    expect(ledger.state.quotes[0].recipient).toBe(nearAccount)
    expect(ledger.state.quotes[0].refundTo).toBe(nearAccount)

    const storedNear = activeNearStorage({ kind: 'software' })
    t.mock.method(IndexedDbStorageV2Repository.prototype, 'getActivePointer', () =>
      storedNear.getActivePointer()
    )
    t.mock.method(IndexedDbStorageV2Repository.prototype, 'getSnapshot', () =>
      storedNear.getSnapshot()
    )
    const previousChrome = globalThis.chrome
    try {
      for (const scheme of ['ed25519', 'ml-dsa-65']) {
        installNearKeyCatalog(nearAccessKeyCatalog(scheme))
        const before = evm.state.quotes.length
        const request = deposit('near:mainnet/slip44:397', 'nep141:wrap.near')
        request.source = { ...request.source, amountRaw: scheme === 'ed25519' ? '1001' : '1002' }
        await evm.coordinator.prepare(request)
        const quote = evm.state.quotes[before]
        expect(quote.refundTo).toBe(nearAccount)
        expect(quote.signerId).toBe(lowercaseRecipient)
        expect(quote.recipient).toBe(lowercaseRecipient)
        expect(quote.viewer).toEqual(evmPrincipalViewer)
      }

      const blocked = createCoordinator({
        kind: 'private-key',
        chainFamily: 'near',
        accountIndex: 0
      })
      installNearKeyCatalog(nearAccessKeyCatalog('ml-dsa-65'))
      await expect(
        blocked.coordinator.prepare(deposit('near:mainnet/slip44:397', 'nep141:wrap.near'))
      ).rejects.toThrow(NEAR_ML_DSA_VIEWER_UNAVAILABLE)
      expect(blocked.state.quotes).toEqual([])
      expect(blocked.state.depositIdentities).toEqual([])
    } finally {
      if (previousChrome === undefined) delete globalThis.chrome
      else globalThis.chrome = previousChrome
    }
  } finally {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  }
})

test('a direct NEAR Unshield spends the EVM confidential principal', async () => {
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
  const chains = createInitialProductChainRegistry('mainnet')
  const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('mainnet'))
  const now = 1_000_000
  const evmSession = {
    accessToken: 'evm-access',
    refreshToken: 'evm-refresh',
    expiresAt: now + 1_000_000,
    refreshExpiresAt: now + 2_000_000,
    signerId: lowercaseRecipient
  }
  const nearSession = {
    accessToken: 'near-access',
    refreshToken: 'near-refresh',
    expiresAt: now + 1_000_000,
    refreshExpiresAt: now + 2_000_000,
    signerId: nearAccount
  }
  const createCoordinator = walletSource => {
    const state = {
      quotes: [],
      sessionSigners: [],
      signatures: [],
      intentStandards: [],
      plans: new Map(),
      lastQuote: null
    }
    const coordinator = new ConfidentialFundingCoordinator({
      network: 'mainnet',
      api: {
        async getBalances() {
          return [{ tokenId: 'nep141:wrap.near', available: '1000', source: 'confidential' }]
        },
        async quote(input) {
          state.quotes.push(input)
          const deadline = new Date(now + 60_000).toISOString()
          const quote = {
            correlationId: 'near-unshield',
            ...(input.viewer
              ? {
                  oneClickOrder: {
                    depositAddress: nearAccount,
                    viewer: input.viewer
                  }
                }
              : {}),
            quoteRequest: {
              swapType: 'EXACT_INPUT',
              confidentiality: 'basic',
              originAsset: input.originAsset,
              destinationAsset: input.destinationAsset,
              amount: input.amountRaw,
              refundTo: input.refundTo ?? input.signerId,
              depositType: input.depositType,
              refundType: input.refundType,
              recipient: input.recipient,
              recipientType: input.recipientType,
              slippageTolerance: input.slippageBps,
              deadline,
              dry: input.dry
            },
            quote: {
              amountIn: input.amountRaw,
              amountOut: input.amountRaw,
              minAmountOut: input.amountRaw,
              depositAddress: nearAccount,
              deadline
            }
          }
          state.lastQuote = quote
          return quote
        },
        async generateIntent(input) {
          state.intentStandards.push(input.standard ?? 'erc191')
          const quoted = state.quotes.at(-1)
          const payload = {
            verifying_contract: 'intents.far',
            signer_id: input.signerId,
            deadline: state.lastQuote.quote.deadline,
            nonce: btoa(String.fromCharCode(...new Uint8Array(32))),
            intents: [
              {
                intent: 'transfer',
                receiver_id: state.lastQuote.quote.depositAddress,
                tokens: {
                  [confidentialPrivateTokenId(quoted.originAsset)]: quoted.amountRaw
                }
              }
            ]
          }
          return {
            correlationId: 'near-unshield-intent',
            intent: { standard: 'erc191', payload: JSON.stringify(payload) }
          }
        }
      },
      store: {
        async getSession(_network, _keyDomainId, _accountId, signerId) {
          state.sessionSigners.push(signerId ?? null)
          if (walletSource.kind === 'software' && signerId === lowercaseRecipient) return evmSession
          if (walletSource.kind === 'private-key' && signerId === nearAccount) return nearSession
          return null
        },
        async putBalances() {},
        async putPlan(plan) {
          state.plans.set(plan.planId, plan)
        },
        async getPlan(planId) {
          return state.plans.get(planId) ?? null
        },
        async listPlans() {
          return [...state.plans.values()]
        },
        async deletePlan(planId) {
          state.plans.delete(planId)
        }
      },
      signer: {
        async assertNamedAccountSigningKey() {},
        async nearShieldLoginKind() {
          return walletSource.kind === 'private-key' && walletSource.chainFamily === 'near'
            ? 'near'
            : 'evm'
        },
        async resolveIdentity(chainId) {
          const evm = String(chainId).startsWith('eip155:')
          return {
            kind: evm ? 'evm' : 'near',
            address: evm ? lowercaseRecipient : nearAccount,
            peaAddress: evm ? lowercaseRecipient : 'b'.repeat(64),
            addressIndex: 0,
            context: {
              chainAccount: { scope: { ...scope, chainId } },
              keyDomainSource: walletSource
            }
          }
        },
        async signMessage(input) {
          state.signatures.push({
            kind: input.identity.kind,
            address: input.identity.address,
            chainId: String(input.chainId)
          })
          throw new Error('sign-reached')
        }
      },
      repository: new InMemoryTransactionRepository(),
      assets,
      evmNetworks: [getEvmNetworkConfigs('mainnet')[0]],
      assetMappings: Object.freeze([
        { assetId: 'near:mainnet/slip44:397', protocolAssetId: 'nep141:wrap.near' }
      ]),
      now: () => now,
      nearDeposit: {
        async resolveAccount() {
          return {
            accountIndex: 0,
            mainAccountId: nearAccount,
            publicKey: 'ed25519:11111111111111111111111111111111',
            peaAccountId: 'b'.repeat(64),
            walletSource
          }
        }
      }
    })
    return { coordinator, state }
  }
  const unshield = {
    network: 'mainnet',
    ...scope,
    operation: 'withdraw',
    sourceDomain: 'shield',
    destinationDomain: 'public',
    source: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId: 'near:mainnet/slip44:397',
      protocolAssetId: 'nep141:wrap.near',
      amountRaw: '1000'
    },
    destination: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId: 'near:mainnet/slip44:397',
      protocolAssetId: 'nep141:wrap.near'
    },
    slippageBps: 50
  }
  try {
    const evm = createCoordinator({ kind: 'software' })
    await evm.coordinator.preview(unshield)
    expect(evm.state.quotes[0].signerId).toBe(lowercaseRecipient)
    expect(evm.state.quotes[0].recipient).toBe(nearAccount)
    const review = await evm.coordinator.prepare(unshield)
    const plan = evm.state.plans.get(review.planId)
    expect(review.sourceAddress).toBe(lowercaseRecipient)
    expect(review.destinationAddress).toBe(nearAccount)
    expect(review.requiresDeposit).toBe(false)
    expect(plan.signerId).toBe(lowercaseRecipient)
    expect(plan.source.address).toBe(lowercaseRecipient)
    expect(evm.state.quotes.every(quote => quote.signerId === lowercaseRecipient)).toBe(true)
    expect(evm.state.quotes.every(quote => quote.recipient === nearAccount)).toBe(true)
    expect(
      evm.state.quotes.filter(quote => quote.dry === false).map(quote => quote.viewer)
    ).toEqual([
      {
        chainFamily: 'evm',
        walletAddress: lowercaseRecipient,
        signingMode: 'public'
      }
    ])
    expect(evm.state.sessionSigners.every(signer => signer === lowercaseRecipient)).toBe(true)
    await expect(evm.coordinator.confirm(review.planId, review.payloadFingerprint)).rejects.toThrow(
      'sign-reached'
    )
    expect(evm.state.intentStandards).toEqual(['erc191'])
    expect(evm.state.signatures).toEqual([
      {
        kind: 'evm',
        address: lowercaseRecipient,
        chainId: getEvmNetworkConfig('mainnet').chainId
      }
    ])

    const nearOnly = createCoordinator({
      kind: 'private-key',
      chainFamily: 'near',
      accountIndex: 0
    })
    const nearReview = await nearOnly.coordinator.prepare(unshield)
    const nearPlan = nearOnly.state.plans.get(nearReview.planId)
    expect(nearReview.sourceAddress).toBe(nearAccount)
    expect(nearReview.destinationAddress).toBe(nearAccount)
    expect(nearPlan.signerId).toBe(nearAccount)
    expect(nearOnly.state.quotes.every(quote => quote.signerId === nearAccount)).toBe(true)
    expect(nearOnly.state.quotes.every(quote => quote.recipient === nearAccount)).toBe(true)
    expect(
      nearOnly.state.quotes.filter(quote => quote.dry === false).map(quote => quote.viewer)
    ).toEqual([{ chainFamily: 'near', walletAddress: nearAccount }])
    expect(nearOnly.state.sessionSigners.every(signer => signer === nearAccount)).toBe(true)
  } finally {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  }
})

function activeNearStorage(source, accountIndex = 0) {
  const generationId = 'generation:near'
  const sourceFingerprint = 'fingerprint:near'
  const keyDomainId = scope.keyDomainId
  const accountId = scope.accountId
  const chainAccountId = 'chain:near'
  return {
    async getActivePointer() {
      return { generationId, sourceFingerprint }
    },
    async getSnapshot() {
      return {
        manifest: {
          status: 'verified',
          generationId,
          sourceFingerprint,
          activeAccount: { keyDomainId, accountId }
        },
        keyDomains: [{ id: keyDomainId, source }],
        accounts: [{ id: accountId, keyDomainId, accountIndex }],
        chainAccounts: [
          {
            id: chainAccountId,
            scope: { keyDomainId, accountId, chainId: 'near:mainnet' },
            identity: { kind: 'account-identifier', value: nearAccount }
          }
        ],
        addresses: [{ chainAccountId, scheme: 'near', value: nearAccount }]
      }
    }
  }
}

function nearDepositIdentity(source) {
  return {
    kind: 'near',
    address: nearAccount,
    addressIndex: 0,
    context: {
      keyDomainSource: source,
      chainAccount: {
        scope: { ...scope, chainId: 'near:mainnet' },
        identity: { kind: 'account-identifier', value: nearAccount }
      }
    }
  }
}

function depositPrepared() {
  return {
    chainId: 'near:mainnet',
    accountIndex: 0,
    transaction: {
      chainId: 'near:mainnet',
      accountIndex: 0,
      signerId: nearAccount,
      receiverId: 'wrap.near',
      nonce: '1',
      blockHash: 'block-hash',
      actions: []
    }
  }
}

test('Shield login keeps a NEAR principal off the legacy EVM session', async () => {
  let loginKind = 'near'
  const chains = []
  const sessionReads = []
  const evmChainId = getEvmNetworkConfig('mainnet').chainId
  const coordinator = new ConfidentialFundingCoordinator({
    network: 'mainnet',
    evmNetworks: [getEvmNetworkConfigs('mainnet')[0]],
    now: () => 1_000_000,
    store: {
      async getSession(_network, _keyDomainId, _accountId, signerId) {
        sessionReads.push(signerId ?? null)
        if (!signerId || signerId === lowercaseRecipient) {
          return {
            accessToken: 'evm-access',
            refreshToken: 'evm-refresh',
            expiresAt: 2_000_000,
            refreshExpiresAt: 3_000_000,
            signerId: lowercaseRecipient
          }
        }
        return null
      },
      async putBalances() {},
      async listPlans() {
        return []
      }
    },
    api: {
      async getBalances() {
        return []
      }
    },
    signer: {
      async assertNamedAccountSigningKey() {},
      async nearShieldLoginKind(chainId) {
        expect(String(chainId)).toBe('near:mainnet')
        return loginKind
      },
      async resolveIdentity(chainId) {
        const id = String(chainId)
        chains.push(id)
        if (!id.startsWith('near:') && loginKind === 'near') {
          throw new Error('EVM identity was requested for a NEAR principal')
        }
        const near = id.startsWith('near:')
        return {
          kind: near ? 'near' : 'evm',
          address: near ? nearAccount : lowercaseRecipient,
          addressIndex: 0,
          context: {
            keyDomainSource: near
              ? { kind: 'hardware', vendor: 'ledger', capabilities: ['evm', 'near'] }
              : { kind: 'software' },
            chainAccount: { scope: { ...scope, chainId: id } }
          }
        }
      }
    },
    repository: new InMemoryTransactionRepository(),
    assets: { get: () => undefined, list: () => [] },
    assetMappings: []
  })

  const nearViewer = { chainFamily: 'near', walletAddress: nearAccount }
  const evmViewer = { chainFamily: 'evm', walletAddress: lowercaseRecipient, signingMode: 'public' }
  await expect(coordinator.resolveShieldAccountViewer(scope)).resolves.toEqual(nearViewer)
  expect(chains).toEqual(['near:mainnet'])
  await expect(
    coordinator.refreshBalances({ network: 'mainnet', ...scope }, false)
  ).rejects.toThrow('Confidential authorization is required')
  expect(sessionReads).toEqual([nearAccount])

  loginKind = 'evm'
  chains.length = 0
  await expect(coordinator.resolveShieldAccountViewer(scope)).resolves.toEqual(evmViewer)
  expect(chains).toEqual([evmChainId])

  loginKind = null
  chains.length = 0
  await expect(coordinator.resolveShieldAccountViewer(scope)).resolves.toEqual(evmViewer)
  expect(chains).toEqual([evmChainId])
})

test('production Ledger NEAR deposits derive the PEA and allow private signing', async t => {
  const channel = globalThis.__BUILD_CHANNEL__
  t.after(() => {
    if (channel === undefined) delete globalThis.__BUILD_CHANNEL__
    else globalThis.__BUILD_CHANNEL__ = channel
  })
  globalThis.__BUILD_CHANNEL__ = 'production'
  const previousChrome = globalThis.chrome
  // Account-identifier resolution reads the access-key catalog.
  globalThis.chrome = {
    storage: {
      local: {
        async get() {
          return {}
        }
      }
    }
  }
  try {
    const ledgerSource = {
      kind: 'hardware',
      vendor: 'ledger',
      firmwareProfile: 'generic',
      capabilities: ['evm', 'near']
    }
    const importedSource = { kind: 'private-key', chainFamily: 'near' }
    const calls = { derive: 0, prepare: [], cancel: 0 }
    const signer = {
      async deriveNearPea() {
        calls.derive += 1
        return { address: 'b'.repeat(64) }
      },
      async prepare(_keyDomainId, payload) {
        calls.prepare.push(payload)
        return {
          commandId: 'command-ledger',
          operation: 'transaction',
          payloadFingerprint: { digestHex: 'd'.repeat(64) },
          execution: { kind: payload.kind === 'near-transaction' ? 'external' : 'internal' },
          expiresAt: Date.now() + 60_000
        }
      },
      async confirm() {
        throw new Error('confirm was not expected')
      },
      async cancel() {
        calls.cancel += 1
      }
    }
    const deposit = createNearShieldDeposit(
      activeNearStorage(importedSource),
      'https://near.example',
      signer
    )
    const imported = await deposit.resolveAccount(nearDepositIdentity(importedSource))
    expect(imported.mainAccountId).toBe(nearAccount)
    expect(imported.peaAccountId).toBe('b'.repeat(64))
    expect(imported.walletSource).toEqual({
      kind: 'private-key',
      chainFamily: 'near',
      accountIndex: 0
    })
    expect(calls.derive).toBe(1)

    calls.derive = 0
    const ledgerDeposit = createNearShieldDeposit(
      activeNearStorage(ledgerSource),
      'https://near.example',
      signer
    )
    const ledger = await ledgerDeposit.resolveAccount(nearDepositIdentity(ledgerSource))
    expect(ledger.mainAccountId).toBe(nearAccount)
    expect(ledger.peaAccountId).toBe('b'.repeat(64))
    expect(ledger.walletSource).toEqual({ kind: 'hardware' })
    expect(ledger.publicKey.startsWith('ed25519:')).toBe(true)
    expect(calls.derive).toBe(1)

    await expect(
      createNearShieldDeposit(
        activeNearStorage({
          kind: 'hardware',
          vendor: 'ledger',
          firmwareProfile: 'generic',
          capabilities: ['evm']
        }),
        'https://near.example',
        signer
      ).resolveAccount(
        nearDepositIdentity({
          kind: 'hardware',
          vendor: 'ledger',
          capabilities: ['evm']
        })
      )
    ).rejects.toThrow('NEAR Shield deposit requires the active NEAR account')
    await expect(
      createNearShieldDeposit(
        activeNearStorage({
          kind: 'hardware',
          vendor: 'keystone',
          firmwareProfile: 'multi-coin',
          capabilities: ['evm', 'near']
        }),
        'https://near.example',
        signer
      ).resolveAccount(nearDepositIdentity({ kind: 'hardware', vendor: 'keystone' }))
    ).rejects.toThrow('NEAR Shield deposit requires the active NEAR account')
    await expect(
      createNearShieldDeposit(
        activeNearStorage(importedSource, 1),
        'https://near.example',
        signer
      ).resolveAccount(nearDepositIdentity(importedSource))
    ).rejects.toThrow('NEAR Shield deposit requires the active NEAR account')
    expect(calls.derive).toBe(1)

    const hardwareIdentity = nearDepositIdentity(ledgerSource)
    const signing = createNearShieldDepositSigning(signer)
    await expect(
      signing.prepare({
        identity: hardwareIdentity,
        kind: 'pea-near-transaction',
        prepared: depositPrepared()
      })
    ).resolves.toMatchObject({
      commandId: 'command-ledger',
      payloadFingerprint: 'd'.repeat(64)
    })
    expect(calls.prepare.map(payload => payload.kind)).toEqual(['pea-near-transaction'])
    expect(calls.cancel).toBe(0)

    const approved = await signing.prepare({
      identity: hardwareIdentity,
      kind: 'near-transaction',
      prepared: depositPrepared()
    })
    expect(approved).toMatchObject({
      commandId: 'command-ledger',
      payloadFingerprint: 'd'.repeat(64)
    })
    expect(calls.prepare.map(payload => payload.kind)).toEqual([
      'pea-near-transaction',
      'near-transaction'
    ])
    expect(calls.cancel).toBe(0)

    const software = createNearShieldDepositSigning({
      ...signer,
      async prepare(_keyDomainId, payload) {
        calls.prepare.push(payload)
        return {
          commandId: 'command-software',
          operation: 'transaction',
          payloadFingerprint: { digestHex: 'e'.repeat(64) },
          execution: { kind: 'internal' },
          expiresAt: Date.now() + 60_000
        }
      }
    })
    await expect(
      software.prepare({
        identity: nearDepositIdentity(importedSource),
        kind: 'pea-near-transaction',
        prepared: depositPrepared()
      })
    ).resolves.toMatchObject({ commandId: 'command-software' })
    expect(calls.cancel).toBe(0)

    const expired = createNearShieldDepositSigning({
      ...signer,
      async prepare() {
        return {
          commandId: 'command-expired',
          operation: 'transaction',
          payloadFingerprint: { digestHex: 'f'.repeat(64) },
          execution: { kind: 'external' },
          expiresAt: Date.now() - 1
        }
      }
    })
    await expect(
      expired.prepare({
        identity: hardwareIdentity,
        kind: 'near-transaction',
        prepared: depositPrepared()
      })
    ).rejects.toThrow('NEAR Shield signing request cannot be approved')
    expect(calls.cancel).toBe(1)
  } finally {
    if (previousChrome === undefined) delete globalThis.chrome
    else globalThis.chrome = previousChrome
  }
})

test('a rejected hardware NEAR status proof leaves the broadcast deposit confirming', async () => {
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
  const chains = createInitialProductChainRegistry('mainnet')
  const assets = createAssetRegistry(chains, getBundledInitialProductAssetDefinitions('mainnet'))
  const now = 1_000_000
  const events = []
  const plans = new Map()
  let statusProofs = 0
  const hardware = {
    kind: 'hardware',
    vendor: 'ledger',
    firmwareProfile: 'generic',
    capabilities: ['evm', 'near']
  }
  const coordinator = new ConfidentialFundingCoordinator({
    network: 'mainnet',
    api: {
      async getBalances() {
        return [{ tokenId: 'nep141:wrap.near', available: '5000', source: 'confidential' }]
      },
      async quote(input) {
        const deadline = new Date(now + 60_000).toISOString()
        return {
          correlationId: 'near-hardware',
          oneClickOrder: {
            depositAddress: nearAccount,
            viewer: { chainFamily: 'near', walletAddress: input.refundTo }
          },
          quoteRequest: {
            swapType: 'EXACT_INPUT',
            confidentiality: 'basic',
            originAsset: input.originAsset,
            destinationAsset: input.destinationAsset,
            amount: input.amountRaw,
            refundTo: input.refundTo ?? input.signerId,
            depositType: input.depositType,
            refundType: input.refundType,
            recipient: input.recipient,
            recipientType: input.recipientType,
            slippageTolerance: input.slippageBps,
            deadline,
            dry: input.dry
          },
          quote: {
            amountIn: input.amountRaw,
            amountOut: input.amountRaw,
            minAmountOut: input.amountRaw,
            depositAddress: nearAccount,
            deadline
          }
        }
      }
    },
    queryOneClickOrderStatus: async ({ requireAuthorization }) => {
      events.push(requireAuthorization ? 'required-status' : 'status')
      return null
    },
    authorizeOneClickOrderOwner: async (_scope, sign) => {
      events.push('authorize')
      await sign({
        id: 'challenge-id',
        message: 'Rhea 1Click Order Status Read Authorization v1',
        expiresAt: now + 60_000,
        near: { recipient: 'rhea.near', nonce: Uint8Array.from(Buffer.alloc(32, 3)) }
      })
    },
    store: {
      async getSession() {
        return {
          accessToken: 'near-access',
          refreshToken: 'near-refresh',
          expiresAt: now + 1_000_000,
          refreshExpiresAt: now + 2_000_000,
          signerId: nearAccount
        }
      },
      async putBalances() {},
      async putPlan(plan) {
        plans.set(plan.planId, plan)
      },
      async getPlan(planId) {
        return plans.get(planId) ?? null
      },
      async listPlans() {
        return [...plans.values()]
      },
      async deletePlan(planId) {
        plans.delete(planId)
      }
    },
    signer: {
      async assertNamedAccountSigningKey() {},
      async nearShieldLoginKind() {
        return 'near'
      },
      async resolveIdentity() {
        return {
          kind: 'near',
          address: nearAccount,
          addressIndex: 0,
          context: {
            chainAccount: { scope: { ...scope, chainId: 'near:mainnet' } },
            keyDomainSource: hardware
          }
        }
      },
      async signNearOrderStatus() {
        events.push('sign')
        statusProofs += 1
        if (statusProofs > 1) throw new Error('User rejected')
        return {
          accountId: nearAccount,
          publicKey: 'ed25519:status-key',
          signature: Buffer.alloc(64, 9).toString('base64')
        }
      }
    },
    repository: new InMemoryTransactionRepository(),
    assets,
    evmNetworks: [getEvmNetworkConfigs('mainnet')[0]],
    assetMappings: Object.freeze([
      { assetId: 'near:mainnet/slip44:397', protocolAssetId: 'nep141:wrap.near' }
    ]),
    now: () => now,
    scheduleMonitoring: async () => {},
    nearDeposit: {
      async resolveAccount() {
        return {
          accountIndex: 0,
          mainAccountId: nearAccount,
          publicKey: 'ed25519:11111111111111111111111111111111',
          peaAccountId: null,
          walletSource: { kind: 'hardware' }
        }
      },
      adapter: {
        kind: 'near',
        async prepareDeposit() {
          return {
            commandId: 'command-one',
            payloadFingerprint: 'c'.repeat(64),
            expiresAt: now + 60_000,
            preparedTransfer: { kind: 'intents-deposit' }
          }
        },
        async confirmDeposit() {
          return { rawTransaction: 'AQ==', transactionHash: 'near-broadcast-hash' }
        },
        async cancelDeposit() {}
      },
      async broadcastSignedTransaction(rawTransaction) {
        events.push('broadcast')
        expect(rawTransaction).toBe('AQ==')
        return 'near-broadcast-hash'
      },
      async getTransactionStatus() {
        return { status: 'pending' }
      }
    }
  })
  try {
    const review = await coordinator.prepare({
      network: 'mainnet',
      ...scope,
      operation: 'deposit',
      sourceDomain: 'public',
      destinationDomain: 'shield',
      source: {
        chainId: 'near:mainnet',
        chainName: 'near',
        assetId: 'near:mainnet/slip44:397',
        protocolAssetId: 'nep141:wrap.near',
        amountRaw: '1000'
      },
      destination: {
        chainId: 'near:mainnet',
        chainName: 'near',
        assetId: 'near:mainnet/slip44:397',
        protocolAssetId: 'nep141:wrap.near'
      },
      slippageBps: 50
    })
    const confirmed = await coordinator.confirm(review.planId, review.payloadFingerprint)
    expect(confirmed.phase).toBe('deposit-confirming')
    await coordinator.continuePlan(review.planId)
    expect(plans.get(review.planId).phase).toBe('deposit-confirming')
    expect(plans.get(review.planId).errorStatus).toBeUndefined()
    expect(events.slice(0, 3)).toEqual(['broadcast', 'authorize', 'sign'])
    expect(events).toContain('status')
    expect(events.filter(event => event !== 'status')).toEqual(['broadcast', 'authorize', 'sign'])
    await expect(coordinator.ensureDepositOrderStatus(review.planId)).rejects.toThrow(
      'User rejected'
    )
    expect(events.slice(-2)).toEqual(['authorize', 'sign'])
    expect(plans.get(review.planId).phase).toBe('deposit-confirming')
  } finally {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  }
})

const principalEvmAddress = '0x1111111111111111111111111111111111111111'
const principalEvmChainId = getEvmNetworkConfig('mainnet').chainId
const principalNow = 1_000_000

function principalWalletSource(loginKind) {
  return loginKind === 'evm'
    ? {
        kind: 'hardware',
        vendor: 'ledger',
        capabilities: ['evm', 'near'],
        confidentialPrincipal: 'evm'
      }
    : {
        kind: 'hardware',
        vendor: 'ledger',
        capabilities: ['evm', 'near']
      }
}

function principalIdentity(kind, chainId, loginKind) {
  return {
    kind,
    address: kind === 'near' ? nearAccount : principalEvmAddress,
    peaAddress: kind === 'evm' ? '0x2222222222222222222222222222222222222222' : undefined,
    addressIndex: 0,
    context: {
      keyDomainSource: principalWalletSource(loginKind),
      chainAccount: {
        scope: { ...scope, chainId },
        ...(kind === 'evm'
          ? {
              identity: { kind: 'account-identifier', value: principalEvmAddress },
              derivation: { scheme: 'bip44', path: "m/44'/60'/0'/0/0" }
            }
          : {})
      }
    }
  }
}

function createPrincipalCoordinator(loginKind, nearAdapter = {}) {
  const quotes = []
  const records = new Map()
  const plans = new Map()
  const preparedIdentities = []
  const confirmIdentities = []
  const coordinator = new ConfidentialFundingCoordinator({
    network: 'mainnet',
    evmNetworks: [{ chainId: principalEvmChainId, rpcUrl: 'https://rpc.example.test' }],
    now: () => principalNow,
    createId: () => `shield-deposit-principal-${quotes.length + records.size + 1}`,
    scheduleMonitoring: async () => {},
    authorizeOneClickOrderOwner: async () => {},
    assets: {
      get: id => ({
        asset: { id, chainId: id.split('/')[0], kind: 'native', namespace: 'slip44' },
        metadata: { symbol: 'ASSET', decimals: id.startsWith('near:') ? 24 : 18 }
      }),
      list: () => []
    },
    assetMappings: [
      { assetId: `${principalEvmChainId}/slip44:60`, protocolAssetId: 'nep141:eth.omft.near' },
      { assetId: 'near:mainnet/slip44:397', protocolAssetId: 'nep141:wrap.near' },
      { assetId: 'near:mainnet/nep141:wrap.near', protocolAssetId: 'nep141:wrap.near' }
    ],
    store: {
      getSession: async () => ({
        accessToken: 'session',
        refreshToken: 'refresh',
        expiresAt: principalNow + 1_000_000,
        refreshExpiresAt: principalNow + 2_000_000
      }),
      putBalances: async () => {},
      listPlans: async () => [...plans.values()],
      getPlan: async planId => plans.get(planId) ?? null,
      putPlan: async plan => {
        plans.set(plan.planId, plan)
      },
      deletePlan: async planId => {
        plans.delete(planId)
      },
      listExternalDeposits: async () => [...records.values()],
      putExternalDeposit: async record => {
        records.set(record.depositId, record)
      }
    },
    signer: {
      async assertNamedAccountSigningKey() {},
      nearShieldLoginKind: async () => loginKind,
      resolveIdentity: async chainId => {
        const id = String(chainId)
        if (id.startsWith('near:')) return principalIdentity('near', id, loginKind)
        if (id.startsWith('eip155:')) return principalIdentity('evm', id, loginKind)
        throw new Error(`Wallet cannot resolve ${id}`)
      },
      signMessage: async () => {
        throw new Error('deposit quote must not sign')
      },
      prepareTransaction: async ({ identity }) => {
        preparedIdentities.push(identity)
        return {
          commandId: 'command-principal',
          payloadFingerprint: 'a'.repeat(64),
          expiresAt: principalNow + 60_000
        }
      },
      confirmTransaction: async ({ identity }) => {
        confirmIdentities.push(identity)
        throw new Error('confirm-reached')
      },
      cancelTransaction: async () => {}
    },
    api: {
      getBalances: async () => [],
      quote: async request => {
        quotes.push(request)
        const deadline = new Date(principalNow + 60_000).toISOString()
        return {
          correlationId: 'quote-principal',
          quoteRequest: {
            dry: request.dry,
            swapType: 'EXACT_INPUT',
            confidentiality: 'basic',
            originAsset: request.originAsset,
            destinationAsset: request.destinationAsset,
            amount: request.amountRaw,
            refundTo: request.refundTo ?? request.signerId,
            recipient: request.recipient,
            depositType: request.depositType,
            refundType: request.refundType,
            recipientType: request.recipientType,
            slippageTolerance: request.slippageBps,
            deadline
          },
          quote: {
            amountIn: request.amountRaw,
            amountOut: request.amountRaw,
            minAmountOut: request.amountRaw,
            depositAddress: request.originAsset.includes('wrap.near')
              ? nearAccount
              : '0x3333333333333333333333333333333333333333',
            deadline
          }
        }
      }
    },
    repository: new InMemoryTransactionRepository(),
    nearDeposit: {
      async resolveAccount() {
        return {
          accountIndex: 0,
          mainAccountId: nearAccount,
          publicKey: 'ed25519:11111111111111111111111111111111',
          peaAccountId: null,
          walletSource: principalWalletSource(loginKind)
        }
      },
      adapter: {
        kind: 'near',
        async prepareDeposit() {
          throw new Error('quote-captured')
        },
        async confirmDeposit() {
          throw new Error('confirm was not expected')
        },
        async cancelDeposit() {},
        ...nearAdapter
      },
      async broadcastSignedTransaction() {
        throw new Error('broadcast was not expected')
      },
      async getTransactionStatus() {
        return { status: 'unknown' }
      }
    }
  })
  coordinator.rpcByChain.set(principalEvmChainId, {
    assertExpectedChain: async () => {},
    getPendingNonce: async () => '0',
    getNativeBalance: async () => '1000000000000000000',
    simulateCall: async () => '0x',
    estimateGas: async () => '21000',
    getMaximumPriorityFeePerGas: async () => '1000000000',
    getLatestBlockFee: async () => ({ blockNumber: '1', baseFeePerGas: '1000000000' }),
    broadcastRawTransaction: async () => {
      throw new Error('broadcast was not expected')
    }
  })
  return { coordinator, quotes, plans, preparedIdentities, confirmIdentities }
}

function principalDeposit(chainId, assetId, protocolAssetId) {
  return {
    network: 'mainnet',
    ...scope,
    operation: 'deposit',
    sourceDomain: 'public',
    destinationDomain: 'shield',
    source: {
      chainId,
      chainName: chainId.startsWith('near:') ? 'near' : 'eth',
      assetId,
      protocolAssetId,
      amountRaw: '1000'
    },
    destination: {
      chainId,
      chainName: chainId.startsWith('near:') ? 'near' : 'eth',
      assetId,
      protocolAssetId
    },
    slippageBps: 50
  }
}

function principalQuoteFields(quotes) {
  return quotes.map(quote => ({
    recipient: quote.recipient,
    signerId: quote.signerId,
    refundTo: quote.refundTo,
    viewer: quote.viewer
  }))
}

test('NEAR principal Shield deposits credit the NEAR account from every source chain', async () => {
  const { coordinator, quotes, plans, preparedIdentities, confirmIdentities } =
    createPrincipalCoordinator('near')
  const evmReview = await coordinator.prepare(
    principalDeposit(
      principalEvmChainId,
      `${principalEvmChainId}/slip44:60`,
      'nep141:eth.omft.near'
    )
  )
  await coordinator
    .prepare(principalDeposit('near:mainnet', 'near:mainnet/slip44:397', 'nep141:wrap.near'))
    .catch(() => {})
  expect(principalQuoteFields(quotes)).toEqual([
    {
      recipient: nearAccount,
      signerId: nearAccount,
      refundTo: principalEvmAddress,
      viewer: { chainFamily: 'near', walletAddress: nearAccount }
    },
    {
      recipient: nearAccount,
      signerId: nearAccount,
      refundTo: nearAccount,
      viewer: { chainFamily: 'near', walletAddress: nearAccount }
    }
  ])
  const evmPlan = plans.get(evmReview.planId)
  expect(evmPlan.signerId).toBe(nearAccount)
  expect(evmPlan.source.address).toBe(principalEvmAddress)
  expect(preparedIdentities).toHaveLength(1)
  expect(preparedIdentities[0].kind).toBe('evm')
  expect(preparedIdentities[0].address).toBe(principalEvmAddress)
  await expect(coordinator.confirm(evmReview.planId, evmReview.payloadFingerprint)).rejects.toThrow(
    'confirm-reached'
  )
  expect(confirmIdentities).toHaveLength(1)
  expect(confirmIdentities[0].kind).toBe('evm')
  expect(confirmIdentities[0].address).toBe(principalEvmAddress)
})

test('a Shield deposit reviewed for an inactive NEAR sender is replaced and never confirmed', async () => {
  const block = { blockHash: '1'.repeat(32), blockHeight: 10 }
  const noCost = { executionGas: '0', sendNotSirGas: '0', sendSirGas: '0' }
  let active = false
  let prepared = 0
  const cancelled = []
  const { coordinator, plans } = createPrincipalCoordinator('near', {
    async prepareDeposit(input) {
      const preparedTransfer = await prepareNearIntentsDeposit({
        chainId: 'near:mainnet',
        accountIndex: 0,
        signerId: nearAccount,
        publicKey: `ed25519:${encodeNearBase58(Buffer.from(nearAccount, 'hex'))}`,
        depositAddress: input.recipient,
        amountRaw: input.amountRaw,
        wrapShortfall: false,
        stationPaysGas: input.stationPaysGas,
        allowInactiveSender: input.allowInactiveSender,
        rpc: {
          assertExpectedChain: async () => {},
          getAccount: async accountId =>
            active
              ? {
                  accountId,
                  amountRaw: '9'.repeat(24),
                  lockedRaw: '0',
                  storageUsage: 182,
                  ...block
                }
              : null,
          getAccessKey: async (accountId, publicKey) =>
            active
              ? { accountId, publicKey, nonce: '1', permission: { kind: 'full-access' }, ...block }
              : null,
          getFinalBlock: async () => ({ hash: block.blockHash, height: block.blockHeight }),
          getGasPrice: async () => '100000000',
          getNativeTransferCostConfig: async () => ({
            chainId: 'near:mainnet',
            minGasPurchasePriceRaw: '1000000000',
            accountCreationChargeRaw: '0',
            storageAmountPerByteRaw: '10000000000000000000',
            actionReceiptCreation: noCost,
            transfer: noCost,
            createAccount: noCost,
            addFullAccessKey: noCost,
            functionCall: noCost,
            functionCallPerByte: noCost
          }),
          getFungibleTokenBalance: async (contractId, accountId) => ({
            contractId,
            accountId,
            amountRaw: '1000',
            ...block
          }),
          isFungibleTokenAccountRegistered: async () => true,
          isTransferRecipientRegistered: async () => true
        }
      })
      prepared += 1
      return {
        commandId: `command-near-${prepared}`,
        payloadFingerprint: String(prepared).repeat(64),
        expiresAt: principalNow + 60_000,
        preparedTransfer
      }
    },
    async cancelDeposit({ commandId }) {
      cancelled.push(commandId)
    }
  })
  const request = {
    ...principalDeposit('near:mainnet', 'near:mainnet/nep141:wrap.near', 'nep141:wrap.near'),
    stationPaysGas: true
  }
  await expect(coordinator.prepare(request)).rejects.toMatchObject({ code: 'sender-not-found' })
  const reviewRequest = { ...request, allowInactiveSender: true }
  const review = await coordinator.prepare(reviewRequest)
  await expect(coordinator.confirm(review.planId, review.payloadFingerprint)).rejects.toThrow(
    /not active/
  )
  active = true
  const replacement = await coordinator.prepare(reviewRequest)
  expect(replacement.planId).not.toBe(review.planId)
  expect(plans.has(review.planId)).toBe(false)
  expect(cancelled).toContain('command-near-1')
  await expect(
    coordinator.confirm(replacement.planId, replacement.payloadFingerprint)
  ).rejects.toThrow('confirm was not expected')
})

test('EVM principal Shield deposits credit the EVM account from every source chain', async () => {
  const { coordinator, quotes, plans, preparedIdentities, confirmIdentities } =
    createPrincipalCoordinator('evm')
  const evmReview = await coordinator.prepare(
    principalDeposit(
      principalEvmChainId,
      `${principalEvmChainId}/slip44:60`,
      'nep141:eth.omft.near'
    )
  )
  await coordinator
    .prepare(principalDeposit('near:mainnet', 'near:mainnet/slip44:397', 'nep141:wrap.near'))
    .catch(() => {})
  expect(principalQuoteFields(quotes)).toEqual([
    {
      recipient: principalEvmAddress,
      signerId: principalEvmAddress,
      refundTo: principalEvmAddress,
      viewer: { chainFamily: 'evm', walletAddress: principalEvmAddress, signingMode: 'public' }
    },
    {
      recipient: principalEvmAddress,
      signerId: principalEvmAddress,
      refundTo: nearAccount,
      viewer: { chainFamily: 'evm', walletAddress: principalEvmAddress, signingMode: 'public' }
    }
  ])
  const evmPlan = plans.get(evmReview.planId)
  expect(evmPlan.signerId).toBe(principalEvmAddress)
  expect(evmPlan.source.address).toBe(principalEvmAddress)
  expect(preparedIdentities).toHaveLength(1)
  expect(preparedIdentities[0].kind).toBe('evm')
  expect(preparedIdentities[0].address).toBe(principalEvmAddress)
  await expect(coordinator.confirm(evmReview.planId, evmReview.payloadFingerprint)).rejects.toThrow(
    'confirm-reached'
  )
  expect(confirmIdentities).toHaveLength(1)
  expect(confirmIdentities[0].kind).toBe('evm')
  expect(confirmIdentities[0].address).toBe(principalEvmAddress)
})

test('NEAR principal external EVM receive credits the NEAR account and refunds the supplied address', async () => {
  const { coordinator, quotes } = createPrincipalCoordinator('near')
  const refundAddress = '0x4444444444444444444444444444444444444444'
  const created = await coordinator.createExternalDeposit({
    network: 'mainnet',
    ...scope,
    refundAddress,
    requestId: 'near-principal-evm-receive',
    source: {
      chainId: principalEvmChainId,
      chainName: 'Ethereum',
      assetId: `${principalEvmChainId}/slip44:60`,
      protocolAssetId: 'nep141:eth.omft.near',
      amountRaw: '1000'
    }
  })
  expect(principalQuoteFields(quotes)).toEqual([
    {
      recipient: nearAccount,
      signerId: nearAccount,
      refundTo: refundAddress,
      viewer: { chainFamily: 'near', walletAddress: nearAccount }
    }
  ])
  expect(created.signerId).toBe(nearAccount)
  expect(created.refundAddress).toBe(refundAddress)
})

test('confidential funding client accepts a NEAR Shield deposit preview address', async () => {
  const preview = {
    amountOutRaw: '1000',
    amountInRaw: '1000',
    minimumOutputRaw: '1000',
    expiresAt: Date.now() + 60_000,
    depositAddress: nearAccount
  }
  const client = createConfidentialFundingClient(async () => ({ result: preview }))
  await expect(
    client.preview({
      network: 'mainnet',
      ...scope,
      operation: 'deposit',
      sourceDomain: 'public',
      destinationDomain: 'shield',
      source: {
        chainId: 'near:mainnet',
        chainName: 'near',
        assetId: 'near:mainnet/slip44:397',
        protocolAssetId: 'nep141:wrap.near',
        amountRaw: '1000'
      },
      destination: {
        chainId: 'near:mainnet',
        chainName: 'near',
        assetId: 'near:mainnet/slip44:397',
        protocolAssetId: 'nep141:wrap.near'
      },
      slippageBps: 50
    })
  ).resolves.toMatchObject({ depositAddress: nearAccount, amountOutRaw: '1000' })
})

test('Confidential funding feeSelection is kept only for public or private EVM sources', () => {
  const feeSelection = { kind: 'tier', tier: 'fast' }
  const evmDeposit = {
    sourceDomain: 'public',
    source: { chainId: 'eip155:1' }
  }
  const nearDeposit = {
    sourceDomain: 'public',
    source: { chainId: 'near:mainnet' },
    feeSelection: { kind: 'tier', tier: 'standard' }
  }
  const shieldWithdraw = {
    sourceDomain: 'shield',
    source: { chainId: 'eip155:1' },
    feeSelection: { kind: 'tier', tier: 'standard' }
  }

  expect(applyConfidentialFundingFeeSelection(evmDeposit, feeSelection)).toEqual({
    ...evmDeposit,
    feeSelection
  })
  expect(applyConfidentialFundingFeeSelection(nearDeposit, feeSelection)).toEqual({
    sourceDomain: 'public',
    source: { chainId: 'near:mainnet' }
  })
  expect(applyConfidentialFundingFeeSelection(shieldWithdraw, feeSelection)).toEqual({
    sourceDomain: 'shield',
    source: { chainId: 'eip155:1' }
  })
})

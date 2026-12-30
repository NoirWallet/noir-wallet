import { test } from 'node:test'
import { createHash } from 'node:crypto'
import { expect } from '@playwright/test'
import { isEvmConfidentialDepositIdentity } from '../../../src/background/confidential-funding-adapters.ts'
import { keccak256, parseSignature } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import {
  EvmMessageExecution,
  bindEvmMessageDevice
} from '../../../src/infrastructure/keyring/evm-message-signing.ts'
import { testDevice, testEvmCredential } from '../hardware/test-device.mjs'
import { bindHardwareAdapters } from '../../../src/background/hardware/registry.ts'
import { createEvmDeviceSigner } from '../../../src/infrastructure/keyring/evm-device-adapter.ts'
import { EvmTransactionSigning } from '../../../src/infrastructure/keyring/evm-transaction-signing.ts'
import { globalPeaReader } from '../../../src/infrastructure/chains/evm/evm-account-identity.ts'
import { createEvmPersonalMessageSummary } from '../../../src/core/keyring/domain/evm-personal-message-summary.ts'
import { FetchError } from '../../../src/lib/fetch/errors.ts'
import {
  ConfidentialFundingApi,
  parseConfidentialOneClickStatus
} from '../../../src/services/confidential/confidential-funding-api.ts'
import { ConfidentialFundingCoordinator } from '../../../src/background/confidential-funding-coordinator.ts'
import { readNativeZecActiveAccountSnapshot } from '../../../src/background/native-zec-active-account.ts'
import { ConfidentialFundingSigner } from '../../../src/background/confidential-funding-signer.ts'
import {
  createBackgroundConfidentialFundingApi,
  createBackgroundConfidentialFundingCoordinator
} from '../../../src/background/confidential-funding.ts'
import { userEvmAssetToDefinition } from '../../../src/core/chains/user-assets/user-evm-asset.ts'
import { getActiveChainEndpointSettings } from '../../../src/core/chains/chain-endpoint-settings.ts'
import { createIntentsWalletAssetCatalog } from '../../../src/core/services/intents-wallet-assets.ts'
import { encodeSolanaBase58 } from '../../../src/infrastructure/chains/solana/solana-rpc-codecs.ts'
import { InMemoryTransactionRepository } from '../../../src/infrastructure/persistence/repositories/in-memory-transaction-repository.ts'
import { assertPersistableTransactionGraph } from '../../../src/infrastructure/persistence/repositories/transaction-repository-support.ts'
import {
  createExternalShieldDepositGraph,
  hasExternalShieldDepositFunding,
  isExternalShieldDepositPending,
  shouldAutoRefreshExternalShieldDeposit,
  projectExternalShieldDepositActivityGraph,
  externalShieldDepositFailureMessage
} from '../../../src/core/services/confidential-funding/confidential-external-deposit.ts'
import { shieldReceiveFailureMessage } from '../../../src/services/confidential/shield-receive.ts'
import { createTranslator, english } from '../../../src/i18n/translator.ts'

import {
  aggregateConfidentialSettlement,
  assertDirectConfidentialWithdrawIntentBinding,
  assertConfidentialIntentBinding,
  assertConfidentialQuoteBinding,
  fingerprintConfidentialValue,
  mergeConfidentialWithdrawObservation,
  scaleConfidentialBaseAmount,
  splitConfidentialFundingAmount
} from '../../../src/core/services/confidential-funding/confidential-funding-model.ts'
import { confidentialPrivateTokenId } from '../../../src/core/services/confidential-funding/confidential-funding-portfolio.ts'
import {
  getActivityDetailTitle,
  getActivityRouteTitle
} from '../../../src/popup/services/multichain-activity-presentation.ts'
import { getEvmNetworkConfigs } from '../../../src/config/networks.ts'
import {
  createInitialProductChainRegistry,
  getZcashChainId
} from '../../../src/core/chains/registry/index.ts'
import {
  listShieldReceiveTokens,
  resolveShieldReceiveSelection
} from '../../../src/popup/services/shield-receive.ts'
import {
  availableDepositTokens,
  defaultDepositRefundAddress,
  depositRefundAddressError,
  depositSourceAssetId,
  depositStatusLabel,
  canPayShieldDeposit,
  depositTokenForNetwork,
  formatDepositAmount,
  formatMinimumDepositPaymentAmount,
  formatShieldReceiveMinimumDeposit,
  listDepositTokenChoices
} from '../../../src/popup/services/shield-deposit-options.ts'

const unusedNearContractView = async () => {
  throw new Error('NEAR contract view is unavailable')
}

test('passive Confidential balance reads resolve the Shield account before the session', async () => {
  const scope = { network: 'mainnet', keyDomainId: 'wallet:one', accountId: 'account:one' }
  const address = '0x1111111111111111111111111111111111111111'
  const usableSession = { accessToken: 'synthetic', expiresAt: 1_000_000_000 }
  let session = null
  let identityAccountId = scope.accountId
  let identityReads = 0
  let balanceReads = 0
  let signingCalls = 0
  const sessionReads = []
  const coordinator = new ConfidentialFundingCoordinator({
    network: 'mainnet',
    evmNetworks: [{ chainId: 'eip155:1', rpcUrl: 'https://rpc.example.test' }],
    now: () => 1_000,
    store: {
      getSession: async (_network, _domain, _account, signerId) => {
        sessionReads.push(signerId ?? null)
        return session
      },
      putSession: async (_network, _domain, _account, value) => {
        session = value
      },
      putBalances: async () => {}
    },
    signer: {
      nearShieldLoginKind: async () => null,
      resolveIdentity: async () => {
        identityReads += 1
        return {
          address,
          context: {
            keyDomainSource: { kind: 'software' },
            chainAccount: {
              scope: { keyDomainId: scope.keyDomainId, accountId: identityAccountId }
            }
          }
        }
      },
      signMessage: async () => {
        signingCalls += 1
        return 'signed'
      }
    },
    api: {
      createAuthPayload: async () => ({ payload: 'challenge' }),
      authenticate: async () => usableSession,
      getBalances: async () => {
        balanceReads += 1
        return []
      }
    }
  })

  await expect(coordinator.refreshBalances(scope, false)).rejects.toThrow(
    'Confidential authorization is required'
  )
  expect(identityReads).toBe(1)
  expect(sessionReads).toEqual([address])
  expect(balanceReads).toBe(0)

  session = usableSession
  identityAccountId = 'account:other'
  await expect(coordinator.refreshBalances(scope, false)).rejects.toThrow(
    'Active Wallet Account changed'
  )
  expect(identityReads).toBe(2)
  expect(sessionReads).toEqual([address])
  expect(balanceReads).toBe(0)

  identityAccountId = scope.accountId
  await expect(coordinator.refreshBalances(scope, false)).resolves.toEqual([])
  expect(balanceReads).toBe(1)
  expect(signingCalls).toBe(0)

  session = null
  await expect(coordinator.refreshBalances(scope, true)).resolves.toEqual([])
  expect(signingCalls).toBe(1)
  expect(balanceReads).toBe(2)
})

test('Shield device signatures bind the exact message, account and approval expiry', async () => {
  const account = privateKeyToAccount(`0x${'11'.repeat(32)}`)
  const other = privateKeyToAccount(`0x${'22'.repeat(32)}`)
  const chainId = 'eip155:1'
  const path = "m/44'/60'/0'/0/0"
  const payload = '{"intents":[]}'
  let accountId = 'account:one'
  let requests = 0
  let respond = request => account.signMessage({ message: { raw: request.messageHex } })
  const loadContext = async () => ({
    generationId: 'generation:one',
    keyDomainSource: { kind: 'hardware', ...testDevice },
    chainAccount: {
      id: `evm:${accountId}`,
      createdAt: 1,
      scope: { keyDomainId: 'wallet:one', accountId, chainId },
      derivation: { scheme: 'bip44', path },
      identity: { kind: 'account-identifier', value: account.address }
    }
  })
  const lookup = bindHardwareAdapters({
    [testDevice.vendor]: {
      evm: {
        async sign(signer, request, binding) {
          requests++
          expect(signer.derivationPath).toBe(path)
          expect(request.kind).toBe('personal-sign')
          await binding.validate()
          return { signatureHex: await respond(request) }
        }
      }
    }
  })
  const sign = createEvmDeviceSigner(vendor => lookup(vendor)?.evm?.sign)
  const resolver = await testEvmCredential(await loadContext(), account, other)
  const hardware = bindEvmMessageDevice(resolver, async () => 'unlock-epoch', sign)
  const signer = new ConfidentialFundingSigner(
    {
      messages: new EvmMessageExecution({ signer: {}, loadContext, hardware }),
      readers: { readHardwarePrivateAddress: async () => undefined }
    },
    loadContext
  )
  const identity = await signer.resolveIdentity(chainId)
  expect(identity.peaAddress).toBeUndefined()
  await expect(signer.signMessage({ identity, chainId, payload })).resolves.toMatchObject({
    standard: 'erc191',
    payload,
    signature: expect.stringMatching(/^secp256k1:/)
  })

  respond = request => other.signMessage({ message: { raw: request.messageHex } })
  await expect(signer.signMessage({ identity, chainId, payload })).rejects.toThrow('does not match')

  respond = () => account.signMessage({ message: 'changed intent' })
  await expect(signer.signMessage({ identity, chainId, payload })).rejects.toThrow('does not match')

  respond = async () => {
    throw new Error('User rejected')
  }
  await expect(signer.signMessage({ identity, chainId, payload })).rejects.toThrow('User rejected')

  respond = request => {
    accountId = 'account:new'
    return account.signMessage({ message: { raw: request.messageHex } })
  }
  await expect(signer.signMessage({ identity, chainId, payload })).rejects.toThrow(
    'Account changed'
  )
  accountId = 'account:one'
  await expect(signer.signMessage({ identity, chainId, payload, expiresAt: 1 })).rejects.toThrow(
    'expired'
  )
  expect(requests).toBe(5)
})

test('Shield binds a Private deposit to its source chain, reviewed bytes and unlock session', async t => {
  const channel = globalThis.__BUILD_CHANNEL__
  t.after(() => {
    globalThis.__BUILD_CHANNEL__ = channel
  })
  globalThis.__BUILD_CHANNEL__ = 'development'
  const main = privateKeyToAccount(`0x${'11'.repeat(32)}`)
  const account = privateKeyToAccount(`0x${'22'.repeat(32)}`)
  const address = account.address.toLowerCase()
  const recipient = `0x${'33'.repeat(20)}`
  const prepared = {
    kind: 'native-transfer',
    chainId: 'eip155:1',
    addressIndex: 0,
    from: address,
    assetId: 'eip155:1/slip44:60',
    recipient,
    amountRaw: '123',
    observedBlockNumber: '100',
    transaction: {
      type: 'legacy',
      chainId: '1',
      nonce: '7',
      gasPrice: '3000000000',
      gasLimit: '21000',
      to: recipient,
      value: '123',
      input: '0x'
    },
    createdAt: 1000
  }
  const loadContext = async chainId => ({
    generationId: 'generation:one',
    keyDomainSource: { kind: 'hardware', ...testDevice },
    chainAccount: {
      id: `account:${chainId}`,
      createdAt: 1,
      scope: { keyDomainId: 'wallet:one', accountId: 'account:one', chainId },
      derivation: { scheme: 'bip44', path: "m/44'/60'/0'/0/0" },
      identity: { kind: 'account-identifier', value: main.address }
    }
  })
  let epoch = 'first'
  const device = await testEvmCredential(await loadContext(prepared.chainId), main, account)
  let changed = false
  let requests = 0
  const transactions = new EvmTransactionSigning({
    signer: {},
    runActiveOperation: operation => operation(),
    hardware: {
      getUnlockEpoch: async () => epoch,
      device: {
        resolve: async (chainAccount, mode) => {
          expect(chainAccount.scope.chainId).toBe(prepared.chainId)
          expect(mode).toBe('private')
          const signer = await device.resolve(chainAccount, mode)
          expect(signer.vendor).toBe(testDevice.vendor)
          return changed ? { ...signer, derivationPath: "m/44'/60'/1000001'/0/0" } : signer
        }
      },
      async sign(_, serialized, binding) {
        requests++
        await binding.validate()
        expect(binding.payloadFingerprint.digestHex).toBe(
          createHash('sha256')
            .update(Buffer.from(serialized.slice(2), 'hex'))
            .digest('hex')
        )
        const { r, s, yParity } = parseSignature(
          await account.sign({ hash: keccak256(serialized) })
        )
        if (requests === 2) epoch = 'relocked'
        if (requests === 3) changed = true
        return `${r}${s.slice(2)}0${yParity}`
      }
    }
  })
  const signer = new ConfidentialFundingSigner(
    { transactions, readers: { readHardwarePrivateAddress: async () => address } },
    loadContext
  )
  const source = {
    identity: await signer.resolveIdentity(prepared.chainId),
    prepared,
    sourceDomain: 'private'
  }
  const request = {
    identity: await signer.resolveIdentity('eip155:56'),
    preparedTransfer: prepared,
    sourceDomain: 'private',
    ...(await signer.prepareTransaction(source))
  }
  await expect(signer.confirmTransaction({ ...request, sourceDomain: 'public' })).rejects.toThrow(
    /selected account/
  )
  await expect(
    signer.confirmTransaction({
      ...request,
      preparedTransfer: { ...prepared, transaction: { ...prepared.transaction, gasPrice: '1' } }
    })
  ).rejects.toThrow(/changed/)
  await expect(
    signer.confirmTransaction({ ...request, payloadFingerprint: '0'.repeat(64) })
  ).rejects.toThrow(/changed/)
  expect(requests).toBe(0)
  await expect(signer.confirmTransaction(request)).resolves.toMatchObject({ prepared })
  await expect(signer.confirmTransaction(request)).rejects.toThrow(/unavailable/)
  await expect(
    signer.confirmTransaction({ ...request, ...(await signer.prepareTransaction(source)) })
  ).rejects.toThrow(/account changed/)
  await expect(
    signer.confirmTransaction({ ...request, ...(await signer.prepareTransaction(source)) })
  ).rejects.toThrow(/Hardware signing account changed/)
  expect(requests).toBe(3)
})

test('minimum deposit display rounds up without changing the exact payment amount', () => {
  const raw = '8000000000000000001'
  expect(formatMinimumDepositPaymentAmount(raw, 18)).toBe('8.01')
  expect(formatDepositAmount(raw, 18)).toBe('8.000000000000000001')
  expect(formatMinimumDepositPaymentAmount('300001', 6)).toBe('0.301')
  expect(formatMinimumDepositPaymentAmount('300000', 6)).toBe('0.3')
  expect(formatMinimumDepositPaymentAmount('1', 18)).toBe('0.000000000000000001')
})

test('shield receive minimum copy stays at one dollar until the catalog value exceeds it', () => {
  const oneToken = { amountRaw: '1000000000000000000', sourceDecimals: 18 }
  expect(formatShieldReceiveMinimumDeposit(oneToken, '1', 'NEAR')).toBe('Minimum deposit $1')
  expect(formatShieldReceiveMinimumDeposit(oneToken, '0.5', 'NEAR')).toBe('Minimum deposit $1')
  expect(formatShieldReceiveMinimumDeposit(oneToken, '1.004', 'NEAR')).toBe(
    'Minimum deposit $1.01 (at least 1 NEAR on this network)'
  )
  expect(formatShieldReceiveMinimumDeposit(oneToken, '2', 'ETH')).toBe(
    'Minimum deposit $2.00 (at least 1 ETH on this network)'
  )
  expect(formatShieldReceiveMinimumDeposit(oneToken, undefined, 'NEAR')).toBe(
    'Minimum deposit $1 (at least 1 NEAR on this network)'
  )
  expect(formatShieldReceiveMinimumDeposit(oneToken, '0', 'NEAR')).toBe(
    'Minimum deposit $1 (at least 1 NEAR on this network)'
  )
  const quotedMinimum = {
    amountRaw: '2000000000000000000',
    minimumInputRaw: '1000000000000000000',
    sourceDecimals: 18
  }
  expect(formatShieldReceiveMinimumDeposit(quotedMinimum, '0.6', 'NEAR')).toBe('Minimum deposit $1')
  expect(formatShieldReceiveMinimumDeposit(quotedMinimum, '2', 'NEAR')).toBe(
    'Minimum deposit $2.00 (at least 1 NEAR on this network)'
  )
})

test('uses the selected EVM private refund address while Zcash retains a transparent refund', () => {
  const publicAddress = '0x1111111111111111111111111111111111111111'
  const privateAddress = '0x2222222222222222222222222222222222222222'
  const zcashAddress = 't1QexampleTransparentAddress'
  const nearAccount = 'ab'.repeat(32)
  const evm = { id: 'eip155:56', family: 'evm' }
  const zcash = { id: 'zcash:mainnet', family: 'zcash' }
  const near = { id: 'near:mainnet', family: 'near' }
  const networks = [
    {
      chain: evm,
      privateExecutionAddress: privateAddress,
      addresses: [{ value: publicAddress, privacy: 'transparent' }]
    },
    {
      chain: zcash,
      addresses: [{ value: zcashAddress, privacy: 'transparent' }]
    },
    {
      chain: near,
      addresses: [{ value: nearAccount, privacy: 'transparent', preferredForReceive: true }]
    }
  ]
  expect(defaultDepositRefundAddress(evm, networks)).toBe(privateAddress)
  expect(defaultDepositRefundAddress(zcash, networks)).toBe(zcashAddress)
  expect(defaultDepositRefundAddress(near, networks)).toBe(nearAccount)
  expect(defaultDepositRefundAddress(near, networks.slice(0, 2))).toBe('')
  expect(depositRefundAddressError(nearAccount, near)).toBeNull()
  expect(depositRefundAddressError(privateAddress, near)).toBe('Enter a NEAR account')
})

test('offers current BNB deposits without exposing the deprecated protocol token', () => {
  const bnb = { id: 'eip155:56', family: 'evm' }
  const current = {
    assetId: 'nep141:bnb.omdep.near',
    blockchain: 'bsc',
    symbol: 'BNB',
    decimals: 18
  }
  const deprecated = {
    ...current,
    assetId: 'nep245:v2_1.omni.hot.tg:56_11111111111111111111',
    symbol: 'BNB(DEPRECATED)'
  }
  expect(depositSourceAssetId(current, bnb)).toBe('eip155:56/slip44:714')
  expect(availableDepositTokens([deprecated, current], [bnb])).toEqual([current])
})

test('resolves the selected deposit token only on the explicitly selected network', () => {
  const ethereum = { id: 'eip155:1' }
  const base = { id: 'eip155:8453' }
  const tokens = [
    { assetId: 'nep141:eth-usdc', blockchain: 'eth', symbol: 'USDC' },
    { assetId: 'nep141:base-usdc', blockchain: 'base', symbol: 'USDC' }
  ]

  const choice = listDepositTokenChoices(tokens)[0]
  expect(choice.assetIds).toEqual(['nep141:eth-usdc', 'nep141:base-usdc'])
  expect(depositTokenForNetwork(tokens, choice.id, null)).toBeNull()
  expect(depositTokenForNetwork(tokens, choice.id, ethereum)?.assetId).toBe('nep141:eth-usdc')
  expect(depositTokenForNetwork(tokens, choice.id, base)?.assetId).toBe('nep141:base-usdc')

  const sameChainToken = { assetId: 'nep141:base-other-usdc', blockchain: 'base', symbol: 'USDC' }
  const collidingTokens = [...tokens, sameChainToken]
  const choices = listDepositTokenChoices(collidingTokens)
  expect(choices.map(item => item.assetIds)).toEqual([
    ['nep141:eth-usdc'],
    ['nep141:base-usdc'],
    ['nep141:base-other-usdc']
  ])
  expect(depositTokenForNetwork(collidingTokens, choices[2].id, base)?.assetId).toBe(
    sameChainToken.assetId
  )
  expect(depositTokenForNetwork(collidingTokens, choices[2].id, ethereum)).toBeNull()
  expect(depositTokenForNetwork(collidingTokens, 'symbol:usdc', base)).toBeNull()
})

test('Shield Receive groups wrapped NEAR with BNB NEAR and drops unsupported networks', t => {
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  t.after(() => {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  })
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near', 'chain.evm']
  const network = 'mainnet'
  const registry = createInitialProductChainRegistry(network)
  const refundAddress = '0x2222222222222222222222222222222222222222'
  const nearAccount = 'ab'.repeat(32)
  const account = {
    walletSource: { kind: 'software' },
    networks: ['eip155:56', 'near:mainnet'].map(chainId => ({
      chain: registry.get(chainId),
      privateExecutionAddress: chainId.startsWith('eip155:') ? refundAddress : undefined,
      addresses: [
        {
          value: chainId === 'near:mainnet' ? nearAccount : refundAddress,
          privacy: 'transparent',
          preferredForReceive: true
        }
      ]
    }))
  }
  const wrap = {
    assetId: 'nep141:wrap.near',
    blockchain: 'near',
    contractAddress: 'wrap.near',
    decimals: 24,
    symbol: 'wNEAR'
  }
  const bnbNear = {
    assetId: 'nep141:bnb-0x1fa4a73a3f0133f0025378af00236f3abdee5d63.omdep.near',
    blockchain: 'bsc',
    contractAddress: '0x1fa4a73a3f0133f0025378af00236f3abdee5d63',
    decimals: 18,
    symbol: 'NEAR'
  }
  const deprecated = {
    ...bnbNear,
    assetId: 'nep245:v2_1.omni.hot.tg:56_SZzgw3HSudhZcTwPWUTi2RJB19t',
    symbol: 'NEAR(DEPRECATED)'
  }
  const solNear = { ...wrap, assetId: 'nep141:sol-wnear', blockchain: 'sol', symbol: 'wNEAR' }
  const hyperNear = {
    ...wrap,
    assetId: 'nep141:hypercore-wnear',
    blockchain: 'hypercore',
    symbol: 'wNEAR'
  }
  const catalog = [wrap, bnbNear, deprecated, solNear, hyperNear]
  const tokens = listShieldReceiveTokens(network, account, catalog)
  const near = tokens.find(token => token.symbol === 'NEAR')
  expect(near.routes.map(route => route.chain.id).sort()).toEqual(['eip155:56', 'near:mainnet'])
  expect(
    near.routes.map(route => (route.provider === 'near-confidential' ? route.asset.token : null))
  ).toEqual([
    expect.objectContaining({ assetId: wrap.assetId, decimals: 24, symbol: 'wNEAR' }),
    expect.objectContaining({ assetId: bnbNear.assetId, decimals: 18, symbol: 'NEAR' })
  ])
  expect(near.routes.some(route => route.chain.id === 'solana:mainnet')).toBe(false)
  expect(depositTokenForNetwork(catalog, 'symbol:near', registry.get('near:mainnet'))).toBeNull()
  expect(
    depositTokenForNetwork(catalog, 'symbol:wnear', registry.get('near:mainnet'))?.assetId
  ).toBe(wrap.assetId)
  expect(depositTokenForNetwork(catalog, 'symbol:near', registry.get('eip155:56'))?.assetId).toBe(
    bnbNear.assetId
  )
})

test('Shield Receive defaults ZEC to Native, requires an explicit multichain choice and binds a holding to its route', t => {
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  t.after(() => {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  })
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.zcash', 'chain.evm']
  const network = 'mainnet'
  const registry = createInitialProductChainRegistry(network)
  const zcashChainId = getZcashChainId(network)
  const zcashAssetId = `${zcashChainId}/slip44:133`
  const shielded =
    'u1nvgt6yr35mhc9wdf4wckvl38476vqy96dx3cwkfdwy4jet9300l5v8l2yg27ql7w9qwm0lf8kncnj9nus4mgete06j3cu3mhrqvstg6swvdya6xgzwhh6a9xxdhxkavvvmztqeuaurjtqfk3dzetuzgnu0zjvmdpe8ehvj53sy6yhzxj'
  const transparent = 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F'
  const privateExecutionAddress = '0x2222222222222222222222222222222222222222'
  const account = {
    walletSource: { kind: 'software' },
    networks: [
      {
        chain: registry.get(zcashChainId),
        addresses: [
          { value: shielded, privacy: 'shielded', preferredForReceive: true },
          { value: transparent, privacy: 'transparent' }
        ]
      },
      ...['eip155:1', 'eip155:8453'].map(chainId => ({
        chain: registry.get(chainId),
        privateExecutionAddress,
        addresses: [{ value: privateExecutionAddress, preferredForReceive: true }]
      }))
    ]
  }
  const catalog = [
    { assetId: 'nep141:zec.omft.near', blockchain: 'zec', symbol: 'ZEC', decimals: 8 },
    { assetId: 'nep141:eth.omft.near', blockchain: 'eth', symbol: 'ETH', decimals: 18 },
    { assetId: 'nep141:base.omft.near', blockchain: 'base', symbol: 'ETH', decimals: 18 }
  ]
  const tokens = listShieldReceiveTokens(network, account, catalog)
  const generic = { assetId: null, provider: null }
  const zec = tokens.find(token => token.symbol === 'ZEC')
  const eth = tokens.find(token => token.symbol === 'ETH')
  expect(zec.routes.map(route => route.provider)).toEqual(['zcash-shield', 'near-confidential'])
  expect(
    resolveShieldReceiveSelection(tokens, { tokenId: zec.id, routeId: null }, generic, true).route
      ?.address
  ).toBe(shielded)
  expect(
    resolveShieldReceiveSelection(
      tokens,
      { tokenId: zec.id, routeId: zec.routes[1].id },
      generic,
      true
    ).route
  ).toBe(zec.routes[1])
  expect(
    resolveShieldReceiveSelection(
      tokens,
      null,
      { assetId: zcashAssetId, provider: 'zcash-shield' },
      true
    ).route?.address
  ).toBe(shielded)
  expect(
    resolveShieldReceiveSelection(
      tokens,
      null,
      { assetId: zcashAssetId, provider: 'near-confidential' },
      true
    ).route?.asset.token.assetId
  ).toBe(catalog[0].assetId)

  expect(eth.routes.map(route => route.chain.id)).toEqual(['eip155:1', 'eip155:8453'])
  expect(
    resolveShieldReceiveSelection(tokens, { tokenId: eth.id, routeId: null }, generic, true).route
  ).toBeNull()
  const base = eth.routes[1]
  expect(
    resolveShieldReceiveSelection(tokens, null, { ...generic, assetId: base.assetId }, true).route
  ).toBe(base)
  expect(
    resolveShieldReceiveSelection(tokens, { tokenId: zec.id, routeId: base.id }, generic, true)
      .route
  ).toBeNull()
  const nativeOnly = listShieldReceiveTokens(network, account, [])
  expect(resolveShieldReceiveSelection(nativeOnly, null, generic, false).route).toBeNull()
  expect(resolveShieldReceiveSelection(nativeOnly, null, generic, true)).toEqual({
    token: null,
    route: null
  })
  const oneNetwork = listShieldReceiveTokens(network, account, [catalog[1]])
  const singleEth = oneNetwork.find(token => token.symbol === 'ETH')
  expect(
    resolveShieldReceiveSelection(
      oneNetwork,
      { tokenId: singleEth.id, routeId: null },
      generic,
      true
    ).route
  ).toBe(singleEth.routes[0])
})

test('NEAR private-key Shield Receive lists catalog tokens without a local refund address', t => {
  const previousFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  t.after(() => {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previousFlags
  })
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near', 'chain.evm', 'chain.zcash']
  const network = 'mainnet'
  const registry = createInitialProductChainRegistry(network)
  const nearAccount = 'ab'.repeat(32)
  const account = {
    walletSource: { kind: 'private-key', chainFamily: 'near' },
    accountIndex: 0,
    networks: [
      {
        chain: registry.get('near:mainnet'),
        addresses: [{ value: nearAccount, privacy: 'transparent', preferredForReceive: true }]
      }
    ]
  }
  const catalog = [
    {
      assetId: 'nep141:wrap.near',
      blockchain: 'near',
      contractAddress: 'wrap.near',
      decimals: 24,
      symbol: 'wNEAR'
    },
    { assetId: 'nep141:zec.omft.near', blockchain: 'zec', symbol: 'ZEC', decimals: 8 },
    { assetId: 'nep141:eth.omft.near', blockchain: 'eth', symbol: 'ETH', decimals: 18 }
  ]
  const tokens = listShieldReceiveTokens(network, account, catalog)
  expect(tokens.map(token => token.symbol).sort()).toEqual(['ETH', 'NEAR', 'ZEC'])
  expect(tokens.find(token => token.symbol === 'ZEC').routes.map(route => route.provider)).toEqual([
    'near-confidential'
  ])
  expect(defaultDepositRefundAddress(registry.get('near:mainnet'), account.networks)).toBe(
    nearAccount
  )
  expect(defaultDepositRefundAddress(registry.get('eip155:1'), account.networks)).toBe('')
  expect(
    defaultDepositRefundAddress(registry.get(getZcashChainId(network)), account.networks)
  ).toBe('')
})

const quoteTokens = { send: 'send-jwt', swap: 'swap-jwt' }
const apiConfig = {
  oneClickApiUrl: 'https://example.test/1click',
  oneClickDirectApiUrl: 'https://direct.example.test/v0',
  rheaSwapApiUrl: 'https://example.test'
}

test.describe('confidential funding safety rules', () => {
  test('persisted catalog assets do not shadow verified receiving assets or bypass quarantine checks', t => {
    for (const key of ['__RHEA_SEND_ACCESS_TOKEN__', '__RHEA_SWAP_ACCESS_TOKEN__']) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, key)
      Object.defineProperty(globalThis, key, { value: '', configurable: true })
      t.after(() => {
        if (previous) Object.defineProperty(globalThis, key, previous)
        else delete globalThis[key]
      })
    }
    const network = getEvmNetworkConfigs('mainnet')
    for (const [chainId, blockchain, contractAddress, decimals, protocolAssetId] of [
      [
        'eip155:42161',
        'arb',
        '0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9',
        6,
        'nep141:arb-0xfd086bc7cd5c481dcc9c85ebe478a1c0b69fcbb9.omft.near'
      ],
      [
        'eip155:137',
        'pol',
        '0xc2132d05d31c914a87c6611c10748aeb04b58e8f',
        6,
        'nep141:polygon-0xc2132d05d31c914a87c6611c10748aeb04b58e8f.omft.near'
      ]
    ]) {
      const assetId = `${chainId}/erc20:${contractAddress}`
      const token = {
        assetId: protocolAssetId,
        blockchain,
        contractAddress,
        decimals,
        symbol: 'USDT'
      }
      const definition = userEvmAssetToDefinition({
        chainId,
        contractAddress,
        assetId,
        source: 'intents-catalog',
        addedAt: 1,
        metadata: { name: 'Tether USD', symbol: 'USDT', decimals }
      })
      const create = (entry, tokens = [token]) =>
        createBackgroundConfidentialFundingCoordinator(
          network,
          [],
          [entry],
          [],
          tokens,
          getActiveChainEndpointSettings(),
          async () => {}
        )
      const source = { chainId, assetId, protocolAssetId }
      expect(definition.verification).toBe('unverified')
      expect(create(definition).hasExternalDepositAsset(source)).toBe(true)
      expect(create(definition, []).hasExternalDepositAsset(source)).toBe(false)
      expect(
        create({ ...definition, verification: 'blocked' }).hasExternalDepositAsset(source)
      ).toBe(false)
      const conflicting = {
        ...definition,
        metadata: { ...definition.metadata, decimals: decimals + 1 }
      }
      expect(create(conflicting).hasExternalDepositAsset(source)).toBe(false)
      expect(
        create({
          ...conflicting,
          source: 'user-added',
          verification: 'user-approved'
        }).hasExternalDepositAsset(source)
      ).toBe(false)
    }
  })

  test('external ERC20 deposits bind the selected protocol representation to its chain, contract and decimals', () => {
    const contractAddress = '0x55d398326f99059ff775485246999027b3197955'
    const assetId = `eip155:56/erc20:${contractAddress}`
    const legacy = {
      assetId: 'nep245:v2_1.omni.hot.tg:56_2CMMyVTGZkeyNZTSvS5sarzfir6g',
      blockchain: 'bsc',
      symbol: 'USDT(DEPRECATED)',
      decimals: 18,
      contractAddress
    }
    const current = {
      ...legacy,
      assetId: `nep141:bnb-${contractAddress}.omdep.near`,
      symbol: 'USDT'
    }
    let catalog = [legacy, current]
    const coordinator = new ConfidentialFundingCoordinator({
      network: 'mainnet',
      evmNetworks: getEvmNetworkConfigs('mainnet'),
      assets: {
        get: id =>
          id === assetId ? { asset: { namespace: 'erc20' }, metadata: { decimals: 18 } } : undefined
      },
      assetMappings: [{ assetId, protocolAssetId: legacy.assetId }],
      getProtocolTokens: () => catalog
    })
    const source = { chainId: 'eip155:56', assetId, protocolAssetId: current.assetId }
    expect(coordinator.hasExternalDepositAsset(source)).toBe(true)
    for (const replacement of [
      { ...current, contractAddress: '0x1111111111111111111111111111111111111111' },
      { ...current, blockchain: 'base' },
      { ...current, decimals: 6 }
    ]) {
      catalog = [legacy, replacement]
      expect(coordinator.hasExternalDepositAsset(source)).toBe(false)
    }
    catalog = [legacy]
    expect(coordinator.hasExternalDepositAsset(source)).toBe(false)
  })

  test('NEAR Shield receive quotes a NEP-141 deposit and rejects bridged assets', async () => {
    const usdtProtocol = 'nep141:usdt.tether-token.near'
    const usdtAssetId = 'near:mainnet/nep141:usdt.tether-token.near'
    const nearAssetId = 'near:mainnet/slip44:397'
    const wrapProtocol = 'nep141:wrap.near'
    const signer = '0x1111111111111111111111111111111111111111'
    const refundAddress = 'ab'.repeat(32)
    const now = 1_000_000
    const records = new Map()
    const quotes = []
    const resolvedChains = []
    const signatures = []
    const usdtToken = {
      assetId: usdtProtocol,
      blockchain: 'near',
      contractAddress: 'usdt.tether-token.near',
      decimals: 6,
      symbol: 'USDT',
      price: 1
    }
    const wrapToken = {
      assetId: wrapProtocol,
      blockchain: 'near',
      contractAddress: 'wrap.near',
      decimals: 24,
      symbol: 'wNEAR',
      price: 1
    }
    let catalog = [usdtToken, wrapToken]
    const assets = {
      [usdtAssetId]: {
        asset: { namespace: 'nep141' },
        metadata: { symbol: 'USDT', decimals: 6 }
      },
      [nearAssetId]: {
        asset: { namespace: 'slip44' },
        metadata: { symbol: 'NEAR', decimals: 24 }
      }
    }
    const coordinator = new ConfidentialFundingCoordinator({
      network: 'mainnet',
      evmNetworks: getEvmNetworkConfigs('mainnet').filter(
        network => network.chainId === 'eip155:1'
      ),
      assets: { get: id => assets[id] },
      assetMappings: [{ assetId: nearAssetId, protocolAssetId: wrapProtocol }],
      getProtocolTokens: () => catalog,
      now: () => now,
      createId: () => `external-${records.size + 1}`,
      scheduleMonitoring: async () => {},
      api: {
        async quoteFlexibleDeposit(request) {
          quotes.push(request)
          const amount = '1000'
          return {
            correlationId: `quote-${quotes.length}`,
            quoteRequest: {
              dry: false,
              swapType: 'FLEX_INPUT',
              confidentiality: 'basic',
              originAsset: request.originAsset,
              destinationAsset: request.originAsset,
              amount,
              refundTo: request.refundTo,
              depositType: 'ORIGIN_CHAIN',
              refundType: 'ORIGIN_CHAIN',
              recipient: request.signerId,
              recipientType: 'CONFIDENTIAL_INTENTS',
              slippageTolerance: request.slippageBps
            },
            quote: {
              amountIn: amount,
              minAmountIn: '1',
              amountOut: amount,
              minAmountOut: amount,
              depositAddress:
                request.originAsset === usdtProtocol ? 'a'.repeat(64) : 'b'.repeat(64),
              deadline: new Date(now + 60_000).toISOString()
            }
          }
        }
      },
      store: {
        async getSession() {
          return { accessToken: 'synthetic', expiresAt: now + 1_000_000 }
        },
        async listExternalDeposits() {
          return [...records.values()]
        },
        async putExternalDeposit(record) {
          records.set(record.depositId, record)
        }
      },
      signer: {
        async nearShieldLoginKind() {
          return 'evm'
        },
        async resolveIdentity(chainId) {
          resolvedChains.push(chainId)
          if (chainId === 'near:mainnet') {
            throw new Error('NEAR confidential signature payload is not a NEP-413 signature')
          }
          if (chainId !== 'eip155:1') throw new Error(`Unexpected Shield chain ${chainId}`)
          return {
            kind: 'evm',
            address: signer,
            addressIndex: 0,
            context: {
              keyDomainSource: { kind: 'software' },
              chainAccount: {
                scope: {
                  keyDomainId: 'wallet:one',
                  accountId: 'account:one',
                  chainId: 'eip155:1'
                }
              }
            }
          }
        },
        async signMessage() {
          signatures.push('signed')
          throw new Error('Mnemonic Shield receive must not sign')
        }
      }
    })
    const usdtSource = {
      chainId: 'near:mainnet',
      chainName: 'NEAR',
      assetId: usdtAssetId,
      protocolAssetId: usdtProtocol
    }
    expect(coordinator.hasExternalDepositAsset(usdtSource)).toBe(true)
    catalog = [{ ...usdtToken, decimals: 18 }, wrapToken]
    expect(coordinator.hasExternalDepositAsset(usdtSource)).toBe(false)
    catalog = [{ ...usdtToken, symbol: 'USDT (DEPRECATED)' }, wrapToken]
    expect(coordinator.hasExternalDepositAsset(usdtSource)).toBe(false)
    catalog = [{ ...usdtToken, blockchain: 'eth' }, wrapToken]
    expect(coordinator.hasExternalDepositAsset(usdtSource)).toBe(false)
    catalog = [usdtToken, wrapToken]
    expect(
      coordinator.hasExternalDepositAsset({
        chainId: 'near:mainnet',
        assetId: nearAssetId,
        protocolAssetId: wrapProtocol
      })
    ).toBe(true)

    await expect(
      coordinator.createExternalDeposit({
        network: 'mainnet',
        keyDomainId: 'wallet:one',
        accountId: 'account:one',
        refundAddress,
        requestId: 'omft',
        source: {
          chainId: 'near:mainnet',
          chainName: 'NEAR',
          assetId: 'near:mainnet/nep141:eth-0xdac17f958d2ee523a2206206994597c13d831ec7.omft.near',
          protocolAssetId: 'nep141:eth-0xdac17f958d2ee523a2206206994597c13d831ec7.omft.near'
        }
      })
    ).rejects.toThrow('External Shield deposit request is invalid')
    await expect(
      coordinator.createExternalDeposit({
        network: 'mainnet',
        keyDomainId: 'wallet:one',
        accountId: 'account:one',
        refundAddress: signer,
        requestId: 'evm-refund',
        source: usdtSource
      })
    ).rejects.toThrow('refund address is invalid')
    expect(quotes).toEqual([])

    const created = await coordinator.createExternalDeposit({
      network: 'mainnet',
      keyDomainId: 'wallet:one',
      accountId: 'account:one',
      refundAddress,
      requestId: 'usdt',
      source: usdtSource
    })
    expect(quotes[0]).toMatchObject({
      originAsset: usdtProtocol,
      signerId: signer,
      refundTo: refundAddress,
      viewer: { chainFamily: 'evm', walletAddress: signer, signingMode: 'public' }
    })
    expect(created).toMatchObject({
      source: { protocolAssetId: usdtProtocol, assetId: usdtAssetId },
      signerId: signer,
      depositAddress: 'a'.repeat(64),
      sourceSymbol: 'USDT'
    })
    expect(created.depositMemo).toBeUndefined()
    expect(resolvedChains.every(chainId => chainId === 'eip155:1')).toBe(true)
    expect(signatures).toEqual([])

    const wrapped = await coordinator.createExternalDeposit({
      network: 'mainnet',
      keyDomainId: 'wallet:one',
      accountId: 'account:one',
      refundAddress,
      requestId: 'wnear',
      source: {
        chainId: 'near:mainnet',
        chainName: 'NEAR',
        assetId: nearAssetId,
        protocolAssetId: wrapProtocol
      }
    })
    expect(quotes[1]).toMatchObject({
      originAsset: wrapProtocol,
      signerId: signer,
      refundTo: refundAddress,
      viewer: { chainFamily: 'evm', walletAddress: signer, signingMode: 'public' }
    })
    expect(wrapped.source.assetId).toBe(nearAssetId)
    expect(wrapped.signerId).toBe(signer)
    expect(wrapped.depositAddress).toBe('b'.repeat(64))
    expect(signatures).toEqual([])
  })

  test('NEAR Shield login receive keeps the NEAR account as signer and viewer', async () => {
    const nearAccount = `${'ab'.repeat(32)}`
    const refundAddress = nearAccount
    const now = 1_000_000
    const quotes = []
    const resolvedChains = []
    const signatures = []
    const coordinator = new ConfidentialFundingCoordinator({
      network: 'mainnet',
      evmNetworks: getEvmNetworkConfigs('mainnet').filter(
        network => network.chainId === 'eip155:1'
      ),
      assets: {
        get: id =>
          id === 'near:mainnet/slip44:397'
            ? { asset: { namespace: 'slip44' }, metadata: { symbol: 'NEAR', decimals: 24 } }
            : undefined
      },
      assetMappings: [{ assetId: 'near:mainnet/slip44:397', protocolAssetId: 'nep141:wrap.near' }],
      getProtocolTokens: () => [
        {
          assetId: 'nep141:wrap.near',
          blockchain: 'near',
          contractAddress: 'wrap.near',
          decimals: 24,
          symbol: 'wNEAR',
          price: 1
        }
      ],
      now: () => now,
      createId: () => 'external-near-login',
      scheduleMonitoring: async () => {},
      api: {
        async quoteFlexibleDeposit(request) {
          quotes.push(request)
          return {
            correlationId: 'quote-near-login',
            quoteRequest: {
              dry: false,
              swapType: 'FLEX_INPUT',
              confidentiality: 'basic',
              originAsset: request.originAsset,
              destinationAsset: request.originAsset,
              amount: '1000',
              refundTo: request.refundTo,
              depositType: 'ORIGIN_CHAIN',
              refundType: 'ORIGIN_CHAIN',
              recipient: request.signerId,
              recipientType: 'CONFIDENTIAL_INTENTS',
              slippageTolerance: request.slippageBps
            },
            quote: {
              amountIn: '1000',
              minAmountIn: '1',
              amountOut: '1000',
              minAmountOut: '1000',
              depositAddress: 'c'.repeat(64),
              deadline: new Date(now + 60_000).toISOString()
            }
          }
        }
      },
      store: {
        async getSession() {
          return { accessToken: 'synthetic', expiresAt: now + 1_000_000 }
        },
        async listExternalDeposits() {
          return []
        },
        async putExternalDeposit(record) {
          return record
        }
      },
      signer: {
        async assertNamedAccountSigningKey() {},
        async nearShieldLoginKind() {
          return 'near'
        },
        async resolveIdentity(chainId) {
          resolvedChains.push(chainId)
          if (chainId !== 'near:mainnet') {
            throw new Error(`NEAR Shield login must not resolve ${chainId}`)
          }
          return {
            kind: 'near',
            address: nearAccount,
            addressIndex: 0,
            context: {
              keyDomainSource: { kind: 'private-key', chainFamily: 'near' },
              chainAccount: {
                scope: {
                  keyDomainId: 'wallet:one',
                  accountId: 'account:one',
                  chainId: 'near:mainnet'
                }
              }
            }
          }
        },
        async signMessage() {
          signatures.push('signed')
          throw new Error('An open Shield session must not sign again')
        }
      }
    })

    await expect(
      coordinator.createExternalDeposit({
        network: 'mainnet',
        keyDomainId: 'wallet:one',
        accountId: 'account:one',
        refundAddress: '0x2222222222222222222222222222222222222222',
        requestId: 'near-login-evm-refund',
        source: {
          chainId: 'near:mainnet',
          chainName: 'NEAR',
          assetId: 'near:mainnet/slip44:397',
          protocolAssetId: 'nep141:wrap.near'
        }
      })
    ).rejects.toThrow('refund address is invalid')
    expect(quotes).toEqual([])

    const created = await coordinator.createExternalDeposit({
      network: 'mainnet',
      keyDomainId: 'wallet:one',
      accountId: 'account:one',
      refundAddress,
      requestId: 'near-login',
      source: {
        chainId: 'near:mainnet',
        chainName: 'NEAR',
        assetId: 'near:mainnet/slip44:397',
        protocolAssetId: 'nep141:wrap.near'
      }
    })

    expect(quotes[0]).toMatchObject({
      signerId: nearAccount,
      refundTo: refundAddress,
      viewer: { chainFamily: 'near', walletAddress: nearAccount }
    })
    expect(created.signerId).toBe(nearAccount)
    expect(created.depositAddress).toBe('c'.repeat(64))
    expect(resolvedChains.every(chainId => chainId === 'near:mainnet')).toBe(true)
    expect(signatures).toEqual([])
  })

  test('NEAR Shield receive keeps owned refunds and accepts a typed refund only off the account chains', async () => {
    const signer = '0x1111111111111111111111111111111111111111'
    const nearAccount = 'ab'.repeat(32)
    const typedNear = 'cd'.repeat(32)
    const zcashRefund = 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F'
    const strangerZcash = 't1Hxw6JqWMnhDK5jRCieg5bFHM2qt7UtQvu'
    const evmRefund = '0x2222222222222222222222222222222222222222'
    const zcashChainId = getZcashChainId('mainnet')
    const now = 1_000_000
    const quotes = []
    const records = new Map()
    const wrapToken = {
      assetId: 'nep141:wrap.near',
      blockchain: 'near',
      contractAddress: 'wrap.near',
      decimals: 24,
      symbol: 'wNEAR',
      price: 1
    }
    const zecToken = {
      assetId: 'nep141:zec.omft.near',
      blockchain: 'zec',
      symbol: 'ZEC',
      decimals: 8,
      price: 1
    }
    const ethToken = {
      assetId: 'nep141:eth.omft.near',
      blockchain: 'eth',
      symbol: 'ETH',
      decimals: 18,
      price: 1
    }
    const assets = {
      'near:mainnet/slip44:397': {
        asset: { namespace: 'slip44' },
        metadata: { symbol: 'NEAR', decimals: 24 }
      },
      [`${zcashChainId}/slip44:133`]: {
        asset: { namespace: 'slip44' },
        metadata: { symbol: 'ZEC', decimals: 8 }
      },
      'eip155:1/slip44:60': {
        asset: { namespace: 'slip44' },
        metadata: { symbol: 'ETH', decimals: 18 }
      }
    }
    const quoteFlexibleDeposit = async request => {
      quotes.push(request)
      const zcash = request.originAsset === zecToken.assetId
      return {
        correlationId: `quote-${quotes.length}`,
        quoteRequest: {
          dry: false,
          swapType: 'FLEX_INPUT',
          confidentiality: 'basic',
          originAsset: request.originAsset,
          destinationAsset: request.originAsset,
          amount: '1000',
          refundTo: request.refundTo,
          depositType: 'ORIGIN_CHAIN',
          refundType: 'ORIGIN_CHAIN',
          recipient: request.signerId,
          recipientType: 'CONFIDENTIAL_INTENTS',
          slippageTolerance: request.slippageBps
        },
        quote: {
          amountIn: '1000',
          minAmountIn: '1',
          amountOut: '1000',
          minAmountOut: '1000',
          depositAddress: zcash
            ? zcashRefund
            : request.originAsset === wrapToken.assetId
              ? 'd'.repeat(64)
              : '0x3333333333333333333333333333333333333333',
          deadline: new Date(now + 60_000).toISOString()
        }
      }
    }
    const store = {
      async getSession() {
        return { accessToken: 'synthetic', expiresAt: now + 1_000_000 }
      },
      async listExternalDeposits() {
        return [...records.values()]
      },
      async putExternalDeposit(record) {
        records.set(record.depositId, record)
        return record
      }
    }
    const mappings = [
      { assetId: 'near:mainnet/slip44:397', protocolAssetId: wrapToken.assetId },
      { assetId: `${zcashChainId}/slip44:133`, protocolAssetId: zecToken.assetId },
      { assetId: 'eip155:1/slip44:60', protocolAssetId: ethToken.assetId }
    ]
    const ownedNear = new ConfidentialFundingCoordinator({
      network: 'mainnet',
      evmNetworks: getEvmNetworkConfigs('mainnet').filter(
        network => network.chainId === 'eip155:1'
      ),
      assets: { get: id => assets[id] },
      assetMappings: mappings,
      getProtocolTokens: () => [wrapToken, zecToken, ethToken],
      now: () => now,
      createId: () => `owned-near-${records.size + 1}`,
      scheduleMonitoring: async () => {},
      api: { quoteFlexibleDeposit },
      store,
      nearDeposit: {
        async resolveAccount() {
          return {
            accountIndex: 0,
            mainAccountId: nearAccount,
            publicKey: 'ed25519:11111111111111111111111111111111',
            peaAccountId: null,
            walletSource: { kind: 'software' }
          }
        }
      },
      signer: {
        async nearShieldLoginKind() {
          return 'evm'
        },
        async resolveIdentity(chainId) {
          if (chainId === 'near:mainnet') {
            throw new Error('NEAR confidential signature payload is not a NEP-413 signature')
          }
          return {
            kind: 'evm',
            address: signer,
            addressIndex: 0,
            context: {
              keyDomainSource: { kind: 'software' },
              chainAccount: {
                scope: {
                  keyDomainId: 'wallet:one',
                  accountId: 'account:one',
                  chainId: 'eip155:1'
                }
              }
            }
          }
        },
        async signMessage() {
          throw new Error('unused')
        }
      }
    })
    await expect(
      ownedNear.createExternalDeposit({
        network: 'mainnet',
        keyDomainId: 'wallet:one',
        accountId: 'account:one',
        refundAddress: typedNear,
        requestId: 'owned-near-stranger',
        source: {
          chainId: 'near:mainnet',
          chainName: 'NEAR',
          assetId: 'near:mainnet/slip44:397',
          protocolAssetId: wrapToken.assetId
        }
      })
    ).rejects.toThrow('refund address is invalid')
    const ownedNearDeposit = await ownedNear.createExternalDeposit({
      network: 'mainnet',
      keyDomainId: 'wallet:one',
      accountId: 'account:one',
      refundAddress: nearAccount,
      requestId: 'owned-near',
      source: {
        chainId: 'near:mainnet',
        chainName: 'NEAR',
        assetId: 'near:mainnet/slip44:397',
        protocolAssetId: wrapToken.assetId
      }
    })
    expect(ownedNearDeposit.refundAddress).toBe(nearAccount)
    expect(quotes.at(-1)).toMatchObject({
      refundTo: nearAccount,
      signerId: signer,
      viewer: { chainFamily: 'evm', walletAddress: signer, signingMode: 'public' }
    })

    const nearLogin = kind =>
      new ConfidentialFundingCoordinator({
        network: 'mainnet',
        evmNetworks: getEvmNetworkConfigs('mainnet').filter(
          network => network.chainId === 'eip155:1'
        ),
        assets: { get: id => assets[id] },
        assetMappings: mappings,
        getProtocolTokens: () => [wrapToken, zecToken, ethToken],
        now: () => now,
        createId: () => `near-login-${kind}-${records.size + 1}`,
        scheduleMonitoring: async () => {},
        api: { quoteFlexibleDeposit },
        store,
        getNativeZecActiveAccount: () => ({
          network: 'mainnet',
          walletId: 'wallet:one',
          accountId: 'account:one',
          refundAddresses: kind === 'owned-zcash' ? [zcashRefund] : []
        }),
        signer: {
          async assertNamedAccountSigningKey() {},
          async nearShieldLoginKind() {
            return 'near'
          },
          async resolveIdentity(chainId) {
            if (chainId !== 'near:mainnet') {
              throw new Error('Confidential funding requires a supported active EVM Account')
            }
            return {
              kind: 'near',
              address: nearAccount,
              addressIndex: 0,
              context: {
                keyDomainSource: { kind: 'private-key', chainFamily: 'near' },
                chainAccount: {
                  scope: {
                    keyDomainId: 'wallet:one',
                    accountId: 'account:one',
                    chainId: 'near:mainnet'
                  }
                }
              }
            }
          },
          async signMessage() {
            throw new Error('unused')
          }
        }
      })

    const typedZcash = await nearLogin('manual').createExternalDeposit({
      network: 'mainnet',
      keyDomainId: 'wallet:one',
      accountId: 'account:one',
      refundAddress: strangerZcash,
      requestId: 'typed-zcash',
      source: {
        chainId: zcashChainId,
        chainName: 'Zcash',
        assetId: `${zcashChainId}/slip44:133`,
        protocolAssetId: zecToken.assetId
      }
    })
    expect(typedZcash.refundAddress).toBe(strangerZcash)
    expect(quotes.at(-1)).toMatchObject({
      refundTo: strangerZcash,
      signerId: nearAccount,
      viewer: { chainFamily: 'near', walletAddress: nearAccount }
    })

    await expect(
      nearLogin('owned-zcash').createExternalDeposit({
        network: 'mainnet',
        keyDomainId: 'wallet:one',
        accountId: 'account:one',
        refundAddress: strangerZcash,
        requestId: 'owned-zcash-stranger',
        source: {
          chainId: zcashChainId,
          chainName: 'Zcash',
          assetId: `${zcashChainId}/slip44:133`,
          protocolAssetId: zecToken.assetId
        }
      })
    ).rejects.toThrow('transparent Zcash refund address')

    const typedEvm = await nearLogin('manual').createExternalDeposit({
      network: 'mainnet',
      keyDomainId: 'wallet:one',
      accountId: 'account:one',
      refundAddress: evmRefund,
      requestId: 'typed-evm',
      source: {
        chainId: 'eip155:1',
        chainName: 'Ethereum',
        assetId: 'eip155:1/slip44:60',
        protocolAssetId: ethToken.assetId
      }
    })
    expect(typedEvm.refundAddress).toBe(evmRefund)
    expect(quotes.at(-1)).toMatchObject({
      refundTo: evmRefund,
      signerId: nearAccount,
      viewer: { chainFamily: 'near', walletAddress: nearAccount }
    })
  })

  test('empty wallet-store pointers resolve the native catalog account for Shield receive', async () => {
    const zcashRefund = 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F'
    const zcashChainId = getZcashChainId('mainnet')
    const emptyWallet = {
      currentWalletId: null,
      currentAccountId: null,
      currentNetwork: 'mainnet',
      getAccount: () => undefined,
      getWallet: () => undefined
    }
    const nativeSnapshot = await readNativeZecActiveAccountSnapshot({
      rehydrate: async () => {},
      readWallet: () => emptyWallet,
      readActiveAccount: async () => ({
        reference: { walletId: 'wallet:one', accountId: 'account:one' },
        chainIds: ['near:mainnet']
      }),
      readCatalog: async () => ({
        generationId: 'generation:one',
        mainKeyDomainId: null,
        accounts: [
          {
            walletId: 'wallet:one',
            walletDisplayName: 'NEAR',
            walletCreatedAt: 1,
            walletSource: { kind: 'private-key', chainFamily: 'near' },
            accountId: 'account:one',
            accountDisplayName: 'Account 1',
            accountIndex: 0,
            active: true,
            networks: [
              {
                chainId: 'near:mainnet',
                addresses: [
                  {
                    value: 'ab'.repeat(32),
                    scheme: 'near-implicit',
                    privacy: 'transparent',
                    preferredForReceive: true
                  }
                ]
              }
            ]
          }
        ]
      }),
      zcashReceivers: { ownsBonsaiReceiver: () => false }
    })
    expect(nativeSnapshot.walletId).toBe('wallet:one')
    expect(nativeSnapshot.accountId).toBe('account:one')
    expect(nativeSnapshot.refundAddresses).toEqual([])

    const catalogZcashSnapshot = await readNativeZecActiveAccountSnapshot({
      rehydrate: async () => {},
      readWallet: () => emptyWallet,
      readActiveAccount: async () => ({
        reference: { walletId: 'wallet:zcash', accountId: 'account:zcash' },
        chainIds: [zcashChainId]
      }),
      readCatalog: async () => ({
        generationId: 'generation:zcash',
        mainKeyDomainId: null,
        accounts: [
          {
            walletId: 'wallet:zcash',
            walletDisplayName: 'Zcash',
            walletCreatedAt: 1,
            walletSource: { kind: 'software' },
            accountId: 'account:zcash',
            accountDisplayName: 'Account 1',
            accountIndex: 0,
            active: true,
            networks: [
              {
                chainId: zcashChainId,
                addresses: [
                  {
                    value: zcashRefund,
                    scheme: 'zcash-transparent-p2pkh',
                    privacy: 'transparent',
                    preferredForReceive: true
                  }
                ]
              }
            ]
          }
        ]
      }),
      zcashReceivers: { ownsBonsaiReceiver: () => false }
    })
    expect(catalogZcashSnapshot.walletId).toBe('wallet:zcash')
    expect(catalogZcashSnapshot.refundAddresses).toEqual([zcashRefund])

    const retainedSnapshot = await readNativeZecActiveAccountSnapshot({
      rehydrate: async () => {},
      readWallet: () => ({
        currentWalletId: 'wallet:retained',
        currentAccountId: 'account:retained',
        currentNetwork: 'mainnet',
        getAccount: () => ({
          id: 'account:retained',
          name: 'Account 1',
          addresses: {
            transparent: zcashRefund,
            shielded: `u1${'q'.repeat(55)}`
          },
          derivationIndex: 0,
          birthdayHeight: 1,
          isPinned: false,
          isHidden: false
        }),
        getWallet: () => undefined
      }),
      readActiveAccount: async () => ({
        reference: { walletId: 'wallet:native', accountId: 'account:native' },
        chainIds: ['near:mainnet']
      }),
      readCatalog: async () => null,
      zcashReceivers: { ownsBonsaiReceiver: () => false }
    })
    expect(retainedSnapshot.walletId).toBe('wallet:retained')
    expect(retainedSnapshot.accountId).toBe('account:retained')
    expect(retainedSnapshot.refundAddresses).toContain(zcashRefund)
  })

  test('NEAR Shield receive rejects a missing named refund account before quoting', async () => {
    const signer = '0x1111111111111111111111111111111111111111'
    const implicitRefund = 'ab'.repeat(32)
    const existingNamed = 'jimmygu.near'
    const missingNamed = 'jimmygu'
    const wrapProtocol = 'nep141:wrap.near'
    const nearAssetId = 'near:mainnet/slip44:397'
    const now = 1_000_000
    const records = new Map()
    const quotes = []
    const existenceChecks = []
    const wrapToken = {
      assetId: wrapProtocol,
      blockchain: 'near',
      contractAddress: 'wrap.near',
      decimals: 24,
      symbol: 'wNEAR',
      price: 1
    }
    const coordinator = new ConfidentialFundingCoordinator({
      network: 'mainnet',
      evmNetworks: getEvmNetworkConfigs('mainnet').filter(
        network => network.chainId === 'eip155:1'
      ),
      assets: {
        get: id =>
          id === nearAssetId
            ? { asset: { namespace: 'slip44' }, metadata: { symbol: 'NEAR', decimals: 24 } }
            : undefined
      },
      assetMappings: [{ assetId: nearAssetId, protocolAssetId: wrapProtocol }],
      getProtocolTokens: () => [wrapToken],
      now: () => now,
      createId: () => `named-refund-${records.size + 1}`,
      scheduleMonitoring: async () => {},
      nearAccountExists: async accountId => {
        existenceChecks.push(accountId)
        return accountId === existingNamed
      },
      api: {
        async quoteFlexibleDeposit(request) {
          quotes.push(request)
          return {
            correlationId: `quote-${quotes.length}`,
            quoteRequest: {
              dry: false,
              swapType: 'FLEX_INPUT',
              confidentiality: 'basic',
              originAsset: request.originAsset,
              destinationAsset: request.originAsset,
              amount: '1000',
              refundTo: request.refundTo,
              depositType: 'ORIGIN_CHAIN',
              refundType: 'ORIGIN_CHAIN',
              recipient: request.signerId,
              recipientType: 'CONFIDENTIAL_INTENTS',
              slippageTolerance: request.slippageBps
            },
            quote: {
              amountIn: '1000',
              minAmountIn: '1',
              amountOut: '1000',
              minAmountOut: '1000',
              depositAddress: `${quotes.length}`.padStart(64, 'd'),
              deadline: new Date(now + 60_000).toISOString()
            }
          }
        }
      },
      store: {
        async getSession() {
          return { accessToken: 'synthetic', expiresAt: now + 1_000_000 }
        },
        async listExternalDeposits() {
          return [...records.values()]
        },
        async putExternalDeposit(record) {
          records.set(record.depositId, record)
        }
      },
      signer: {
        async nearShieldLoginKind() {
          return 'evm'
        },
        async resolveIdentity(chainId) {
          if (chainId === 'near:mainnet') {
            throw new Error('NEAR confidential signature payload is not a NEP-413 signature')
          }
          return {
            kind: 'evm',
            address: signer,
            addressIndex: 0,
            context: {
              keyDomainSource: { kind: 'private-key', chainFamily: 'eip155' },
              chainAccount: {
                scope: {
                  keyDomainId: 'wallet:one',
                  accountId: 'account:one',
                  chainId: 'eip155:1'
                }
              }
            }
          }
        },
        async signMessage() {
          throw new Error('unused')
        }
      }
    })
    const source = {
      chainId: 'near:mainnet',
      chainName: 'NEAR',
      assetId: nearAssetId,
      protocolAssetId: wrapProtocol
    }
    await expect(
      coordinator.createExternalDeposit({
        network: 'mainnet',
        keyDomainId: 'wallet:one',
        accountId: 'account:one',
        refundAddress: missingNamed,
        requestId: 'missing-named',
        source
      })
    ).rejects.toThrow('NEAR refund account was not found')
    expect(quotes).toEqual([])
    expect(existenceChecks).toEqual([missingNamed])

    const named = await coordinator.createExternalDeposit({
      network: 'mainnet',
      keyDomainId: 'wallet:one',
      accountId: 'account:one',
      refundAddress: existingNamed,
      requestId: 'existing-named',
      source
    })
    expect(named.refundAddress).toBe(existingNamed)
    expect(quotes).toHaveLength(1)
    expect(quotes[0]).toMatchObject({ refundTo: existingNamed, signerId: signer })

    const implicit = await coordinator.createExternalDeposit({
      network: 'mainnet',
      keyDomainId: 'wallet:one',
      accountId: 'account:one',
      refundAddress: implicitRefund,
      requestId: 'implicit-refund',
      source
    })
    expect(implicit.refundAddress).toBe(implicitRefund)
    expect(quotes).toHaveLength(2)
    expect(existenceChecks).toEqual([missingNamed, existingNamed])
  })

  test('external Shield deposit is account-bound, idempotent and recovers from status without local signing', async () => {
    const address = '0x1111111111111111111111111111111111111111'
    const refundAddress = '0x2222222222222222222222222222222222222222'
    const source = {
      chainId: 'eip155:8453',
      chainName: 'Base',
      assetId: 'eip155:8453/slip44:60',
      protocolAssetId: 'nep141:base.omft.near',
      amountRaw: '1000'
    }
    const records = new Map()
    let metadataLockHeld = false
    let metadataLockTail = Promise.resolve()
    let verifyNotificationLockBoundary = false
    let accountDeleted = false
    let deleteAfterPrecheck = false
    const repository = new (class extends InMemoryTransactionRepository {
      // The wallet's IndexedDB store saves only graphs that pass this rule.
      async create(graph) {
        assertPersistableTransactionGraph(graph)
        return super.create(graph)
      }

      async applySegmentEvent(input) {
        const result = await super.applySegmentEvent(input)
        if (result.status === 'applied' && verifyNotificationLockBoundary && metadataLockHeld) {
          throw new Error('Portfolio invalidation reentered the metadata lock')
        }
        return result
      }
    })()
    let quoteCalls = 0
    let quotedDepositAddress = '0x3333333333333333333333333333333333333333'
    let quotedDepositMemo = 'memo-1'
    let catalogBlockchain = 'base'
    let balanceReads = 0
    let simulateConcurrentBalanceReads = false
    let concurrentBalanceRead = 0
    let cachedBalance
    let signingCalls = 0
    let serviceStatus = 'PENDING_DEPOSIT'
    const refundTransactionHash = `0x${'a'.repeat(64)}`
    let settledAmountOutRaw = '987'
    let serviceErrorStatus
    let depositedAmountRaw
    let now = 1_000
    let statusCalls = 0
    let monitoringCalls = 0
    const coordinatorOptions = {
      network: 'mainnet',
      async queryOneClickOrderStatus({ network, walletId, accountId, order }) {
        statusCalls += 1
        expect({ network, walletId, accountId }).toEqual({
          network: 'mainnet',
          walletId: 'wallet:one',
          accountId: 'account:one'
        })
        expect(order.depositMemo).toBe('memo-1')
        expect(order.viewer).toEqual({
          chainFamily: 'evm',
          walletAddress: address,
          signingMode: 'public'
        })
        return {
          status: serviceStatus,
          ...(serviceStatus === 'REFUNDED' ? { toHash: refundTransactionHash } : {}),
          swapDetails: {
            depositedAmount: depositedAmountRaw,
            amountOut: serviceStatus === 'SUCCESS' ? settledAmountOutRaw : undefined,
            refundReason: serviceErrorStatus
          }
        }
      },
      api: {
        async quote(request) {
          quoteCalls += 1
          return {
            correlationId: 'external-quote',
            oneClickOrder: {
              depositAddress: quotedDepositAddress,
              depositMemo: quotedDepositMemo,
              viewer: request.viewer
            },
            quoteRequest: {
              swapType: 'EXACT_INPUT',
              confidentiality: 'basic',
              originAsset: request.originAsset,
              destinationAsset: request.destinationAsset,
              amount: request.amountRaw,
              refundTo: request.refundTo,
              depositType: request.depositType,
              refundType: request.refundType,
              recipient: request.recipient,
              recipientType: request.recipientType,
              slippageTolerance: request.slippageBps
            },
            quote: {
              amountIn: '1000',
              amountOut: '990',
              minAmountOut: '980',
              depositAddress: quotedDepositAddress,
              depositMemo: quotedDepositMemo,
              deadline: new Date(60_000).toISOString()
            }
          }
        },
        async quoteFlexibleDeposit(request) {
          const amountRaw = '38500000000002'
          return {
            correlationId: 'flexible-external-quote',
            quoteRequest: {
              dry: false,
              swapType: 'FLEX_INPUT',
              confidentiality: 'basic',
              originAsset: request.originAsset,
              destinationAsset: request.originAsset,
              amount: amountRaw,
              refundTo: request.refundTo,
              depositType: 'ORIGIN_CHAIN',
              refundType: 'ORIGIN_CHAIN',
              recipient: request.signerId,
              recipientType: 'CONFIDENTIAL_INTENTS',
              slippageTolerance: request.slippageBps
            },
            quote: {
              amountIn: amountRaw,
              minAmountIn: '35000000000001',
              amountOut: amountRaw,
              minAmountOut: amountRaw,
              depositAddress: '0x4444444444444444444444444444444444444444',
              deadline: new Date(now + 60_000).toISOString()
            }
          }
        },
        async getOneClickStatus(_address, memo) {
          statusCalls += 1
          expect(memo).toBe('memo-1')
          return {
            status: serviceStatus,
            ...(depositedAmountRaw !== undefined ? { depositedAmountRaw } : {}),
            ...(serviceStatus === 'SUCCESS' && settledAmountOutRaw !== undefined
              ? { settledAmountOutRaw }
              : {}),
            ...(serviceStatus === 'REFUNDED' ? { transactionHash: refundTransactionHash } : {}),
            ...(serviceErrorStatus !== undefined ? { errorStatus: serviceErrorStatus } : {})
          }
        },
        async getBalances() {
          balanceReads += 1
          if (simulateConcurrentBalanceReads) {
            const read = ++concurrentBalanceRead
            await new Promise(resolve => setTimeout(resolve, read === 1 ? 15 : 0))
            return [{ tokenId: source.protocolAssetId, available: String(read), source: 'intents' }]
          }
          return []
        }
      },
      store: {
        async getExternalDeposit(id) {
          return records.get(id) ?? null
        },
        async listExternalDeposits() {
          return [...records.values()]
        },
        async listPlans() {
          return []
        },
        async putExternalDeposit(record) {
          records.set(record.depositId, structuredClone(record))
        },
        async withExternalDepositScope(_scope, operation) {
          const previous = metadataLockTail
          let release
          metadataLockTail = new Promise(resolve => {
            release = resolve
          })
          await previous
          metadataLockHeld = true
          let result
          try {
            if (accountDeleted) throw new Error('Wallet Account metadata is unavailable')
            result = await operation()
          } finally {
            metadataLockHeld = false
            release()
          }
          if (deleteAfterPrecheck) {
            deleteAfterPrecheck = false
            accountDeleted = true
            await repository.deleteByAccountScope({
              keyDomainId: 'wallet:one',
              accountId: 'account:one'
            })
          }
          return result
        },
        async getSession() {
          return { accessToken: 'synthetic', expiresAt: now + 1_000_000 }
        },
        async putBalances(_network, _domain, _account, balances) {
          cachedBalance = balances
        }
      },
      signer: {
        async nearShieldLoginKind() {
          return 'evm'
        },
        async resolveIdentity() {
          return {
            address,
            addressIndex: 0,
            peaAddress: refundAddress,
            context: {
              keyDomainSource: { kind: 'software' },
              chainAccount: {
                scope: {
                  keyDomainId: 'wallet:one',
                  accountId: 'account:one',
                  chainId: 'eip155:8453'
                }
              }
            }
          }
        },
        async signMessage() {
          signingCalls += 1
          throw new Error('Unexpected signing')
        },
        async prepareTransaction() {
          signingCalls += 1
          throw new Error('Unexpected signing')
        }
      },
      repository,
      assets: { get: () => ({ asset: {}, metadata: { symbol: 'ETH', decimals: 18 } }) },
      protocolTokens: [{ assetId: source.protocolAssetId, blockchain: 'base', decimals: 18 }],
      getProtocolTokens: () => [
        {
          assetId: source.protocolAssetId,
          blockchain: catalogBlockchain,
          decimals: 18,
          price: 2500
        }
      ],
      evmNetworks: getEvmNetworkConfigs('mainnet').filter(
        network => network.chainId === source.chainId
      ),
      assetMappings: [{ assetId: source.assetId, protocolAssetId: source.protocolAssetId }],
      now: () => now,
      createId: () => (records.has('external-one') ? 'external-two' : 'external-one'),
      scheduleMonitoring: async () => {
        monitoringCalls += 1
      }
    }
    const coordinator = new ConfidentialFundingCoordinator(coordinatorOptions)
    const request = {
      network: 'mainnet',
      keyDomainId: 'wallet:one',
      accountId: 'account:one',
      source,
      refundAddress,
      requestId: 'create-one'
    }
    const created = await coordinator.createExternalDeposit(request)
    const depositScope = { keyDomainId: 'wallet:one', accountId: 'account:one' }
    expect(await repository.get(depositScope, created.transactionId)).toBeNull()
    expect(canPayShieldDeposit(created, now)).toBe(true)
    expect(canPayShieldDeposit(created, created.expiresAt)).toBe(false)
    expect(isExternalShieldDepositPending(created, created.expiresAt)).toBe(false)
    const providerExpired = {
      ...created,
      providerStatus: 'EXPIRED',
      expiresAt: now + 3 * 24 * 60 * 60 * 1000
    }
    expect(depositStatusLabel(providerExpired, now)).toBe('Quote expired')
    expect(canPayShieldDeposit(providerExpired, now)).toBe(false)
    expect(isExternalShieldDepositPending(providerExpired, now)).toBe(false)
    expect(hasExternalShieldDepositFunding(providerExpired)).toBe(false)
    expect(hasExternalShieldDepositFunding({ ...providerExpired, phase: 'failed' })).toBe(false)
    records.set(created.depositId, providerExpired)
    await expect(coordinator.createExternalDeposit(request)).rejects.toThrow('quote has expired')
    records.set(created.depositId, created)
    const pendingGraph = createExternalShieldDepositGraph(created)
    expect(() => assertPersistableTransactionGraph(pendingGraph)).not.toThrow()
    expect(() =>
      assertPersistableTransactionGraph({
        ...pendingGraph,
        root: {
          ...pendingGraph.root,
          intent: { ...pendingGraph.root.intent, direction: 'outgoing' }
        }
      })
    ).toThrow('signed transaction graph')
    const failedGraph = {
      root: {
        ...pendingGraph.root,
        status: 'failed',
        failure: { code: 'relay-failed', occurredAt: 2_000 }
      },
      segments: pendingGraph.segments.map(segment => ({
        ...segment,
        status: 'failed',
        failure: { code: 'relay-failed', occurredAt: 2_000 }
      }))
    }
    const refundedView = projectExternalShieldDepositActivityGraph(failedGraph, {
      ...created,
      phase: 'refunded',
      updatedAt: 3_000
    })
    expect(failedGraph.root.failure.code).toBe('relay-failed')
    expect(refundedView.root.failure.code).toBe('refunded')
    expect(refundedView.segments.every(segment => segment.failure.code === 'refunded')).toBe(true)
    expect(
      projectExternalShieldDepositActivityGraph(failedGraph, {
        ...created,
        accountId: 'other',
        phase: 'refunded'
      })
    ).toBe(failedGraph)
    expect(created.depositAddress).toBe('0x3333333333333333333333333333333333333333')
    expect(created.depositMemo).toBe('memo-1')
    records.set(created.depositId, {
      ...records.get(created.depositId),
      source: Object.fromEntries(Object.entries(source).reverse())
    })
    expect((await coordinator.createExternalDeposit(request)).depositId).toBe(created.depositId)
    catalogBlockchain = 'eth'
    await expect(
      coordinator.createExternalDeposit({
        ...request,
        requestId: 'wrong-source-network',
        source
      })
    ).rejects.toThrow('asset catalog changed')
    catalogBlockchain = 'base'
    expect(quoteCalls).toBe(1)
    await expect(
      coordinator.createExternalDeposit({ ...request, accountId: 'other' })
    ).rejects.toThrow('Account changed')
    await expect(
      coordinator.createExternalDeposit({ ...request, refundAddress: address })
    ).rejects.toThrow('request ID was reused')
    const openDeposit = records.get(created.depositId)
    records.set(created.depositId, { ...openDeposit, phase: 'ready' })
    quotedDepositAddress = '0x5555555555555555555555555555555555555555'
    quotedDepositMemo = 'memo-2'
    const repeated = await coordinator.createExternalDeposit(request)
    expect(repeated.depositId).not.toBe(created.depositId)
    expect(repeated.phase).toBe('awaiting-payment')
    expect(quoteCalls).toBe(2)
    records.delete(repeated.depositId)
    const { oneClickOrder: _viewerOrder, ...legacyQuote } = openDeposit.quote
    records.set(created.depositId, { ...openDeposit, quote: legacyQuote })
    const beforeLegacyRefresh = statusCalls
    expect((await coordinator.refreshExternalDeposit(created.depositId)).phase).toBe(
      'awaiting-payment'
    )
    expect(statusCalls).toBe(beforeLegacyRefresh)
    records.set(created.depositId, openDeposit)
    quotedDepositAddress = '0x3333333333333333333333333333333333333333'
    quotedDepositMemo = 'memo-1'
    const unfunded = await coordinator.refreshExternalDeposit(created.depositId)
    const afterInitialStatus = statusCalls
    await Promise.all([
      coordinator.refreshExternalDeposit(created.depositId, false),
      coordinator.refreshExternalDeposit(created.depositId, false)
    ])
    expect(statusCalls).toBe(afterInitialStatus)
    await Promise.all([
      coordinator.refreshExternalDeposit(created.depositId, false),
      coordinator.refreshExternalDeposit(created.depositId, true),
      coordinator.refreshExternalDeposit(created.depositId, true)
    ])
    expect(statusCalls).toBe(afterInitialStatus + 1)
    now += 20_000
    await coordinator.refreshExternalDeposit(created.depositId, false)
    expect(statusCalls).toBe(afterInitialStatus + 2)
    await coordinator.refreshExternalDeposit(created.depositId)
    expect(statusCalls).toBe(afterInitialStatus + 3)
    now = unfunded.updatedAt + 3 * 60 * 60 * 1000
    expect(shouldAutoRefreshExternalShieldDeposit(unfunded, now - 1)).toBe(true)
    const beforePause = { statusCalls, monitoringCalls }
    await new ConfidentialFundingCoordinator(coordinatorOptions).resumeAll()
    expect({ statusCalls, monitoringCalls }).toEqual(beforePause)
    expect(await coordinator.getExternalDeposit(created.depositId)).toEqual(unfunded)
    expect(await repository.get(depositScope, created.transactionId)).toBeNull()
    now = created.createdAt + 24 * 60 * 60 * 1000

    // A manual refresh can discover late funding even after automatic monitoring stops.
    serviceStatus = 'INCOMPLETE_DEPOSIT'
    const fundedWithoutAmount = await coordinator.refreshExternalDeposit(created.depositId)
    expect(fundedWithoutAmount.fundingObservedAt).toBe(now)
    expect((await repository.get(depositScope, created.transactionId))?.root.status).toBe('created')
    expect(monitoringCalls).toBeGreaterThan(beforePause.monitoringCalls)
    serviceStatus = 'EXPIRED'
    now += 24 * 60 * 60 * 1000
    await new ConfidentialFundingCoordinator(coordinatorOptions).resumeAll()
    const expiredPartial = await coordinator.getExternalDeposit(created.depositId)
    expect(expiredPartial.providerStatus).toBe('EXPIRED')
    expect(expiredPartial.fundingObservedAt).toBe(fundedWithoutAmount.fundingObservedAt)
    expect(canPayShieldDeposit(expiredPartial, now)).toBe(false)
    expect(isExternalShieldDepositPending(expiredPartial, now)).toBe(true)
    expect(hasExternalShieldDepositFunding(expiredPartial)).toBe(true)
    const beforeRecovery = statusCalls
    await new ConfidentialFundingCoordinator(coordinatorOptions).resumeAll()
    expect(statusCalls).toBe(beforeRecovery + 1)
    serviceStatus = 'INCOMPLETE_DEPOSIT'
    depositedAmountRaw = '400'
    expect((await coordinator.refreshExternalDeposit(created.depositId)).depositedAmountRaw).toBe(
      '400'
    )
    depositedAmountRaw = '200'
    expect((await coordinator.refreshExternalDeposit(created.depositId)).depositedAmountRaw).toBe(
      '400'
    )
    serviceStatus = 'PROCESSING'
    verifyNotificationLockBoundary = true
    expect((await coordinator.refreshExternalDeposit(created.depositId)).phase).toBe('processing')
    verifyNotificationLockBoundary = false
    serviceStatus = 'INCOMPLETE_DEPOSIT'
    depositedAmountRaw = '500'
    const processingPartial = await coordinator.refreshExternalDeposit(created.depositId)
    expect(processingPartial.phase).toBe('processing')
    expect(processingPartial.depositedAmountRaw).toBe('500')
    serviceStatus = 'SUCCESS'
    depositedAmountRaw = '1000'
    expect((await coordinator.refreshExternalDeposit(created.depositId)).phase).toBe('ready')
    expect(balanceReads).toBe(1)
    const graph = await repository.get(
      { keyDomainId: 'wallet:one', accountId: 'account:one' },
      created.transactionId
    )
    expect(graph.root.status).toBe('final')
    expect(graph.root.intent.counterAmount.amountRaw).toBe('990')
    expect(graph.segments.find(segment => segment.role === 'destination').evidence).toMatchObject({
      settledAmount: { assetId: source.assetId, amountRaw: '987' }
    })
    expect((await coordinator.getExternalDeposit(created.depositId)).settledOutputRaw).toBe('987')
    expect((await coordinator.getExternalDeposit(created.depositId)).depositedAmountRaw).toBe(
      '1000'
    )
    expect((await coordinator.refreshExternalDeposit(created.depositId)).phase).toBe('ready')
    expect(balanceReads).toBe(1)
    expect(signingCalls).toBe(0)

    const underMinimum = {
      ...created,
      depositId: 'under-minimum',
      transactionId: 'tx:confidential-external:under-minimum',
      phase: 'processing'
    }
    records.set(underMinimum.depositId, underMinimum)
    await repository.create(createExternalShieldDepositGraph(underMinimum))
    settledAmountOutRaw = '979'
    const shortfall = await coordinator.refreshExternalDeposit(underMinimum.depositId)
    expect(shortfall.phase).toBe('ready')
    expect(shortfall.settledOutputRaw).toBe('979')
    expect(shortfall.errorStatus).toBe('DEPOSIT_AMOUNT_TOO_LOW')
    expect(depositStatusLabel(shortfall, now)).toBe('Received less than minimum')
    const shortfallGraph = await repository.get(
      { keyDomainId: 'wallet:one', accountId: 'account:one' },
      underMinimum.transactionId
    )
    expect(shortfallGraph.root.status).toBe('final')
    expect(
      shortfallGraph.segments.find(segment => segment.role === 'destination').evidence
    ).toMatchObject({ settledAmount: { amountRaw: '979' } })

    for (const providerWarning of [undefined, 'PROVIDER_WARNING']) {
      const depositId = providerWarning ? 'late-provider-warning' : 'late-settlement'
      const lateSettlement = {
        ...created,
        depositId,
        transactionId: `tx:confidential-external:${depositId}`,
        phase: 'processing'
      }
      records.set(depositId, lateSettlement)
      await repository.create(createExternalShieldDepositGraph(lateSettlement))
      settledAmountOutRaw = undefined
      serviceErrorStatus = providerWarning
      const awaitingAmount = await coordinator.refreshExternalDeposit(depositId)
      expect(awaitingAmount.phase).toBe('ready')
      expect(awaitingAmount.settledOutputRaw).toBeUndefined()
      expect(awaitingAmount.errorStatus).toBe(providerWarning)
      expect(depositStatusLabel(awaitingAmount, now)).toBe('Received')
      settledAmountOutRaw = '979'
      serviceErrorStatus = undefined
      const lateShortfall = await coordinator.refreshExternalDeposit(depositId)
      expect(lateShortfall.phase).toBe('ready')
      expect(lateShortfall.settledOutputRaw).toBe('979')
      expect(lateShortfall.errorStatus).toBe(providerWarning ?? 'DEPOSIT_AMOUNT_TOO_LOW')
      expect(depositStatusLabel(lateShortfall, now)).toBe('Received less than minimum')
      serviceStatus = 'REFUNDED'
      const afterStaleStatus = await coordinator.refreshExternalDeposit(depositId)
      expect(afterStaleStatus.phase).toBe('ready')
      expect(afterStaleStatus.settledOutputRaw).toBe('979')
      expect(afterStaleStatus.errorStatus).toBe(lateShortfall.errorStatus)
      serviceStatus = 'SUCCESS'
    }
    settledAmountOutRaw = '987'

    for (const [depositId, phase] of [
      ['refund-recovery', 'refunded'],
      ['failure-recovery', 'failed'],
      ['ready-recovery', 'ready']
    ]) {
      const interrupted = {
        ...created,
        depositId,
        transactionId: `tx:confidential-external:${depositId}`,
        phase,
        fundingObservedAt: created.createdAt,
        ...(phase === 'ready' ? { settledOutputRaw: '987', balanceRefreshedAt: 1_000 } : {})
      }
      records.set(depositId, interrupted)
      await repository.create(createExternalShieldDepositGraph(interrupted))
    }
    serviceStatus = 'REFUNDED'
    await coordinator.refreshExternalDeposit('refund-recovery')
    await coordinator.resumeAll()
    serviceStatus = 'SUCCESS'
    for (const [depositId, expectedStatus] of [
      ['refund-recovery', 'failed'],
      ['failure-recovery', 'failed'],
      ['ready-recovery', 'final']
    ]) {
      const recovered = await repository.get(
        { keyDomainId: 'wallet:one', accountId: 'account:one' },
        `tx:confidential-external:${depositId}`
      )
      expect(recovered.root.status).toBe(expectedStatus)
    }
    const refundGraph = await repository.get(
      { keyDomainId: 'wallet:one', accountId: 'account:one' },
      'tx:confidential-external:refund-recovery'
    )
    expect(refundGraph.root.failure.code).toBe('refunded')
    const projectedRefund = projectExternalShieldDepositActivityGraph(
      refundGraph,
      records.get('refund-recovery')
    )
    expect(projectedRefund.segments.find(segment => segment.role === 'refund')).toMatchObject({
      status: 'final',
      target: { kind: 'onchain', chainId: created.source.chainId },
      evidence: { transactionHash: refundTransactionHash }
    })
    const readyGraph = await repository.get(
      { keyDomainId: 'wallet:one', accountId: 'account:one' },
      'tx:confidential-external:ready-recovery'
    )
    expect(
      readyGraph.segments.find(segment => segment.role === 'destination').evidence
    ).toMatchObject({
      settledAmount: { amountRaw: '987' }
    })
    for (const depositId of ['balance-recovery-one', 'balance-recovery-two']) {
      const pendingBalance = {
        ...created,
        depositId,
        transactionId: `tx:confidential-external:${depositId}`,
        phase: 'ready',
        settledOutputRaw: '987'
      }
      records.set(depositId, pendingBalance)
      await repository.create(createExternalShieldDepositGraph(pendingBalance))
    }
    simulateConcurrentBalanceReads = true
    await Promise.all([
      coordinator.refreshExternalDeposit('balance-recovery-one'),
      coordinator.refreshExternalDeposit('balance-recovery-two')
    ])
    expect(cachedBalance).toEqual([
      { tokenId: source.protocolAssetId, available: '2', source: 'intents' }
    ])
    const { amountRaw: _amountRaw, ...sourceWithoutAmount } = source
    const minimumRequest = {
      ...request,
      requestId: 'minimum-one',
      source: sourceWithoutAmount,
      slippageBps: 125
    }
    const minimumDeposit = await coordinator.createExternalDeposit(minimumRequest)
    expect(minimumDeposit).toMatchObject({
      amountMode: 'minimum',
      amountRaw: '38500000000002',
      source: { amountRaw: '38500000000002' },
      slippageBps: 125,
      quote: { quoteRequest: { slippageTolerance: 125 } }
    })
    expect((await coordinator.createExternalDeposit(minimumRequest)).depositId).toBe(
      minimumDeposit.depositId
    )
    await expect(coordinator.createExternalDeposit({ ...minimumRequest, source })).rejects.toThrow(
      'request ID was reused'
    )
    await expect(
      coordinator.createExternalDeposit({ ...minimumRequest, slippageBps: 200 })
    ).rejects.toThrow('request ID was reused')
    // A deposit may land in Shield as another asset, such as a task's BNB coming back as ZEC.
    const zec = {
      assetId: 'bip122:00040fe8ec8471911baa1db1266ea15d/slip44:133',
      protocolAssetId: 'nep141:zec.omft.near'
    }
    await expect(
      coordinator.createExternalDeposit({ ...request, requestId: 'to-zec', destination: zec })
    ).rejects.toThrow('destination is invalid')
    const crossAsset = new ConfidentialFundingCoordinator({
      ...coordinatorOptions,
      assetMappings: [...coordinatorOptions.assetMappings, zec],
      createId: () => 'external-zec'
    })
    for (const refused of [
      { ...minimumRequest, requestId: 'to-zec', destination: zec },
      {
        ...request,
        requestId: 'to-zec',
        destination: { assetId: source.assetId, protocolAssetId: source.protocolAssetId }
      }
    ]) {
      await expect(crossAsset.createExternalDeposit(refused)).rejects.toThrow(
        'destination is invalid'
      )
    }
    // The stub quotes expire at 60 seconds.
    const clock = now
    now = 1_000
    const quotedBefore = quotedDepositAddress
    quotedDepositAddress = '0x6666666666666666666666666666666666666666'
    const toZec = await crossAsset.createExternalDeposit({
      ...request,
      requestId: 'to-zec',
      destination: zec
    })
    expect(toZec).toMatchObject({
      source: { assetId: source.assetId, protocolAssetId: source.protocolAssetId },
      destinationAssetId: zec.assetId,
      destinationProtocolAssetId: zec.protocolAssetId,
      quote: {
        quoteRequest: {
          originAsset: source.protocolAssetId,
          destinationAsset: zec.protocolAssetId
        }
      }
    })
    // Its history names ZEC as what arrives, so a settled amount in ZEC is accepted.
    expect(createExternalShieldDepositGraph(toZec).root.intent.counterAmount.assetId).toBe(
      zec.assetId
    )
    await expect(
      crossAsset.createExternalDeposit({ ...request, requestId: 'to-zec' })
    ).rejects.toThrow('request ID was reused')
    // Once paid it settles like any other: a task's withdrawal is over only when this read succeeds.
    serviceStatus = 'SUCCESS'
    serviceErrorStatus = undefined
    settledAmountOutRaw = '985'
    const settledZec = await crossAsset.refreshExternalDeposit(toZec.depositId)
    expect(settledZec).toMatchObject({ phase: 'ready', settledOutputRaw: '985' })
    const zecGraph = await repository.get(
      { keyDomainId: 'wallet:one', accountId: 'account:one' },
      toZec.transactionId
    )
    expect(zecGraph.root.status).toBe('final')
    expect(
      zecGraph.segments.find(segment => segment.role === 'destination').evidence.settledAmount
    ).toEqual({ assetId: zec.assetId, amountRaw: '985' })
    // One settled while its history could not be saved has the result on record and no history: the
    // next read completes it.
    const stuck = {
      ...settledZec,
      depositId: 'external-zec-stuck',
      transactionId: 'tx:confidential-external:external-zec-stuck'
    }
    delete stuck.balanceRefreshedAt
    records.set(stuck.depositId, stuck)
    expect(await crossAsset.refreshExternalDeposit(stuck.depositId, false)).toMatchObject({
      phase: 'ready',
      settledOutputRaw: '985'
    })
    expect(
      (
        await repository.get(
          { keyDomainId: 'wallet:one', accountId: 'account:one' },
          stuck.transactionId
        )
      ).root.status
    ).toBe('final')
    records.delete(stuck.depositId)
    records.delete(toZec.depositId)
    now = clock
    quotedDepositAddress = quotedBefore
    const deletionRace = {
      ...created,
      depositId: 'deletion-race',
      transactionId: 'tx:confidential-external:deletion-race',
      phase: 'processing'
    }
    records.set(deletionRace.depositId, deletionRace)
    await repository.create(createExternalShieldDepositGraph(deletionRace))
    serviceStatus = 'PROCESSING'
    deleteAfterPrecheck = true
    expect((await coordinator.refreshExternalDeposit(deletionRace.depositId)).phase).toBe(
      'processing'
    )
    expect(
      await repository.get(
        { keyDomainId: 'wallet:one', accountId: 'account:one' },
        deletionRace.transactionId
      )
    ).toBeNull()
    await expect(coordinator.refreshExternalDeposit(deletionRace.depositId)).rejects.toThrow(
      'Wallet Account metadata is unavailable'
    )
    expect(
      await repository.get(
        { keyDomainId: 'wallet:one', accountId: 'account:one' },
        deletionRace.transactionId
      )
    ).toBeNull()
  })

  test('retries a transient minimum probe once without replaying address creation', async context => {
    const api = new ConfidentialFundingApi(apiConfig, unusedNearContractView, quoteTokens)
    const walletAddress = '0x1111111111111111111111111111111111111111'
    const input = {
      originAsset: 'nep141:bnb.omdep.near',
      signerId: walletAddress,
      refundTo: walletAddress,
      slippageBps: 100,
      viewer: { chainFamily: 'evm', walletAddress, signingMode: 'public' }
    }
    const attempts = []
    const unavailable = () => Response.json({ message: 'Unavailable' }, { status: 503 })
    const fetch = context.mock.method(globalThis, 'fetch', async (_url, init) => {
      attempts.push(JSON.parse(init.body).dry)
      if (attempts.length === 1) throw new TypeError('Failed to fetch')
      if (attempts.length === 2) {
        return Response.json(
          { message: 'Amount is too low for bridge, try at least 1000' },
          { status: 400 }
        )
      }
      return unavailable()
    })
    await expect(api.quoteFlexibleDeposit(input)).rejects.toMatchObject({ status: 503 })
    expect(attempts).toEqual([true, true, false])
    fetch.mock.resetCalls()
    await expect(api.quoteFlexibleDeposit(input)).rejects.toMatchObject({ status: 503 })
    expect(fetch.mock.callCount()).toBe(2)
  })

  test('adds a rounded-up 10% buffer to the discovered external deposit minimum', async () => {
    const originalFetch = globalThis.fetch
    const requests = []
    const signerId = '0x1111111111111111111111111111111111111111'
    const refundTo = '0x2222222222222222222222222222222222222222'
    const asset = 'nep141:eth.omft.near'
    let tamper = false
    let drySucceeds = false
    let finalMinimumTooHigh = false
    let omitTransferFee = false
    const bridgeMinimumRaw = '35000000000001'
    const transferFee = { recipient: 'noir_swap.near', fee: 2 }
    const depositMemo = ' exact memo + '
    const viewer = { chainFamily: 'evm', walletAddress: refundTo, signingMode: 'private' }
    globalThis.fetch = async (_url, init) => {
      const request = JSON.parse(init.body)
      expect(new Headers(init.headers).get('Authentication')).toBe('Bearer send-jwt')
      expect(request).not.toHaveProperty('appFees')
      requests.push(request)
      if ((!request.dry || !drySucceeds) && BigInt(request.amount) < BigInt(bridgeMinimumRaw)) {
        return new Response(
          JSON.stringify({
            message: `Amount is too low for bridge, try at least ${bridgeMinimumRaw}`
          }),
          { status: 400 }
        )
      }
      return new Response(
        JSON.stringify({
          correlationId: 'flex-quote',
          quoteRequest: {
            ...request,
            recipient: tamper && !request.dry ? refundTo : request.recipient,
            ...(!omitTransferFee && { appFees: [transferFee] })
          },
          quote: {
            amountIn: request.amount,
            minAmountIn: finalMinimumTooHigh && !request.dry ? '38500000000003' : bridgeMinimumRaw,
            amountOut: request.amount,
            minAmountOut: request.amount,
            depositAddress: '0x3333333333333333333333333333333333333333',
            depositMemo,
            deadline: new Date(Date.now() + 60_000).toISOString()
          }
        }),
        { status: 201 }
      )
    }
    try {
      const api = new ConfidentialFundingApi(apiConfig, unusedNearContractView, quoteTokens)
      const input = { originAsset: asset, signerId, refundTo, slippageBps: 125, viewer }
      const quote = await api.quoteFlexibleDeposit(input)
      expect(requests.map(request => [request.dry, request.amount, request.swapType])).toEqual([
        [true, '1', 'FLEX_INPUT'],
        [false, '38500000000002', 'FLEX_INPUT']
      ])
      expect(requests.map(request => request.slippageTolerance)).toEqual([125, 125])
      expect(requests.every(request => !('appFees' in request))).toBe(true)
      expect(quote.quoteRequest.appFees).toEqual([transferFee])
      expect(requests[0].user).toBeUndefined()
      expect(requests[0].userChainFamily).toBeUndefined()
      expect(requests[1]).toMatchObject({ refundTo, refundType: 'ORIGIN_CHAIN' })
      expect(requests[1]).toMatchObject({ user: refundTo, userChainFamily: 'evm' })
      expect(quote.oneClickOrder).toEqual({
        depositAddress: quote.quote.depositAddress,
        depositMemo,
        viewer
      })
      expect(requests.every(request => request.referral === 'noir_receive')).toBe(true)
      expect(quote.quote).toMatchObject({
        amountIn: '38500000000002',
        minAmountIn: bridgeMinimumRaw
      })
      tamper = true
      await expect(api.quoteFlexibleDeposit(input)).rejects.toThrow(
        'Flexible external Shield quote does not match the requested route'
      )
      tamper = false
      drySucceeds = true
      const discovered = await api.quoteFlexibleDeposit(input)
      expect(requests.slice(-2).map(request => [request.dry, request.amount])).toEqual([
        [true, '1'],
        [false, '38500000000002']
      ])
      expect(discovered.quote).toMatchObject({
        amountIn: '38500000000002',
        minAmountIn: bridgeMinimumRaw
      })
      finalMinimumTooHigh = true
      await expect(api.quoteFlexibleDeposit(input)).rejects.toThrow(
        'Flexible external Shield quote does not match'
      )
      finalMinimumTooHigh = false
      omitTransferFee = true
      await expect(api.quoteFlexibleDeposit(input)).rejects.toThrow('missing the wallet fee')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('treats a zero bridge minimum as one tenth of a token before the existing buffer', async () => {
    const originalFetch = globalThis.fetch
    const requests = []
    const signerId = '0x1111111111111111111111111111111111111111'
    const refundTo = '0x2222222222222222222222222222222222222222'
    const tenthToken = '100000000000000000000000'
    const buffered = '110000000000000000000000'
    const viewer = { chainFamily: 'evm', walletAddress: refundTo, signingMode: 'private' }
    let followUpFails = false
    globalThis.fetch = async (_url, init) => {
      const request = JSON.parse(init.body)
      requests.push(request)
      if (request.amount === '1' || followUpFails) {
        return new Response(
          JSON.stringify({ message: 'Amount is too low for bridge, try at least 0' }),
          { status: 400 }
        )
      }
      return new Response(
        JSON.stringify({
          correlationId: 'flex-zero-floor',
          quoteRequest: { ...request, appFees: [{ recipient: 'noir_swap.near', fee: 2 }] },
          quote: {
            amountIn: request.amount,
            minAmountIn: tenthToken,
            amountOut: request.amount,
            minAmountOut: request.amount,
            depositAddress: '0x3333333333333333333333333333333333333333',
            deadline: new Date(Date.now() + 60_000).toISOString()
          }
        }),
        { status: 201 }
      )
    }
    try {
      const api = new ConfidentialFundingApi(apiConfig, unusedNearContractView, quoteTokens)
      const input = {
        originAsset: 'nep141:wrap.near',
        signerId,
        refundTo,
        slippageBps: 125,
        viewer,
        decimals: 24
      }
      const quote = await api.quoteFlexibleDeposit(input)
      expect(requests.map(request => [request.dry, request.amount])).toEqual([
        [true, '1'],
        [false, buffered]
      ])
      expect(requests.every(request => !('appFees' in request))).toBe(true)
      expect(quote.quote).toMatchObject({ amountIn: buffered, minAmountIn: tenthToken })
      followUpFails = true
      const failedAt = requests.length
      await expect(api.quoteFlexibleDeposit(input)).rejects.toThrow(
        'Amount is too low for bridge, try at least 0'
      )
      expect(requests.slice(failedAt).map(request => [request.dry, request.amount])).toEqual([
        [true, '1'],
        [false, buffered]
      ])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('retries a zero-floor probe once when the follow-up quote names a higher minimum', async () => {
    const originalFetch = globalThis.fetch
    const requests = []
    const signerId = '0x1111111111111111111111111111111111111111'
    const refundTo = '0x2222222222222222222222222222222222222222'
    const tenthToken = '100000000000000000000000'
    const tenthBuffered = '110000000000000000000000'
    const namedFloor = '1000000000000000000000000'
    const namedBuffered = '1100000000000000000000000'
    const viewer = { chainFamily: 'evm', walletAddress: refundTo, signingMode: 'private' }
    let reportedFloor = namedFloor
    globalThis.fetch = async (_url, init) => {
      const request = JSON.parse(init.body)
      requests.push(request)
      if (request.amount === '1') {
        return new Response(
          JSON.stringify({ message: 'Amount is too low for bridge, try at least 0' }),
          { status: 400 }
        )
      }
      if (request.amount === tenthBuffered) {
        return new Response(
          JSON.stringify({
            message: `Amount is too low for bridge, try at least ${reportedFloor}`
          }),
          { status: 400 }
        )
      }
      return new Response(
        JSON.stringify({
          correlationId: 'flex-zero-floor-retry',
          quoteRequest: { ...request, appFees: [{ recipient: 'noir_swap.near', fee: 2 }] },
          quote: {
            amountIn: request.amount,
            minAmountIn: namedFloor,
            amountOut: request.amount,
            minAmountOut: request.amount,
            depositAddress: '0x3333333333333333333333333333333333333333',
            deadline: new Date(Date.now() + 60_000).toISOString()
          }
        }),
        { status: 201 }
      )
    }
    try {
      const api = new ConfidentialFundingApi(apiConfig, unusedNearContractView, quoteTokens)
      const input = {
        originAsset: 'nep141:wrap.near',
        signerId,
        refundTo,
        slippageBps: 125,
        viewer,
        decimals: 24
      }
      const quote = await api.quoteFlexibleDeposit(input)
      expect(requests.map(request => [request.dry, request.amount])).toEqual([
        [true, '1'],
        [false, tenthBuffered],
        [false, namedBuffered]
      ])
      expect(requests.every(request => !('appFees' in request))).toBe(true)
      expect(quote.quote).toMatchObject({ amountIn: namedBuffered, minAmountIn: namedFloor })
      reportedFloor = tenthToken
      const failedAt = requests.length
      await expect(api.quoteFlexibleDeposit(input)).rejects.toThrow(
        `Amount is too low for bridge, try at least ${tenthToken}`
      )
      expect(requests.slice(failedAt).map(request => [request.dry, request.amount])).toEqual([
        [true, '1'],
        [false, tenthBuffered]
      ])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('does not retry when a positive bridge minimum is still too low', async () => {
    const originalFetch = globalThis.fetch
    const requests = []
    const bridgeMinimumRaw = '35000000000001'
    const buffered = '38500000000002'
    globalThis.fetch = async (_url, init) => {
      const request = JSON.parse(init.body)
      requests.push(request)
      const minimum = request.amount === '1' ? bridgeMinimumRaw : '99900000000003'
      return new Response(
        JSON.stringify({ message: `Amount is too low for bridge, try at least ${minimum}` }),
        { status: 400 }
      )
    }
    try {
      const api = new ConfidentialFundingApi(apiConfig, unusedNearContractView, quoteTokens)
      await expect(
        api.quoteFlexibleDeposit({
          originAsset: 'nep141:eth.omft.near',
          signerId: '0x1111111111111111111111111111111111111111',
          refundTo: '0x2222222222222222222222222222222222222222',
          slippageBps: 125,
          viewer: {
            chainFamily: 'evm',
            walletAddress: '0x2222222222222222222222222222222222222222',
            signingMode: 'private'
          },
          decimals: 18
        })
      ).rejects.toThrow('Amount is too low for bridge, try at least 99900000000003')
      expect(requests.map(request => [request.dry, request.amount])).toEqual([
        [true, '1'],
        [false, buffered]
      ])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('does not turn a malformed balance response into a confirmed zero', async () => {
    const originalFetch = globalThis.fetch
    const api = new ConfidentialFundingApi(apiConfig, unusedNearContractView, {
      send: '',
      swap: ''
    })
    let request
    globalThis.fetch = async (url, init) => {
      request = { url, init }
      return new Response(
        JSON.stringify({
          balances: [{ tokenId: 'nep141:eth.omft.near', available: 'unknown' }]
        }),
        { status: 200 }
      )
    }
    try {
      await expect(api.getBalances('session')).rejects.toThrow('balance row is invalid')
      expect(request.url).toBe('https://direct.example.test/v0/account/balances')
      expect(new Headers(request.init.headers).get('Authorization')).toBe('Bearer session')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('keeps the destination hash from a pending RHEA order status', async () => {
    const originalFetch = globalThis.fetch
    const hash = `0x${'cd'.repeat(32)}`
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ code: 0, data: { status: 'PROCESSING', toHash: hash } }), {
        status: 200
      })
    try {
      const api = new ConfidentialFundingApi(apiConfig, unusedNearContractView, quoteTokens)
      await expect(api.getStatus('deposit-address', '1')).resolves.toMatchObject({
        status: 'PROCESSING',
        transactionHash: hash
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('binds an exact-output quote to its target, sender refund, and recipient', async () => {
    const originalFetch = globalThis.fetch
    const sender = '0x1111111111111111111111111111111111111111'
    const recipient = '0x2222222222222222222222222222222222222222'
    const asset = 'nep141:base-0x3333333333333333333333333333333333333333.omft.near'
    const depositAddress = '0x4444444444444444444444444444444444444444'
    const inactiveAt = new Date(Date.now() + 30_000).toISOString()
    const viewer = { chainFamily: 'evm', walletAddress: sender, signingMode: 'private' }
    let changeRecipient = false
    globalThis.fetch = async (url, init) => {
      expect(url).toBe('https://api.rhea.finance/proxy/1click/quote')
      const request = JSON.parse(init.body)
      expect(new Headers(init.headers).get('Authentication')).toBe('Bearer send-jwt')
      expect(request.appFees).toBeUndefined()
      expect(request).toMatchObject({
        dry: false,
        swapType: 'EXACT_OUTPUT',
        referral: 'noir_send',
        depositType: 'ORIGIN_CHAIN',
        recipientType: 'DESTINATION_CHAIN',
        confidentiality: 'basic',
        amount: '1000',
        refundTo: sender,
        user: sender,
        userChainFamily: 'evm'
      })
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            correlationId: 'exact-one',
            quoteRequest: {
              ...request,
              quoteWaitingTimeMs: undefined,
              ...(changeRecipient ? { recipient: sender } : {})
            },
            quote: {
              amountIn: '1020',
              minAmountIn: '1010',
              amountOut: '1000',
              minAmountOut: '1000',
              depositAddress,
              timeWhenInactive: inactiveAt,
              deadline: request.deadline
            }
          }
        }),
        { status: 200 }
      )
    }
    try {
      const api = new ConfidentialFundingApi(apiConfig, unusedNearContractView, quoteTokens)
      const input = { asset, amountOutRaw: '1000', sender, recipient, slippageBps: 100, viewer }
      await expect(api.quoteExactOutput(input)).resolves.toMatchObject({
        minimumInputRaw: '1010',
        expiresAt: Date.parse(inactiveAt),
        oneClickOrder: { depositAddress, viewer },
        quote: { amountIn: '1020', amountOut: '1000', minAmountOut: '1000' }
      })
      changeRecipient = true
      await expect(api.quoteExactOutput(input)).rejects.toThrow(/does not match/)
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('reads pending and settled status and rejects a mismatched echoed quote', () => {
    const value = (depositAddress, depositMemo) => ({
      status: 'PENDING_DEPOSIT',
      quoteResponse: { quote: { depositAddress, depositMemo } },
      swapDetails: { depositedAmount: '400' }
    })
    expect(parseConfidentialOneClickStatus(value('deposit-one'), 'deposit-one')).toMatchObject({
      status: 'PENDING_DEPOSIT',
      depositedAmountRaw: '400'
    })
    expect(
      parseConfidentialOneClickStatus(value('deposit-one', ' memo-1 '), 'deposit-one', ' memo-1 ')
    ).toMatchObject({ status: 'PENDING_DEPOSIT' })
    expect(() =>
      parseConfidentialOneClickStatus(value('deposit-one', 'different'), 'deposit-one', ' memo-1 ')
    ).toThrow('memo does not match')
    expect(() => parseConfidentialOneClickStatus(value('deposit-other'), 'deposit-one')).toThrow(
      'does not match'
    )
    const destinationHash = `0x${'ab'.repeat(32)}`
    expect(
      parseConfidentialOneClickStatus(
        {
          ...value('deposit-one'),
          status: 'SUCCESS',
          swapDetails: {
            amountOut: '1000',
            destinationChainTxHashes: [{ hash: destinationHash }]
          }
        },
        'deposit-one'
      )
    ).toMatchObject({
      status: 'SUCCESS',
      settledAmountOutRaw: '1000',
      transactionHash: destinationHash
    })
  })

  test('gets confidential Send, Swap, and Cluster fees from the selected quote token', async () => {
    const originalFetch = globalThis.fetch
    const requests = []
    let feeOverride
    globalThis.fetch = async (url, init) => {
      expect(url).toBe('https://api.rhea.finance/proxy/1click/quote')
      const request = JSON.parse(init.body)
      const auth = new Headers(init.headers).get('Authentication')
      expect(request).not.toHaveProperty('appFees')
      requests.push({ request, auth })
      return Response.json({
        correlationId: 'quote-1',
        quoteRequest: {
          ...request,
          appFees: feeOverride ?? [
            { recipient: 'noir_swap.near', fee: auth === 'Bearer swap-jwt' ? 20 : 2 }
          ]
        },
        quote: {
          amountIn: request.amount,
          amountOut: '900',
          depositAddress: request.dry ? undefined : 'deposit.near',
          deadline: request.deadline
        }
      })
    }
    try {
      const api = new ConfidentialFundingApi(apiConfig, unusedNearContractView, quoteTokens)
      const withdrawal = {
        referral: 'noir_send',
        originAsset: 'nep141:eth.omft.near',
        destinationAsset: 'nep141:usdc.omft.near',
        amountRaw: '1000',
        signerId: '0x1111111111111111111111111111111111111111',
        recipient: '0x2222222222222222222222222222222222222222',
        depositType: 'CONFIDENTIAL_INTENTS',
        refundType: 'CONFIDENTIAL_INTENTS',
        recipientType: 'DESTINATION_CHAIN',
        slippageBps: 50
      }
      const swap = {
        ...withdrawal,
        referral: 'noir_swap',
        recipient: withdrawal.signerId,
        recipientType: 'CONFIDENTIAL_INTENTS'
      }
      for (const [input, token, fee, dry] of [
        [withdrawal, 'send-jwt', 2, true],
        [{ ...withdrawal, settlement: 'cluster' }, 'send-jwt', 2, false],
        [swap, 'swap-jwt', 20, false]
      ]) {
        const quote = await api.quote({ ...input, dry })
        expect(quote.quoteRequest.appFees).toEqual([{ recipient: 'noir_swap.near', fee }])
        expect(requests.splice(0)).toEqual([
          {
            auth: `Bearer ${token}`,
            request: expect.objectContaining({ dry, ...(dry ? {} : { user: input.signerId }) })
          }
        ])
        if (dry) expect(quote.oneClickOrder).toBeUndefined()
        else expect(quote.oneClickOrder?.viewer.walletAddress).toBe(input.signerId)
      }
      await expect(
        api.quote({ ...swap, destinationAsset: swap.originAsset, dry: true })
      ).rejects.toThrow('Confidential quote route is invalid')
      const wallet = { recipient: 'noir_swap.near', fee: 40 }
      const platform = { recipient: 'provider.near', fee: 25 }
      feeOverride = [platform, wallet]
      expect((await api.quote({ ...swap, dry: true })).quoteRequest.appFees).toEqual(feeOverride)
      for (const [fees, error] of [
        [[wallet, { ...wallet, fee: 2 }], 'duplicate wallet fees'],
        [[{ ...wallet, fee: -1 }], 'app fees are invalid'],
        [[{ ...wallet, recipient: 'Invalid!' }], 'canonical NEAR account ID'],
        [[{ ...wallet, recipient: 'other.near', fee: 2 }], 'missing the wallet fee'],
        [[], 'missing the wallet fee'],
        [[wallet, { ...platform, fee: 26 }], 'provider fee quote is invalid'],
        [[wallet, platform, { recipient: 'other.near', fee: 1 }], 'provider fee quote is invalid']
      ]) {
        feeOverride = fees
        await expect(api.quote({ ...swap, dry: true })).rejects.toThrow(error)
      }
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('uses the Send token for native NEAR Unshield and deposit quotes', async () => {
    const originalFetch = globalThis.fetch
    const transferFee = { recipient: 'noir_swap.near', fee: 2 }
    let appFees = [transferFee]
    const requests = []
    globalThis.fetch = async (url, init) => {
      expect(url).toBe('https://api.rhea.finance/proxy/1click/quote')
      expect(new Headers(init.headers).get('Authentication')).toBe('Bearer send-jwt')
      const request = JSON.parse(init.body)
      expect(request).not.toHaveProperty('appFees')
      requests.push(request)
      return Response.json({
        correlationId: 'withdraw-fee',
        quoteRequest: { ...request, appFees },
        quote: {
          amountIn: request.amount,
          amountOut: '999800',
          deadline: request.deadline
        }
      })
    }
    try {
      const api = new ConfidentialFundingApi(apiConfig, unusedNearContractView, quoteTokens)
      const withdrawal = {
        referral: 'noir_send',
        originAsset: 'nep141:wrap.near',
        destinationAsset: 'nep141:wrap.near',
        amountRaw: '1000000',
        signerId: '0x1111111111111111111111111111111111111111',
        recipient: 'recipient.near',
        depositType: 'CONFIDENTIAL_INTENTS',
        refundType: 'CONFIDENTIAL_INTENTS',
        recipientType: 'DESTINATION_CHAIN',
        slippageBps: 50,
        dry: false
      }
      for (const dry of [true, false]) {
        requests.length = 0
        const quote = await api.quote({ ...withdrawal, dry })
        expect(requests).toHaveLength(1)
        expect(requests[0]).toMatchObject({ dry, depositMode: 'SIMPLE' })
        expect(requests[0]).not.toHaveProperty('appFees')
        expect(quote.quoteRequest).toMatchObject({ appFees: [transferFee], depositMode: 'SIMPLE' })
        expect(BigInt(quote.quote.amountOut) < BigInt(quote.quote.amountIn)).toBe(true)
      }

      appFees = [transferFee, { recipient: 'cross_confidential.near', fee: 50 }]
      for (const dry of [true, false]) {
        await expect(api.quote({ ...withdrawal, dry })).rejects.toThrow(
          'Confidential provider fee quote is invalid'
        )
      }
      appFees = [transferFee]
      requests.length = 0
      const deposit = await api.quote({
        ...withdrawal,
        referral: 'noir_receive',
        depositType: 'ORIGIN_CHAIN',
        refundType: 'ORIGIN_CHAIN',
        recipientType: 'CONFIDENTIAL_INTENTS',
        dry: false
      })
      expect(requests).toHaveLength(1)
      expect(requests[0]).not.toHaveProperty('appFees')
      expect(requests.map(request => request.dry)).toEqual([false])
      expect(deposit.quoteRequest.appFees).toEqual([transferFee])
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('validates proxy Cluster fees and preserves the selected NEAR order viewer', async () => {
    const originalFetch = globalThis.fetch
    const charges = [
      { recipient: 'wallet.near', fee: 35 },
      { recipient: 'platform.near', fee: 50 }
    ]
    const requests = []
    let appliedCharges = charges
    globalThis.fetch = async (url, init) => {
      expect(url).toBe('https://api.rhea.finance/proxy/1click/quote')
      expect(new Headers(init.headers).get('Authentication')).toBe('Bearer send-jwt')
      const request = JSON.parse(init.body)
      expect(request).not.toHaveProperty('appFees')
      requests.push(request)
      return Response.json({
        correlationId: 'cluster-quote',
        quoteRequest: { ...request, appFees: appliedCharges },
        quote: {
          amountIn: request.amount,
          amountOut: '900',
          ...(request.originAsset === 'nep141:wrap.near' && !request.dry
            ? { depositAddress: 'deposit.near' }
            : {})
        }
      })
    }
    try {
      const api = createBackgroundConfidentialFundingApi(
        apiConfig,
        unusedNearContractView,
        quoteTokens
      )
      const cluster = {
        referral: 'noir_send',
        originAsset: 'nep141:eth.omft.near',
        destinationAsset: 'nep141:eth.omft.near',
        amountRaw: '1000',
        signerId: '0x1111111111111111111111111111111111111111',
        recipient: '0x2222222222222222222222222222222222222222',
        depositType: 'CONFIDENTIAL_INTENTS',
        refundType: 'CONFIDENTIAL_INTENTS',
        recipientType: 'DESTINATION_CHAIN',
        slippageBps: 50,
        settlement: 'cluster'
      }
      const quotes = await Promise.all([
        api.quote({ ...cluster, dry: true }),
        api.quote({ ...cluster, dry: false })
      ])
      expect(requests.every(request => !('appFees' in request))).toBe(true)
      expect(requests.map(request => request.dry).sort()).toEqual([false, true])
      for (const quote of quotes) expect(quote.quoteRequest.appFees).toEqual(charges)
      appliedCharges = [...charges, { recipient: 'extra.near', fee: 1 }]
      await expect(api.quote({ ...cluster, dry: false })).rejects.toThrow(
        'Cluster quote app fees are invalid'
      )
      appliedCharges = [charges[0], { ...charges[1], fee: 10_000 }]
      await expect(api.quote({ ...cluster, dry: false })).rejects.toThrow(
        'app fee total is invalid'
      )
      appliedCharges = []

      for (const viewer of [
        { chainFamily: 'near', walletAddress: 'ab'.repeat(32) },
        { chainFamily: 'evm', walletAddress: cluster.signerId, signingMode: 'public' }
      ]) {
        const quote = await api.quote({
          ...cluster,
          originAsset: 'nep141:wrap.near',
          destinationAsset: 'nep141:wrap.near',
          signerId: viewer.walletAddress,
          recipient: 'cd'.repeat(32),
          dry: false,
          viewer
        })
        expect(requests.at(-1)).toMatchObject({
          user: viewer.walletAddress,
          userChainFamily: viewer.chainFamily
        })
        expect(quote.oneClickOrder).toEqual({ depositAddress: 'deposit.near', viewer })
      }
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('binds native ZEC Shield Swap and external deposits to the requested route and token', async () => {
    const originalFetch = globalThis.fetch
    const requests = []
    let formalOverrides = {}
    let changeRefundAddress = false
    globalThis.fetch = async (url, init) => {
      expect(url).toBe('https://api.rhea.finance/proxy/1click/quote')
      const request = JSON.parse(init.body)
      expect(request).not.toHaveProperty('appFees')
      const auth = new Headers(init.headers).get('Authentication')
      requests.push(auth)
      return Response.json({
        correlationId: 'zec-deposit-quote',
        quoteRequest: {
          ...request,
          quoteWaitingTimeMs: undefined,
          recipient: `0x${request.recipient.slice(2).toUpperCase()}`,
          deadline: request.deadline.replace(/Z$/, '+00:00'),
          ...(changeRefundAddress ? { refundTo: request.refundTo.toUpperCase() } : {}),
          appFees: [{ recipient: 'noir_swap.near', fee: auth === 'Bearer swap-jwt' ? 20 : 2 }],
          ...(request.dry ? {} : formalOverrides)
        },
        quote: {
          amountIn: request.amount,
          amountOut: '190000',
          depositAddress: 'deposit-address',
          deadline: request.deadline
        }
      })
    }
    try {
      const api = new ConfidentialFundingApi(apiConfig, unusedNearContractView, quoteTokens)
      const input = {
        referral: 'noir_swap',
        originAsset: 'nep141:zec.omft.near',
        destinationAsset: 'nep141:arbitrum-usdc.omft.near',
        amountRaw: '200000',
        signerId: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        refundTo: 't1ExampleRefundAddress',
        recipient: '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        depositType: 'ORIGIN_CHAIN',
        refundType: 'ORIGIN_CHAIN',
        recipientType: 'CONFIDENTIAL_INTENTS',
        slippageBps: 50,
        dry: false,
        viewer: {
          chainFamily: 'zcash',
          walletAddress: 't1ExampleRefundAddress',
          signingMode: 'transparent'
        }
      }
      const quote = await api.quote(input)
      expect(requests.splice(0)).toEqual(['Bearer swap-jwt'])
      expect(quote.quoteRequest.appFees).toEqual([{ recipient: 'noir_swap.near', fee: 20 }])

      const deposit = await api.quote({
        ...input,
        referral: 'noir_receive',
        destinationAsset: input.originAsset
      })
      expect(requests.splice(0)).toEqual(['Bearer send-jwt'])
      expect(deposit.quoteRequest.appFees).toEqual([{ recipient: 'noir_swap.near', fee: 2 }])

      changeRefundAddress = true
      await expect(api.quote(input)).rejects.toThrow('does not match the requested funding route')
      changeRefundAddress = false
      formalOverrides = { destinationAsset: 'nep141:other.omft.near' }
      await expect(api.quote(input)).rejects.toThrow('does not match the requested funding route')
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('splits two or three withdraws within bounds without losing raw units', () => {
    for (const count of [2, 3]) {
      const shares = splitConfidentialFundingAmount('1000000', count, [0, 0.5, 1])
      const equalShare = 1000000n / BigInt(count)
      expect(shares).toHaveLength(count)
      expect(shares.reduce((sum, value) => sum + BigInt(value), 0n)).toBe(1000000n)
      for (const value of shares) {
        expect(BigInt(value)).toBeGreaterThanOrEqual((equalShare * 80n) / 100n)
        expect(BigInt(value)).toBeLessThanOrEqual((equalShare * 120n) / 100n + 1n)
      }
    }
    expect(() => splitConfidentialFundingAmount('1', 2)).toThrow('too small')
    expect(() => splitConfidentialFundingAmount('100', 1)).toThrow('two to five')
  })

  test('does not finalize a mixed batch before every child reaches a terminal state', () => {
    expect(aggregateConfidentialSettlement(['SUCCESS', 'PROCESSING', 'FAILED'])).toBe('confirming')
    expect(aggregateConfidentialSettlement(['SUCCESS', 'REFUNDED', 'FAILED'])).toBe('partial')
    expect(aggregateConfidentialSettlement(['SUCCESS', 'COMPLETED'])).toBe('success')
    expect(aggregateConfidentialSettlement(['REFUNDED', 'REFUNDED'])).toBe('refunded')
    expect(aggregateConfidentialSettlement(['EXPIRED', 'CANCELLED'])).toBe('expired')
  })

  test('keeps child terminal states and evidence stable across stale and conflicting polls', () => {
    for (const status of ['SUCCESS', 'COMPLETED', 'REFUNDED', 'FAILED', 'EXPIRED', 'CANCELLED']) {
      const row = { status, transactionHash: 'original-hash', errorStatus: 'original-reason' }
      expect(mergeConfidentialWithdrawObservation(row, null)).toBe(row)
      expect(
        mergeConfidentialWithdrawObservation(row, {
          status: 'PROCESSING',
          transactionHash: 'stale-hash',
          errorStatus: 'stale-reason'
        })
      ).toBe(row)
      expect(
        mergeConfidentialWithdrawObservation(row, {
          status: ['SUCCESS', 'COMPLETED'].includes(status) ? 'REFUNDED' : 'SUCCESS'
        })
      ).toBe(row)
      expect(
        mergeConfidentialWithdrawObservation(row, {
          status,
          transactionHash: 'replacement-hash',
          errorStatus: 'replacement-reason'
        })
      ).toEqual(row)
    }
    expect(
      mergeConfidentialWithdrawObservation(
        { status: 'SUCCESS' },
        {
          status: 'COMPLETED',
          transactionHash: 'destination-hash'
        }
      )
    ).toEqual({ status: 'SUCCESS', transactionHash: 'destination-hash' })
    expect(
      mergeConfidentialWithdrawObservation(
        { status: 'PROCESSING' },
        {
          status: 'SUCCESS',
          transactionHash: 'destination-hash'
        }
      )
    ).toEqual({ status: 'SUCCESS', transactionHash: 'destination-hash' })
  })

  test('records a later refund without treating its hash as destination evidence', () => {
    for (const status of ['FAILED', 'EXPIRED', 'CANCELLED']) {
      const refunded = mergeConfidentialWithdrawObservation(
        { status, errorStatus: 'original-reason' },
        {
          status: 'REFUNDED',
          transactionHash: 'not-destination-hash'
        }
      )
      expect(refunded).toEqual({
        status: 'REFUNDED',
        errorStatus: 'original-reason'
      })
      expect(mergeConfidentialWithdrawObservation(refunded, { status: 'PROCESSING' })).toBe(
        refunded
      )
      expect(mergeConfidentialWithdrawObservation(refunded, { status: 'SUCCESS' })).toBe(refunded)
    }
    expect(
      mergeConfidentialWithdrawObservation(
        { status: 'PROCESSING' },
        { status: 'REFUNDED', transactionHash: 'not-destination-hash' }
      )
    ).toEqual({ status: 'REFUNDED' })
    expect(aggregateConfidentialSettlement(['REFUNDED', 'REFUNDED'])).toBe('refunded')
  })

  test('refuses to sign when the generated intent or quote no longer matches the frozen plan', () => {
    const deadline = new Date(Date.now() + 60_000).toISOString()
    const quote = {
      correlationId: 'quote-1',
      quoteRequest: {
        swapType: 'EXACT_INPUT',
        confidentiality: 'basic',
        originAsset: 'nep141:eth.omft.near',
        destinationAsset: 'nep141:usdc.omft.near',
        amount: '1000',
        refundTo: '0x1111111111111111111111111111111111111111',
        depositType: 'CONFIDENTIAL_INTENTS',
        refundType: 'CONFIDENTIAL_INTENTS',
        recipientType: 'DESTINATION_CHAIN',
        slippageTolerance: 100,
        recipient: '0x2222222222222222222222222222222222222222'
      },
      quote: {
        amountIn: '1000',
        amountOut: '990',
        minAmountOut: '980',
        depositAddress: 'deposit.near',
        deadline
      }
    }
    const input = {
      intent: {
        standard: 'erc191',
        payload: JSON.stringify({
          signer_id: '0x1111111111111111111111111111111111111111',
          receiver_id: 'deposit.near',
          deadline
        })
      },
      quote,
      signerId: '0x1111111111111111111111111111111111111111',
      sourceAsset: 'nep141:eth.omft.near',
      sourceAmountRaw: '1000',
      destinationAsset: 'nep141:usdc.omft.near',
      destinationAddress: '0x2222222222222222222222222222222222222222'
    }
    const quoteBinding = {
      originAsset: input.sourceAsset,
      destinationAsset: input.destinationAsset,
      amountRaw: input.sourceAmountRaw,
      signerId: input.signerId,
      recipient: input.destinationAddress,
      depositType: 'CONFIDENTIAL_INTENTS',
      refundType: 'CONFIDENTIAL_INTENTS',
      recipientType: 'DESTINATION_CHAIN',
      slippageBps: 100
    }
    expect(() => assertConfidentialQuoteBinding(quote, quoteBinding)).not.toThrow()
    expect(() =>
      assertConfidentialQuoteBinding(quote, { ...quoteBinding, amountRaw: '1001' })
    ).toThrow('requested funding route')
    expect(assertConfidentialIntentBinding(input).standard).toBe('erc191')
    expect(() =>
      assertConfidentialIntentBinding({
        ...input,
        intent: { standard: 'nep413', payload: input.intent.payload }
      })
    ).toThrow('ERC-191')
    expect(() =>
      assertConfidentialIntentBinding({
        ...input,
        signerId: '0x3333333333333333333333333333333333333333'
      })
    ).toThrow('approved signer')
    expect(() => assertConfidentialIntentBinding({ ...input, sourceAmountRaw: '1001' })).toThrow(
      'approved funding plan'
    )
  })

  test('binds a Shield quote to the requested swap type', () => {
    const deadline = new Date(Date.now() + 60_000).toISOString()
    const sharedRequest = {
      confidentiality: 'basic',
      originAsset: 'nep141:eth.omft.near',
      destinationAsset: 'nep141:eth.omft.near',
      refundTo: '0x1111111111111111111111111111111111111111',
      depositType: 'ORIGIN_CHAIN',
      refundType: 'ORIGIN_CHAIN',
      recipientType: 'CONFIDENTIAL_INTENTS',
      slippageTolerance: 50,
      recipient: '0x1111111111111111111111111111111111111111'
    }
    const binding = {
      originAsset: sharedRequest.originAsset,
      destinationAsset: sharedRequest.destinationAsset,
      signerId: sharedRequest.recipient,
      recipient: sharedRequest.recipient,
      depositType: 'ORIGIN_CHAIN',
      refundType: 'ORIGIN_CHAIN',
      recipientType: 'CONFIDENTIAL_INTENTS',
      slippageBps: 50
    }
    const quoted = (swapType, amount, quote) => ({
      correlationId: 'quote-1',
      quoteRequest: { ...sharedRequest, swapType, amount },
      quote: {
        depositAddress: '0x2222222222222222222222222222222222222222',
        deadline,
        ...quote
      }
    })
    expect(() =>
      assertConfidentialQuoteBinding(
        quoted('EXACT_INPUT', '1000', {
          amountIn: '1000',
          amountOut: '990',
          minAmountOut: '980'
        }),
        { ...binding, amountRaw: '1000' }
      )
    ).not.toThrow()
    expect(() =>
      assertConfidentialQuoteBinding(
        quoted('EXACT_OUTPUT', '990', {
          amountIn: '1000',
          minAmountIn: '1000',
          amountOut: '990',
          minAmountOut: '990'
        }),
        { ...binding, amountRaw: '990', swapType: 'EXACT_OUTPUT' }
      )
    ).not.toThrow()
    expect(() =>
      assertConfidentialQuoteBinding(
        quoted('EXACT_OUTPUT', '990', {
          amountIn: '1000',
          minAmountIn: '1000',
          amountOut: '980',
          minAmountOut: '980'
        }),
        { ...binding, amountRaw: '990', swapType: 'EXACT_OUTPUT' }
      )
    ).toThrow('requested funding route')
    expect(() =>
      assertConfidentialQuoteBinding(
        quoted('FLEX_INPUT', '1000', {
          amountIn: '1100',
          minAmountIn: '900',
          amountOut: '990',
          minAmountOut: '900'
        }),
        { ...binding, amountRaw: '1000', swapType: 'FLEX_INPUT' }
      )
    ).not.toThrow()
    expect(() =>
      assertConfidentialQuoteBinding(
        quoted('FLEX_INPUT', '1000', {
          amountIn: '1100',
          amountOut: '990',
          minAmountOut: '900'
        }),
        { ...binding, amountRaw: '1000', swapType: 'FLEX_INPUT' }
      )
    ).toThrow('requested funding route')
  })

  test('accepts an exact-output quote only when the recipient amount stays fixed', () => {
    const deadline = new Date(Date.now() + 60_000).toISOString()
    const quote = {
      correlationId: 'quote-output',
      quoteRequest: {
        swapType: 'EXACT_OUTPUT',
        confidentiality: 'basic',
        originAsset: 'nep141:usdc.omft.near',
        destinationAsset: 'nep141:usdc.omft.near',
        amount: '1000',
        refundTo: '0x1111111111111111111111111111111111111111',
        depositType: 'CONFIDENTIAL_INTENTS',
        refundType: 'CONFIDENTIAL_INTENTS',
        recipientType: 'DESTINATION_CHAIN',
        slippageTolerance: 100,
        recipient: '0x2222222222222222222222222222222222222222'
      },
      quote: {
        amountIn: '1025',
        minAmountIn: '1000',
        amountOut: '1000',
        minAmountOut: '1000',
        depositAddress: 'deposit.near',
        deadline
      }
    }
    const binding = {
      originAsset: 'nep141:usdc.omft.near',
      destinationAsset: 'nep141:usdc.omft.near',
      amountRaw: '1000',
      signerId: '0x1111111111111111111111111111111111111111',
      recipient: '0x2222222222222222222222222222222222222222',
      depositType: 'CONFIDENTIAL_INTENTS',
      refundType: 'CONFIDENTIAL_INTENTS',
      recipientType: 'DESTINATION_CHAIN',
      slippageBps: 100,
      swapType: 'EXACT_OUTPUT'
    }
    expect(() => assertConfidentialQuoteBinding(quote, binding)).not.toThrow()
    expect(() =>
      assertConfidentialQuoteBinding(quote, { ...binding, swapType: 'EXACT_INPUT' })
    ).toThrow('requested funding route')
    expect(() =>
      assertConfidentialQuoteBinding(
        { ...quote, quote: { ...quote.quote, minAmountOut: '990' } },
        binding
      )
    ).toThrow('requested funding route')
    expect(scaleConfidentialBaseAmount('1000000', 6, 6)).toBe('1000000')
    expect(scaleConfidentialBaseAmount('1000000', 6, 18)).toBe('1000000000000000000')
    expect(scaleConfidentialBaseAmount('1000000000000000000', 18, 6)).toBe('1000000')
  })

  test('binds the only Shield withdraw action to the approved receiver, asset, and amount', () => {
    const deadline = new Date(Date.now() + 60_000).toISOString()
    const sourceAsset = 'nep141:eth.omft.near'
    const destinationAsset = 'nep141:usdc.omft.near'
    const signerId = '0x1111111111111111111111111111111111111111'
    const destinationAddress = '0x2222222222222222222222222222222222222222'
    const quote = {
      quoteRequest: { originAsset: sourceAsset, destinationAsset, recipient: destinationAddress },
      quote: { amountIn: '1000', depositAddress: 'deposit.near', deadline }
    }
    const payload = {
      verifying_contract: 'intents.far',
      signer_id: signerId,
      deadline,
      nonce: btoa(String.fromCharCode(...new Uint8Array(32))),
      intents: [
        {
          intent: 'transfer',
          receiver_id: 'deposit.near',
          tokens: { [confidentialPrivateTokenId(sourceAsset)]: '1000' }
        }
      ]
    }
    const check = changed =>
      assertDirectConfidentialWithdrawIntentBinding({
        intent: { standard: 'erc191', payload: JSON.stringify(changed) },
        quote,
        signerId,
        sourceAsset,
        sourceAmountRaw: '1000',
        destinationAsset,
        destinationAddress
      })
    expect(check(payload).standard).toBe('erc191')
    const action = payload.intents[0]
    for (const changed of [
      { ...payload, verifying_contract: 'intents.near' },
      { ...payload, signer_id: destinationAddress },
      { ...payload, intents: [...payload.intents, action] },
      { ...payload, intents: [{ ...action, receiver_id: destinationAddress }] },
      {
        ...payload,
        intents: [{ ...action, tokens: { [confidentialPrivateTokenId(sourceAsset)]: '1001' } }]
      },
      {
        ...payload,
        intents: [{ ...action, tokens: { [confidentialPrivateTokenId(destinationAsset)]: '1000' } }]
      },
      { ...payload, intents: [{ ...action, tokens: { ...action.tokens, extra: '1' } }] },
      { ...payload, intents: [{ ...action, extra: 'value' }] }
    ])
      expect(() => check(changed)).toThrow('Shield withdraw intent')
  })

  test('fingerprints the exact frozen request so a re-quote cannot be replayed as the same batch', async () => {
    const request = {
      signer_id: '0x1111111111111111111111111111111111111111',
      withdraws: [{ sequence: 0, amount: '100', deposit_address: 'deposit-a' }]
    }
    const original = await fingerprintConfidentialValue(request)
    expect(await fingerprintConfidentialValue(request)).toBe(original)
    expect(
      await fingerprintConfidentialValue({
        ...request,
        withdraws: [{ sequence: 0, amount: '100', deposit_address: 'deposit-b' }]
      })
    ).not.toBe(original)
  })

  test('submits signed orders with their operation token', async () => {
    const originalFetch = globalThis.fetch
    const calls = []
    globalThis.fetch = async (url, init) => {
      calls.push({ url, init })
      return new Response(JSON.stringify({ code: 0, data: { order_id: 'order-1' } }), {
        status: 200
      })
    }
    try {
      const api = new ConfidentialFundingApi(apiConfig, unusedNearContractView, quoteTokens)
      const row = sequence => ({
        amount: '10',
        deposit_address: `deposit-${sequence}`,
        destination_address: '0x2222222222222222222222222222222222222222',
        destination_chain: 'eth',
        execution_type: 'CONFIDENTIAL_1CLICK',
        sequence,
        signed_payload: { standard: 'erc191', payload: '{}', signature: 'secp256k1:signature' },
        token: 'nep141:eth.omft.near'
      })
      await expect(
        api.submitWithdraws({
          from_amount: '20',
          from_chain: 'eth',
          from_token: 'nep141:eth.omft.near',
          mode: 'TRANSFER',
          signer_id: '0x1111111111111111111111111111111111111111',
          withdraws: [row(0), row(1)]
        })
      ).resolves.toEqual({ orderId: 'order-1' })
      expect(calls).toHaveLength(1)
      expect(calls[0].url).toBe('https://example.test/v3/private/withdraws')
      expect(new Headers(calls[0].init.headers).get('Authorization')).toBe('Bearer send-jwt')
      expect(JSON.parse(calls[0].init.body)).toMatchObject({
        signer_chain_family: 'evm',
        withdraws: [{ sequence: 0 }, { sequence: 1 }]
      })
      await expect(
        api.submitWithdraws({
          from_amount: '10',
          from_chain: 'eth',
          from_token: 'nep141:eth.omft.near',
          mode: 'SWAP',
          signer_id: '0x1111111111111111111111111111111111111111',
          withdraws: [row(0)]
        })
      ).resolves.toEqual({ orderId: 'order-1' })
      expect(calls).toHaveLength(2)
      expect(new Headers(calls[1].init.headers).get('Authorization')).toBe('Bearer swap-jwt')
      expect(JSON.parse(calls[1].init.body)).toMatchObject({
        mode: 'SWAP',
        signer_chain_family: 'evm',
        withdraws: [{ sequence: 0 }]
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('distinguishes unsent withdrawals from an unconfirmed submission', async () => {
    const originalFetch = globalThis.fetch
    try {
      const api = new ConfidentialFundingApi(apiConfig, unusedNearContractView, quoteTokens)
      for (const [delivery, ambiguous] of [
        ['unsent', false],
        ['unknown', true]
      ]) {
        const cause = FetchError.transport(delivery)
        globalThis.fetch = async () => {
          throw cause
        }
        await expect(api.submitWithdraws({ withdraws: [{}] })).rejects.toMatchObject({
          ambiguous,
          cause
        })
      }
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('preserves a private batch business rejection code', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ code: 2002, msg: 'app fee does not match' }), { status: 200 })
    try {
      const api = new ConfidentialFundingApi(apiConfig, unusedNearContractView, quoteTokens)
      await expect(api.submitWithdraws({ withdraws: [{}, {}] })).rejects.toMatchObject({
        status: 200,
        businessCode: 2002,
        ambiguous: false
      })
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('rejects malformed or mismatched private withdrawal history', async () => {
    const originalFetch = globalThis.fetch
    const signerId = '0x1111111111111111111111111111111111111111'
    const row = {
      transaction_type: 'WITHDRAW',
      sequence: 0,
      amount: '10',
      deposit_address: 'deposit-0',
      destination_address: '0x2222222222222222222222222222222222222222',
      destination_chain: 'eth',
      token: 'nep141:eth.omft.near',
      status: 'PENDING',
      scheduled_at: 12345,
      payload_deadline: 99999
    }
    let signer = signerId
    let includeUnrelatedDeposit = false
    let requestHeaders
    globalThis.fetch = async (_url, init) => {
      requestHeaders = new Headers(init.headers)
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            list: [
              ...(includeUnrelatedDeposit
                ? [
                    {
                      order: { order_id: 'other-order', signer_id: signer, status: 'PENDING' },
                      transactions: [
                        { transaction_type: 'DEPOSIT', amount: '10', status: 'PENDING' }
                      ]
                    }
                  ]
                : []),
              {
                order: { order_id: 'order-1', signer_id: signer, status: 'PENDING' },
                transactions: [row]
              }
            ],
            has_next_page: false
          }
        }),
        { status: 200 }
      )
    }
    try {
      const api = new ConfidentialFundingApi(apiConfig, unusedNearContractView, quoteTokens)
      await expect(
        api.getPrivateOrders({ walletToken: 'wallet-jwt', signerId })
      ).resolves.toMatchObject({
        orders: [{ transactions: [{ sequence: 0, scheduledAt: 12345, deadline: 99999 }] }]
      })
      expect(requestHeaders.get('Authentication')).toBe('wallet-jwt')
      expect(requestHeaders.get('Authorization')).toBeNull()
      includeUnrelatedDeposit = true
      const page = await api.getPrivateOrders({ walletToken: 'wallet-jwt', signerId })
      expect(page.orders).toHaveLength(2)
      expect(page.orders[0].transactions[0]).toMatchObject({
        transactionType: 'DEPOSIT',
        depositAddress: ''
      })
      expect(page.orders[0].transactions[0].sequence).toBeUndefined()
      signer = '0x3333333333333333333333333333333333333333'
      await expect(api.getPrivateOrders({ walletToken: 'wallet-jwt', signerId })).rejects.toThrow(
        'signer does not match'
      )
      signer = signerId
      row.deposit_address = ''
      await expect(api.getPrivateOrders({ walletToken: 'wallet-jwt', signerId })).rejects.toThrow(
        'deposit address is missing'
      )
    } finally {
      globalThis.fetch = originalFetch
    }
  })

  test('binds wallet history authorization to a read-only SIWE challenge', async () => {
    const originalFetch = globalThis.fetch
    const walletAddress = '0x1111111111111111111111111111111111111111'
    const challengeId = 'challenge-1'
    const expiresAt = new Date(Date.now() + 5 * 60_000).toISOString()
    const issuedAt = new Date().toISOString()
    const requestOrigin = `chrome-extension://${'a'.repeat(32)}`
    let messageOrigin = requestOrigin
    const message = scope =>
      `${new URL(messageOrigin).host} wants you to sign in with your Ethereum account:\n${walletAddress}\n\n` +
      `Authorize read-only access to confidential Unified Swap history.\n\n` +
      `URI: ${messageOrigin}\nVersion: 1\nChain ID: 1\nNonce: 12345678\n` +
      `Issued At: ${issuedAt}\nExpiration Time: ${expiresAt}\nRequest ID: ${challengeId}\nResources:\n` +
      `- ${scope}\n- urn:rhea:wallet:evm:${walletAddress}\n- urn:rhea:app:ak_test`
    let scope = 'urn:rhea:swap:history:confidential:read'
    let queryAddress = walletAddress
    let proof
    globalThis.fetch = async (url, init) => {
      if (url.endsWith('/challenge')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              challengeId,
              expiresAt,
              chainFamily: 'evm',
              chainId: '1',
              address: walletAddress,
              walletAddress,
              identityKey: walletAddress,
              principalType: 'wallet',
              queryAddress,
              mcaAccountId: null,
              signingMethod: 'personal_sign',
              signingInput: { message: message(scope) }
            }
          }),
          { status: 200 }
        )
      }
      proof = JSON.parse(init.body).proof
      return new Response(
        JSON.stringify({
          code: 0,
          data: {
            token: 'wallet-jwt',
            tokenType: 'Bearer',
            expiresAt,
            scope: 'swap:history:confidential:read',
            principalType: 'wallet',
            queryAddress: walletAddress,
            mcaAccountId: null
          }
        }),
        { status: 200 }
      )
    }
    try {
      const api = new ConfidentialFundingApi(
        apiConfig,
        unusedNearContractView,
        quoteTokens,
        requestOrigin
      )
      const challenge = await api.createOrderAuthChallenge({ walletAddress, chainId: '1' })
      await expect(
        api.authenticateOrderChallenge(challenge, {
          standard: 'erc191',
          payload: challenge.message,
          signature: `secp256k1:${'1'.repeat(65)}`
        })
      ).resolves.toMatchObject({ token: 'wallet-jwt' })
      expect(proof.signature).toBe(`0x${'00'.repeat(64)}1b`)
      for (const wrongOrigin of [
        `chrome-extension://${'b'.repeat(32)}`,
        'https://x.rhea.finance'
      ]) {
        messageOrigin = wrongOrigin
        await expect(api.createOrderAuthChallenge({ walletAddress, chainId: '1' })).rejects.toThrow(
          'not read-only'
        )
      }
      messageOrigin = requestOrigin
      scope = 'urn:rhea:swap:withdraw:write'
      await expect(api.createOrderAuthChallenge({ walletAddress, chainId: '1' })).rejects.toThrow(
        'not read-only'
      )
      scope = 'urn:rhea:swap:history:confidential:read'
      queryAddress = '0x3333333333333333333333333333333333333333'
      await expect(api.createOrderAuthChallenge({ walletAddress, chainId: '1' })).rejects.toThrow(
        'does not match account'
      )
    } finally {
      globalThis.fetch = originalFetch
    }
  })
})

test('EVM confidential auth signs ERC-191 and rejects missing or unsupported identities', async () => {
  const idleClient = {
    async deriveGlobalPea() {
      throw new Error('PEA derivation should not run')
    }
  }
  const missingIdentities = [
    async () => null,
    async () => ({ keyDomainSource: { kind: 'hardware' } }),
    async () => ({ keyDomainSource: { kind: 'private-key', chainFamily: 'near' } })
  ]
  for (const loadContext of missingIdentities) {
    const signer = new ConfidentialFundingSigner(
      { readers: { resolvePrivateExecutionAddress: globalPeaReader(idleClient) } },
      loadContext
    )
    await expect(signer.resolveIdentity('eip155:1')).rejects.toThrow(
      'Confidential funding requires a supported active EVM Account'
    )
  }

  expect(isEvmConfidentialDepositIdentity({ kind: 'evm' })).toBe(true)
  expect(isEvmConfidentialDepositIdentity({})).toBe(true)
  expect(isEvmConfidentialDepositIdentity({ kind: 'near' })).toBe(false)

  const account = privateKeyToAccount(`0x${'11'.repeat(32)}`)
  const address = account.address.toLowerCase()
  const peaAddress = '0x2222222222222222222222222222222222222222'
  const chainId = 'eip155:1'
  let preparedPayload = null
  const client = {
    async deriveGlobalPea() {
      return { address: peaAddress }
    },
    async prepare(_keyDomainId, payload) {
      preparedPayload = payload
      const digestHex = createHash('sha256').update(payload.message).digest('hex')
      return {
        execution: { kind: 'internal' },
        operation: 'message',
        expiresAt: Date.now() + 60_000,
        chainId,
        payloadFingerprint: { algorithm: 'sha256', digestHex },
        summary: createEvmPersonalMessageSummary(chainId, address, payload.message, digestHex),
        commandId: 'command-erc191'
      }
    },
    async confirm() {
      return {
        kind: 'signature',
        signature: {
          encoding: 'hex',
          value: await account.signMessage({ message: { raw: preparedPayload.message } })
        },
        address
      }
    },
    async cancel() {}
  }
  const loadContext = async () => ({
    generationId: 'generation:one',
    keyDomainSource: { kind: 'software' },
    chainAccount: {
      id: 'account:evm',
      scope: { keyDomainId: 'wallet:one', accountId: 'account:one', chainId },
      derivation: { scheme: 'bip44', path: "m/44'/60'/0'/0/0" },
      identity: { kind: 'account-identifier', value: address }
    }
  })
  const signer = new ConfidentialFundingSigner(
    {
      messages: new EvmMessageExecution({ signer: client, loadContext }),
      readers: { resolvePrivateExecutionAddress: globalPeaReader(client) }
    },
    loadContext
  )
  const identity = await signer.resolveIdentity(chainId)
  expect(identity.kind).toBe('evm')
  expect(identity.address).toBe(address)
  expect(identity.peaAddress).toBe(peaAddress)
  const signed = await signer.signMessage({ identity, chainId, payload: 'auth-payload' })
  expect(preparedPayload.kind).toBe('evm-personal-message')
  expect(new TextDecoder().decode(preparedPayload.message)).toBe('auth-payload')
  expect(signed).toMatchObject({ standard: 'erc191', payload: 'auth-payload' })
  expect(signed.signature.startsWith('secp256k1:')).toBe(true)
})

test('confidential account transfer freezes the signed-intent quote for the other account', async () => {
  const signerId = '0x1111111111111111111111111111111111111111'
  const recipient = '0x3333333333333333333333333333333333333333'
  const assetId = 'eip155:1/slip44:60'
  const protocolAssetId = 'nep141:eth.omft.near'
  const destinationAssetId = 'eip155:56/slip44:714'
  const destinationProtocolAssetId = 'nep141:bnb.omft.near'
  const plans = new Map()
  const quotes = []
  let intentDepositAddress = null
  let activeGenerationId = 'generation:one'
  const deadline = new Date(120_000).toISOString()
  const repository = new InMemoryTransactionRepository()
  const coordinator = new ConfidentialFundingCoordinator({
    network: 'mainnet',
    evmNetworks: [{ chainId: 'eip155:1', rpcUrl: 'https://rpc.example.test' }],
    now: () => 1_000,
    createId: () => 'plan-transfer',
    getActiveGenerationId: async () => activeGenerationId,
    queryOneClickOrderStatus: async () => ({ status: 'PROCESSING' }),
    scheduleMonitoring: async () => {},
    assets: {
      get: () => ({ metadata: { decimals: 18, symbol: 'ETH' } }),
      list: () => []
    },
    assetMappings: [
      { assetId, protocolAssetId },
      { assetId: destinationAssetId, protocolAssetId: destinationProtocolAssetId }
    ],
    repository,
    store: {
      getSession: async () => ({
        accessToken: 'token',
        refreshToken: 'refresh',
        expiresAt: 1_000_000,
        refreshExpiresAt: 1_000_000
      }),
      putSession: async () => {},
      putBalances: async () => {},
      listPlans: async () => [...plans.values()],
      getPlan: async id => plans.get(id) ?? null,
      putPlan: async (plan, assertCurrent) => {
        await assertCurrent?.()
        plans.set(plan.planId, plan)
      },
      deletePlan: async id => {
        plans.delete(id)
      }
    },
    signer: {
      resolveIdentity: async () => ({
        address: signerId,
        peaAddress: signerId,
        addressIndex: 0,
        context: {
          generationId: 'generation:one',
          keyDomainSource: { kind: 'software' },
          chainAccount: { scope: { keyDomainId: 'wallet:one', accountId: 'account:one' } }
        }
      }),
      signMessage: async input => ({
        standard: 'erc191',
        payload: input.payload,
        signature: '0xsignature'
      })
    },
    api: {
      getBalances: async () => [{ tokenId: protocolAssetId, available: '1000', source: 'intents' }],
      quote: async request => {
        quotes.push(request)
        return {
          correlationId: 'quote-transfer',
          oneClickOrder: {
            depositAddress: 'deposit.near',
            viewer: { chainFamily: 'evm', walletAddress: signerId, signingMode: 'public' }
          },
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
            depositAddress: 'deposit.near',
            deadline
          }
        }
      },
      generateIntent: async input => {
        intentDepositAddress = input.depositAddress
        return {
          intent: {
            standard: 'erc191',
            payload: JSON.stringify({
              verifying_contract: 'intents.far',
              signer_id: signerId,
              deadline,
              nonce: btoa(String.fromCharCode(...new Uint8Array(32))),
              intents: [
                {
                  intent: 'transfer',
                  receiver_id: input.depositAddress,
                  tokens: { [confidentialPrivateTokenId(protocolAssetId)]: '1000' }
                }
              ]
            })
          },
          correlationId: 'intent-transfer'
        }
      },
      submitIntent: async () => ({ intentHash: 'hash', correlationId: 'submitted' }),
      getOneClickStatus: async () => ({ status: 'PROCESSING' })
    }
  })
  const request = {
    network: 'mainnet',
    keyDomainId: 'wallet:one',
    accountId: 'account:one',
    operation: 'confidential-transfer',
    sourceDomain: 'shield',
    destinationDomain: 'shield',
    source: {
      chainId: 'eip155:1',
      chainName: 'eth',
      assetId,
      protocolAssetId,
      amountRaw: '1000'
    },
    destination: {
      chainId: 'eip155:56',
      chainName: 'bsc',
      assetId: destinationAssetId,
      protocolAssetId: destinationProtocolAssetId
    },
    confidentialRecipient: recipient,
    slippageBps: 50
  }
  await expect(
    coordinator.prepare({
      ...request,
      confidentialRecipient: signerId,
      destination: {
        chainId: 'eip155:1',
        chainName: 'eth',
        assetId,
        protocolAssetId
      }
    })
  ).rejects.toThrow('Shield recipient account is invalid.')
  expect(quotes).toEqual([])
  activeGenerationId = 'generation:reimported'
  await expect(coordinator.prepare(request)).rejects.toThrow(
    'Account changed. Review the transfer again.'
  )
  expect(plans.size).toBe(0)
  activeGenerationId = 'generation:one'
  quotes.length = 0
  const ownReview = await coordinator.prepare({ ...request, confidentialRecipient: signerId })
  expect(quotes).toHaveLength(1)
  expect(quotes[0]).toMatchObject({
    recipient: signerId,
    destinationAsset: destinationProtocolAssetId
  })
  plans.delete(ownReview.planId)
  quotes.length = 0
  const review = await coordinator.prepare(request)
  const stored = await coordinatorOptionsPlan(plans, review.planId)
  expect(quotes).toHaveLength(1)
  expect(quotes[0]).toMatchObject({
    originAsset: protocolAssetId,
    destinationAsset: destinationProtocolAssetId,
    recipient,
    signerId,
    depositType: 'CONFIDENTIAL_INTENTS',
    refundType: 'CONFIDENTIAL_INTENTS',
    recipientType: 'CONFIDENTIAL_INTENTS',
    dry: false,
    referral: 'noir_send'
  })
  expect(stored.swapQuote.quoteRequest.dry).toBe(false)
  expect(stored.swapQuote.quoteRequest.destinationAsset).toBe(destinationProtocolAssetId)
  expect(stored.destination.address).toBe(recipient)
  expect(stored.destination.assetId).toBe(destinationAssetId)
  const confirmed = await coordinator.confirm(review.planId, review.payloadFingerprint)
  expect(quotes).toHaveLength(1)
  expect(intentDepositAddress).toBe('deposit.near')
  expect(confirmed.withdraws[0].signedPayload.payload).toContain('deposit.near')
  expect(confirmed.phase).toBe('submitting')
  const graph = await repository.get(
    { keyDomainId: 'wallet:one', accountId: 'account:one' },
    review.transactionId
  )
  expect(graph.root.intent).toMatchObject({
    direction: 'outgoing',
    shield: {
      operation: 'confidential-transfer',
      sourceDomain: 'shield',
      destinationDomain: 'shield'
    },
    recipient: { address: recipient }
  })
  const activity = {
    ...graph.root,
    source: 'wallet-v2',
    snapshot: graph.root.intent,
    segments: graph.segments
  }
  expect(getActivityRouteTitle(activity, {})).toBe('Send')
  expect(getActivityDetailTitle(activity)).toBe('Send')
  expect(() => assertPersistableTransactionGraph(graph)).not.toThrow()
})

function coordinatorOptionsPlan(plans, planId) {
  return plans.get(planId)
}

test('a Solana Shield deposit refunds only to a Solana address of the same account', async () => {
  const now = 1_700_000_000_000
  const solanaChainId = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
  const solanaKey = label => encodeSolanaBase58(createHash('sha256').update(label).digest())
  const main = solanaKey('main')
  const leg = solanaKey('task-leg')
  let created = 0
  const source = {
    chainId: solanaChainId,
    chainName: 'sol',
    assetId: `${solanaChainId}/slip44:501`,
    protocolAssetId: 'nep141:sol.omft.near'
  }
  const signer = '0x1111111111111111111111111111111111111111'
  const quotes = []
  const records = new Map()
  const coordinator = new ConfidentialFundingCoordinator({
    network: 'mainnet',
    evmNetworks: [{ chainId: 'eip155:1', rpcUrl: 'https://rpc.example.test' }],
    now: () => now,
    createId: () => `deposit-solana-${++created}`,
    api: {
      async quoteFlexibleDeposit(request) {
        quotes.push(request)
        return {
          correlationId: 'synthetic',
          quoteRequest: {
            dry: false,
            swapType: 'FLEX_INPUT',
            confidentiality: 'basic',
            originAsset: request.originAsset,
            destinationAsset: request.originAsset,
            amount: '11000000',
            refundTo: request.refundTo,
            depositType: 'ORIGIN_CHAIN',
            refundType: 'ORIGIN_CHAIN',
            recipient: request.signerId,
            recipientType: 'CONFIDENTIAL_INTENTS',
            slippageTolerance: request.slippageBps
          },
          quote: {
            amountIn: '11000000',
            minAmountIn: '10000000',
            amountOut: '11000000',
            minAmountOut: '11000000',
            depositAddress: solanaKey(`deposit-address-${quotes.length}`),
            deadline: new Date(now + 600_000).toISOString()
          }
        }
      }
    },
    store: {
      listExternalDeposits: async () => [...records.values()],
      putExternalDeposit: async record => {
        records.set(record.depositId, record)
      },
      getSession: async () => ({ accessToken: 'synthetic', expiresAt: now + 1_000_000 })
    },
    signer: {
      nearShieldLoginKind: async () => null,
      resolveIdentity: async () => ({
        address: signer,
        addressIndex: 0,
        context: {
          keyDomainSource: { kind: 'software' },
          chainAccount: {
            scope: { keyDomainId: 'wallet:one', accountId: 'account:one', chainId: 'eip155:1' }
          }
        }
      })
    },
    assets: {
      get: () => ({ asset: { namespace: 'slip44' }, metadata: { symbol: 'SOL', decimals: 9 } })
    },
    protocolTokens: [{ assetId: source.protocolAssetId, blockchain: 'sol', decimals: 9 }],
    assetMappings: [{ assetId: source.assetId, protocolAssetId: source.protocolAssetId }],
    isOwnSolanaAddress: async (scope, address) =>
      scope.keyDomainId === 'wallet:one' &&
      scope.accountId === 'account:one' &&
      (address === main || address === leg),
    scheduleMonitoring: async () => {}
  })
  const request = {
    network: 'mainnet',
    keyDomainId: 'wallet:one',
    accountId: 'account:one',
    source
  }
  // A refund to any other Solana key, even a valid one, is refused before a quote exists.
  for (const refundAddress of [solanaKey('stranger'), main.toLowerCase(), leg.toLowerCase()]) {
    await expect(coordinator.createExternalDeposit({ ...request, refundAddress })).rejects.toThrow(
      'refund address is invalid'
    )
  }
  expect(quotes).toHaveLength(0)
  // The account's own address funds Shield and a task leg sweeps back; each owns its order and
  // signs its status challenge.
  for (const [index, refundAddress] of [main, leg].entries()) {
    const record = await coordinator.createExternalDeposit({ ...request, refundAddress })
    expect(record).toMatchObject({ refundAddress, signerId: signer, amountMode: 'minimum' })
    expect(quotes[index]).toMatchObject({
      refundTo: refundAddress,
      viewer: { chainFamily: 'solana', walletAddress: refundAddress }
    })
  }
})

test('Shield routes only SOL and Solana USDC, and only in builds with Solana', t => {
  for (const key of ['__RHEA_SEND_ACCESS_TOKEN__', '__RHEA_SWAP_ACCESS_TOKEN__']) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, { value: '', configurable: true })
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous)
      else delete globalThis[key]
    })
  }
  const solanaChainId = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
  const priceUpdatedAt = new Date(1_700_000_000_000).toISOString()
  const catalog = [
    { assetId: 'nep141:sol.omft.near', blockchain: 'sol', decimals: 9, symbol: 'SOL' },
    {
      assetId: 'nep141:sol-5ce3bf3a31af18be40ba30f721101b4341690186.omft.near',
      blockchain: 'sol',
      contractAddress: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
      decimals: 6,
      symbol: 'USDC'
    },
    {
      assetId: 'nep141:sol-c800a4bd850783ccb82c2b2c7e84175443606352.omft.near',
      blockchain: 'sol',
      contractAddress: 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB',
      decimals: 6,
      symbol: 'USDT'
    }
  ].map(token => ({ price: 1, priceUpdatedAt, ...token }))
  const create = solanaShield =>
    createBackgroundConfidentialFundingCoordinator(
      [],
      [],
      [],
      createIntentsWalletAssetCatalog(catalog, 'mainnet').definitions,
      catalog,
      getActiveChainEndpointSettings(),
      async () => {},
      undefined,
      undefined,
      { solanaShield }
    )
  const routes = catalog.map(token => ({
    chainId: solanaChainId,
    assetId: token.contractAddress
      ? `${solanaChainId}/token:${token.contractAddress}`
      : `${solanaChainId}/slip44:501`,
    protocolAssetId: token.assetId
  }))
  const withSolana = create(true)
  expect(routes.map(route => withSolana.hasExternalDepositAsset(route))).toEqual([
    true,
    true,
    false
  ])
  const withoutSolana = create(false)
  expect(routes.some(route => withoutSolana.hasExternalDepositAsset(route))).toBe(false)
})

test('Shield spends quote the Shield principal when the asset chain cannot be resolved', async () => {
  const signerId = '0x1111111111111111111111111111111111111111'
  const peaAddress = '0x2222222222222222222222222222222222222222'
  const scope = { keyDomainId: 'wallet:one', accountId: 'account:one' }
  const now = 1_000
  const quotes = []
  const resolvedChains = []
  const deadline = new Date(now + 60_000).toISOString()
  const baseAssetId = 'eip155:8453/slip44:60'
  const baseProtocolId = 'nep141:base.omft.near'
  const destAssetId = 'eip155:8453/erc20:0x833589fcd6edb6e08f4c7c32d4f71b54bda02913'
  const destProtocolId = 'nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near'
  const nearAssetId = 'near:mainnet/slip44:397'
  const nearProtocolId = 'nep141:wrap.near'
  const coordinator = new ConfidentialFundingCoordinator({
    network: 'mainnet',
    evmNetworks: [{ chainId: 'eip155:1', rpcUrl: 'https://rpc.example.test' }],
    now: () => now,
    createId: () => 'shield-principal',
    scheduleMonitoring: async () => {},
    assets: {
      get: id => ({
        asset: { id, chainId: id.split('/')[0], kind: 'native', namespace: 'slip44' },
        metadata: { symbol: 'ASSET', decimals: id.startsWith('near:') ? 24 : 18 }
      }),
      list: () => []
    },
    assetMappings: [
      { assetId: baseAssetId, protocolAssetId: baseProtocolId },
      { assetId: destAssetId, protocolAssetId: destProtocolId },
      { assetId: nearAssetId, protocolAssetId: nearProtocolId }
    ],
    store: {
      getSession: async () => ({
        accessToken: 'session',
        refreshToken: 'refresh',
        expiresAt: 1_000_000,
        refreshExpiresAt: 2_000_000
      }),
      putBalances: async () => {},
      listPlans: async () => [],
      getPlan: async () => null,
      putPlan: async () => {},
      deletePlan: async () => {}
    },
    signer: {
      nearShieldLoginKind: async () => 'evm',
      resolveIdentity: async chainId => {
        resolvedChains.push(chainId)
        if (chainId !== 'eip155:1') throw new Error(`Wallet cannot resolve ${chainId}`)
        return {
          kind: 'evm',
          address: signerId,
          peaAddress,
          addressIndex: 0,
          context: {
            keyDomainSource: { kind: 'software' },
            chainAccount: { scope: { ...scope, chainId: 'eip155:1' } }
          }
        }
      },
      signMessage: async () => {
        throw new Error('preview must not sign')
      }
    },
    api: {
      quote: async request => {
        quotes.push(request)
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
            depositAddress: 'deposit.near',
            deadline
          }
        }
      }
    },
    nearDeposit: {
      async resolveAccount() {
        throw new Error('NEAR Shield deposit requires the active NEAR account')
      }
    }
  })
  const swap = {
    network: 'mainnet',
    ...scope,
    operation: 'swap',
    sourceDomain: 'shield',
    destinationDomain: 'shield',
    source: {
      chainId: 'eip155:8453',
      chainName: 'base',
      assetId: baseAssetId,
      protocolAssetId: baseProtocolId,
      amountRaw: '1000'
    },
    destination: {
      chainId: 'eip155:8453',
      chainName: 'base',
      assetId: destAssetId,
      protocolAssetId: destProtocolId
    },
    slippageBps: 50
  }
  const preview = await coordinator.preview(swap)
  expect(preview.amountOutRaw).toBe('1000')
  expect(quotes[0].signerId).toBe(signerId)
  expect(resolvedChains.every(chainId => chainId === 'eip155:1')).toBe(true)
  expect(resolvedChains).not.toContain('eip155:8453')

  quotes.length = 0
  resolvedChains.length = 0
  const nearSend = {
    network: 'mainnet',
    ...scope,
    operation: 'withdraw',
    sourceDomain: 'shield',
    destinationDomain: 'public',
    source: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId: nearAssetId,
      protocolAssetId: nearProtocolId,
      amountRaw: '1000'
    },
    destination: {
      chainId: 'near:mainnet',
      chainName: 'near',
      assetId: nearAssetId,
      protocolAssetId: nearProtocolId
    },
    externalRecipient: 'alice.near',
    slippageBps: 50
  }
  await coordinator.preview(nearSend)
  expect(quotes[0].signerId).toBe(signerId)
  expect(quotes[0].recipient).toBe('alice.near')
  expect(resolvedChains.every(chainId => chainId === 'eip155:1')).toBe(true)

  await expect(
    coordinator.preview({
      ...nearSend,
      externalRecipient: undefined
    })
  ).rejects.toThrow('NEAR Shield deposit requires the active NEAR account')

  resolvedChains.length = 0
  await expect(
    coordinator.prepare({
      network: 'mainnet',
      ...scope,
      operation: 'deposit',
      sourceDomain: 'public',
      destinationDomain: 'shield',
      source: {
        chainId: 'eip155:8453',
        chainName: 'base',
        assetId: baseAssetId,
        protocolAssetId: baseProtocolId,
        amountRaw: '1000'
      },
      destination: {
        chainId: 'eip155:8453',
        chainName: 'base',
        assetId: baseAssetId,
        protocolAssetId: baseProtocolId
      },
      slippageBps: 50
    })
  ).rejects.toThrow('Wallet cannot resolve eip155:8453')
  expect(resolvedChains).toContain('eip155:8453')

  resolvedChains.length = 0
  await expect(
    coordinator.preview({
      network: 'mainnet',
      ...scope,
      operation: 'cluster',
      sourceDomain: 'public',
      destinationDomain: 'private',
      source: {
        chainId: 'eip155:8453',
        chainName: 'base',
        assetId: baseAssetId,
        protocolAssetId: baseProtocolId,
        amountRaw: '1000'
      },
      destination: {
        chainId: 'eip155:8453',
        chainName: 'base',
        assetId: baseAssetId,
        protocolAssetId: baseProtocolId
      },
      slippageBps: 50
    })
  ).rejects.toThrow('Wallet cannot resolve eip155:8453')
  expect(resolvedChains).toContain('eip155:8453')
})

test('Shield Receive keeps a NEAR balance shortage instead of a provider connection error', () => {
  const shortage = Object.assign(
    new Error('Not enough NEAR. Available 0 NEAR. Required 0.03092 NEAR.'),
    { depositStage: 'authorization' }
  )
  expect(externalShieldDepositFailureMessage(shortage)).toBe(shortage.message)
  expect(shieldReceiveFailureMessage(shortage, english)).toBe(shortage.message)
  expect(shieldReceiveFailureMessage(shortage, createTranslator('zh-TW'))).toBe(
    'NEAR 不足。可用 0 NEAR，需要 0.03092 NEAR。'
  )
  expect(
    shieldReceiveFailureMessage(
      Object.assign(new Error('NEAR Intents public key was not registered'), {
        depositStage: 'authorization'
      }),
      english
    )
  ).toBe('Could not connect this account to the provider. Try again.')
  expect(
    shieldReceiveFailureMessage(
      Object.assign(new Error('Ledger request was cancelled'), {
        depositStage: 'authorization'
      }),
      english
    )
  ).toBe('You rejected the signature. Review this action again.')
})

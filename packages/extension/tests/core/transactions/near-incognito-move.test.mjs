import { test } from 'node:test'
import { expect } from '@playwright/test'

import { assertNearPrivateQuoteRoute } from '../../../src/core/services/rhea-swap/rhea-swap-near-private-route.ts'
import {
  assertPrivateQuoteRoute,
  getPrivateWithdrawAsset
} from '../../../src/core/services/rhea-swap/rhea-swap-model.ts'
import {
  isNearWrappedProtocolAsset,
  NEAR_MAINNET_NATIVE_ASSET_ID,
  NEAR_MAINNET_WRAPPED_ASSET_ID,
  NEAR_WRAPPED_PROTOCOL_ASSET_ID
} from '../../../src/core/chains/near/near-portfolio-assets.ts'
import {
  acceptNearDirectDeposit,
  getNearMoveChainIds,
  nearDirectCatalogToken,
  nearDirectQuoteAsset,
  nearIncognitoMoveExposed,
  nearWrappedClusterAsset,
  planNearIncognitoCluster,
  resolveNearIncognitoMove,
  selectBalanceTransferMethod,
  NEAR_MOVE_CANNOT_SIGN,
  NEAR_MOVE_DEPOSIT_ADDRESS,
  NEAR_MOVE_MEMO,
  NEAR_MOVE_NO_PEA
} from '../../../src/core/chains/near/near-incognito-move.ts'

const MAIN = 'alice.near'
const PEA = 'ab'.repeat(32)
const EVM = '0x1111111111111111111111111111111111111111'

function account(pea = PEA) {
  return {
    walletSource: { kind: 'software' },
    accountIndex: 0,
    networks: [
      {
        chain: { family: 'near', id: 'near:mainnet' },
        addresses: [{ value: MAIN, preferredForReceive: true }],
        privateExecutionAddress: pea
      }
    ]
  }
}

function clusterInput(overrides = {}) {
  return {
    network: 'mainnet',
    enabledFlags: ['chain.near'],
    from: 'public',
    to: 'private',
    mainAccountId: MAIN,
    peaAccountId: PEA,
    accountIndex: 0,
    walletSource: { kind: 'software' },
    originAsset: 'nep141:wrap.near',
    destinationAsset: 'nep141:wrap.near',
    amountRaw: '1000',
    slippageBps: 50,
    implicitAccountOnChain: false,
    confidentialPrincipal: EVM,
    ...overrides
  }
}

test('mainnet cluster does not build a Main-to-PEA transfer', () => {
  const plan = planNearIncognitoCluster(clusterInput())
  expect(plan.ok).toBe(true)
  if (!plan.ok) return
  expect(plan.method).toBe('cluster')
  expect(plan.fundingTransfers).toEqual([])
  expect(plan.implicitAccountOnChain).toBeUndefined()
  expect(plan.signerChainFamily).toBe('evm')
  expect(plan.intentStandard).toBe('erc191')
  expect(plan.signerId).toBe(EVM)
  expect(plan.deposit.signerId).toBe(EVM)
  expect(plan.deposit.recipient).toBe(EVM)
  expect(plan.deposit.refundTo).toBe(MAIN)
  expect(plan.deposit.recipientType).toBe('CONFIDENTIAL_INTENTS')
  expect(plan.withdraw.recipient).toBe(PEA)
  expect(plan.withdraw.signerId).toBe(EVM)
  expect(JSON.stringify(plan)).not.toMatch(/receiverId|storage_deposit|signer_chain_family/)
  expect(plan.deposit.recipient).not.toBe(PEA)
})

test('a missing PEA stops and keeps the selected method', () => {
  for (const peaAccountId of [null, MAIN, 'ABC'.repeat(10)]) {
    const plan = planNearIncognitoCluster(
      clusterInput({ peaAccountId, from: 'private', to: 'public' })
    )
    expect(plan.ok).toBe(false)
    if (plan.ok) continue
    expect(plan.error).toBe(NEAR_MOVE_NO_PEA)
    expect(plan.method).toBe('cluster')
    expect(plan.fundingTransfers).toEqual([])
  }
  const direct = resolveNearIncognitoMove({
    ...clusterInput({ peaAccountId: null }),
    method: 'directly'
  })
  expect(direct.ok).toBe(false)
  if (!direct.ok) {
    expect(direct.method).toBe('directly')
    expect(direct.error).toBe(NEAR_MOVE_NO_PEA)
  }
  expect(
    selectBalanceTransferMethod({
      family: 'near',
      method: 'cluster',
      clusterUnavailable: true,
      directUnavailable: false,
      clusterQuoted: false,
      directQuoted: true
    })
  ).toBe('cluster')
})

test('directly rejects a memo and a non-64-hex deposit address', () => {
  expect(acceptNearDirectDeposit({ depositAddress: PEA, memo: 'note' })).toEqual({
    ok: false,
    error: NEAR_MOVE_MEMO
  })
  expect(acceptNearDirectDeposit({ depositAddress: PEA, depositMemo: 'memo' }).ok).toBe(false)
  for (const depositAddress of [
    'ABCDEF',
    `0x${'ab'.repeat(20)}`,
    PEA.slice(0, 63),
    PEA.toUpperCase(),
    `${PEA}.near`
  ]) {
    expect(acceptNearDirectDeposit({ depositAddress })).toEqual({
      ok: false,
      error: NEAR_MOVE_DEPOSIT_ADDRESS
    })
  }
  expect(acceptNearDirectDeposit({ depositAddress: PEA })).toEqual({
    ok: true,
    depositAddress: PEA
  })
  let publicRouteCalled = false
  expect(() =>
    assertNearPrivateQuoteRoute(
      {
        fromChain: 'near',
        toChain: 'near',
        tokenIn: { address: 'wrap.near' },
        tokenOut: { address: 'near' },
        sender: MAIN,
        recipient: PEA,
        confidentiality: 'basic'
      },
      {
        walletId: 'wallet',
        accountId: 'account',
        accountIndex: 0,
        walletSource: { kind: 'software' },
        networks: [
          {
            chainId: 'near:mainnet',
            privateExecutionAddress: PEA,
            addresses: [{ value: MAIN }]
          }
        ]
      },
      'confidential-funding',
      { walletId: 'wallet', accountId: 'account' },
      () => {
        publicRouteCalled = true
      }
    )
  ).not.toThrow()
  expect(publicRouteCalled).toBe(false)
})

test('public-private-move accepts a public NEAR sender and rejects the PEA', () => {
  const quoteAccount = {
    walletId: 'wallet',
    accountId: 'account',
    accountIndex: 0,
    walletSource: { kind: 'software' },
    networks: [
      {
        chainId: 'near:mainnet',
        privateExecutionAddress: PEA,
        addresses: [{ value: MAIN }]
      }
    ]
  }
  const scope = { walletId: 'wallet', accountId: 'account' }
  const request = (token, sender) => ({
    fromChain: 'near',
    toChain: 'near',
    tokenIn: { address: token },
    tokenOut: { address: token === 'near' ? 'wrap.near' : token },
    sender,
    recipient: PEA,
    confidentiality: 'basic'
  })
  let publicRouteCalled = false
  const rejectPublic = () => {
    publicRouteCalled = true
    throw new Error('public route')
  }
  for (const token of ['near', 'usdt.tether-token.near']) {
    expect(() =>
      assertNearPrivateQuoteRoute(
        request(token, MAIN),
        quoteAccount,
        'public-private-move',
        scope,
        rejectPublic
      )
    ).not.toThrow()
  }
  expect(publicRouteCalled).toBe(false)
  expect(() =>
    assertNearPrivateQuoteRoute(
      request('usdt.tether-token.near', PEA),
      quoteAccount,
      'public-private-move',
      scope,
      rejectPublic
    )
  ).toThrow('Private quote account changed. Get a new quote.')
  expect(publicRouteCalled).toBe(false)
})

test('public-private-send accepts an external NEAR recipient from a public sender', () => {
  const quoteAccount = {
    walletId: 'wallet',
    accountId: 'account',
    accountIndex: 0,
    walletSource: { kind: 'software' },
    networks: [
      {
        chainId: 'near:mainnet',
        privateExecutionAddress: PEA,
        addresses: [{ value: MAIN }, { value: 'carol.near' }]
      }
    ]
  }
  const noPea = {
    ...quoteAccount,
    networks: [
      {
        chainId: 'near:mainnet',
        addresses: [{ value: MAIN }]
      }
    ]
  }
  const scope = { walletId: 'wallet', accountId: 'account' }
  const external = 'bob.near'
  const request = (tokenIn, tokenOut, sender, recipient = external) => ({
    fromChain: 'near',
    toChain: 'near',
    tokenIn: { address: tokenIn },
    tokenOut: { address: tokenOut },
    sender,
    recipient,
    confidentiality: 'basic'
  })
  let publicRouteCalled = false
  const rejectPublic = () => {
    publicRouteCalled = true
    throw new Error('public route')
  }
  for (const [tokenIn, tokenOut] of [
    ['near', 'wrap.near'],
    ['wrap.near', 'near'],
    ['native', 'wrap.near'],
    ['usdt.tether-token.near', 'usdt.tether-token.near'],
    ['1cs_v1:near:nep141:zec.omft.near', '1cs_v1:near:nep141:zec.omft.near']
  ]) {
    expect(() =>
      assertNearPrivateQuoteRoute(
        request(tokenIn, tokenOut, MAIN),
        quoteAccount,
        'public-private-send',
        scope,
        rejectPublic
      )
    ).not.toThrow()
  }
  expect(() =>
    assertNearPrivateQuoteRoute(
      request('near', 'wrap.near', 'carol.near', PEA),
      quoteAccount,
      'public-private-send',
      undefined,
      rejectPublic
    )
  ).not.toThrow()
  expect(() =>
    assertNearPrivateQuoteRoute(
      request('near', 'wrap.near', MAIN),
      noPea,
      'public-private-send',
      scope,
      rejectPublic
    )
  ).not.toThrow()
  expect(publicRouteCalled).toBe(false)
  for (const [purpose, quote, message] of [
    [
      'public-private-send',
      request('near', 'wrap.near', PEA),
      'Public Confidential Send route is invalid.'
    ],
    [
      'public-private-send',
      request('near', 'wrap.near', MAIN, MAIN),
      'Public Confidential Send route is invalid.'
    ],
    [
      'public-private-send',
      { ...request('near', 'wrap.near', MAIN), recipient: undefined },
      'Public Confidential Send route is invalid.'
    ],
    [
      'public-private-send',
      request('near', 'wrap.near', MAIN, 'Bob.near'),
      'Public Confidential Send route is invalid.'
    ],
    [
      'public-private-send',
      request('usdt.tether-token.near', 'wrap.near', MAIN),
      'Public Confidential Send route is invalid.'
    ],
    [
      'public-private-send',
      request('usdc.omft.near', 'usdc.omft.near', MAIN),
      'Public Confidential Send route is invalid.'
    ],
    [
      'public-private-send',
      request('usdc.omdep.near', 'usdc.omdep.near', MAIN),
      'Public Confidential Send route is invalid.'
    ],
    [
      'public-private-send',
      { ...request('near', 'wrap.near', MAIN), confidentiality: undefined },
      'Private quote account changed. Get a new quote.'
    ],
    [
      'public-private-move',
      request('near', 'wrap.near', MAIN),
      'Private quote account changed. Get a new quote.'
    ],
    [
      'confidential-funding',
      request('near', 'wrap.near', MAIN),
      'Private quote account changed. Get a new quote.'
    ],
    [
      'private-transfer',
      request('near', 'wrap.near', MAIN),
      'Private quote account changed. Get a new quote.'
    ]
  ]) {
    expect(() =>
      assertNearPrivateQuoteRoute(quote, quoteAccount, purpose, scope, rejectPublic)
    ).toThrow(message)
  }
  expect(() =>
    assertNearPrivateQuoteRoute(
      request('near', 'wrap.near', MAIN),
      quoteAccount,
      'public-private-send',
      { walletId: 'wallet', accountId: 'other' },
      rejectPublic
    )
  ).toThrow('Private quote account changed. Get a new quote.')
  expect(() =>
    assertNearPrivateQuoteRoute(
      request('near', 'wrap.near', MAIN),
      null,
      'public-private-send',
      scope,
      rejectPublic
    )
  ).toThrow('Private quote account changed. Get a new quote.')
  expect(publicRouteCalled).toBe(false)
})

test('flag-off and testnet expose no NEAR Move', () => {
  const funded = account()
  expect(nearIncognitoMoveExposed('mainnet', [])).toBe(false)
  expect(nearIncognitoMoveExposed('testnet', ['chain.near'])).toBe(false)
  expect(nearIncognitoMoveExposed('mainnet', ['chain.near'])).toBe(true)
  expect(getNearMoveChainIds({ account: funded, mainnet: true, enabledFlags: [] })).toEqual([])
  expect(
    getNearMoveChainIds({ account: funded, mainnet: false, enabledFlags: ['chain.near'] })
  ).toEqual([])
  expect(
    getNearMoveChainIds({ account: funded, mainnet: true, enabledFlags: ['chain.near'] })
  ).toEqual(['near:mainnet'])
  expect(
    getNearMoveChainIds({ account: null, mainnet: true, enabledFlags: ['chain.near'] })
  ).toEqual([])
})

test('EVM cluster selection is unchanged', () => {
  expect(
    selectBalanceTransferMethod({
      family: 'evm',
      method: 'cluster',
      clusterUnavailable: true,
      directUnavailable: false,
      clusterQuoted: false,
      directQuoted: true
    })
  ).toBe('directly')
  expect(
    selectBalanceTransferMethod({
      family: 'evm',
      method: 'directly',
      clusterUnavailable: false,
      directUnavailable: true,
      clusterQuoted: true,
      directQuoted: false
    })
  ).toBe('cluster')
  expect(
    selectBalanceTransferMethod({
      family: 'evm',
      method: 'cluster',
      clusterUnavailable: false,
      directUnavailable: false,
      clusterQuoted: true,
      directQuoted: true
    })
  ).toBe('cluster')
  expect(
    selectBalanceTransferMethod({
      family: 'near',
      method: 'directly',
      clusterUnavailable: false,
      directUnavailable: true,
      clusterQuoted: true,
      directQuoted: false
    })
  ).toBe('directly')
})

test('private NEAR moves bind the signer index and enforce the imported key restriction', () => {
  const resolved = resolveNearIncognitoMove({
    ...clusterInput({ from: 'private', to: 'public', accountIndex: 4 }),
    method: 'directly'
  })
  expect(resolved.ok).toBe(true)
  if (!resolved.ok) return
  expect(resolved.signingKind).toBe('pea-near-transaction')
  expect(resolved.accountIndex).toBe(4)
  expect(resolved.executionMode).toBe('private')
  const imported = resolveNearIncognitoMove({
    ...clusterInput({
      from: 'private',
      to: 'public',
      accountIndex: 2,
      walletSource: { kind: 'private-key', chainFamily: 'near', accountIndex: 2 }
    }),
    method: 'directly'
  })
  expect(imported.ok).toBe(false)
  if (!imported.ok) expect(imported.method).toBe('directly')
})

test('Ledger NEAR Incognito withdraw accepts a catalog hardware source only on development', () => {
  const catalogSource = {
    kind: 'hardware',
    hardware: {
      vendor: 'ledger',
      firmwareProfile: 'ledger',
      capabilities: ['evm', 'near']
    }
  }
  const previousChannel = globalThis.__BUILD_CHANNEL__
  try {
    globalThis.__BUILD_CHANNEL__ = 'development'
    const allowed = resolveNearIncognitoMove({
      ...clusterInput({
        from: 'private',
        to: 'public',
        walletSource: catalogSource
      }),
      method: 'directly'
    })
    expect(allowed.ok).toBe(true)
    if (allowed.ok) expect(allowed.signingKind).toBe('pea-near-transaction')

    const stripped = resolveNearIncognitoMove({
      ...clusterInput({
        from: 'private',
        to: 'public',
        walletSource: { kind: 'hardware' }
      }),
      method: 'directly'
    })
    expect(stripped.ok).toBe(false)
    if (!stripped.ok) expect(stripped.error).toBe(NEAR_MOVE_CANNOT_SIGN)

    globalThis.__BUILD_CHANNEL__ = 'production'
    const production = resolveNearIncognitoMove({
      ...clusterInput({
        from: 'private',
        to: 'public',
        walletSource: catalogSource
      }),
      method: 'directly'
    })
    expect(production.ok).toBe(false)
    if (!production.ok) expect(production.error).toBe(NEAR_MOVE_CANNOT_SIGN)
  } finally {
    if (previousChannel === undefined) delete globalThis.__BUILD_CHANNEL__
    else globalThis.__BUILD_CHANNEL__ = previousChannel
  }
})

test('direct quotes keep native NEAR and wNEAR distinct from other NEP-141 assets', () => {
  expect(
    nearDirectQuoteAsset({
      id: NEAR_MAINNET_NATIVE_ASSET_ID,
      chainId: 'near:mainnet',
      kind: 'native'
    })
  ).toEqual({
    protocolAssetId: NEAR_WRAPPED_PROTOCOL_ASSET_ID,
    address: 'wrap.near',
    native: true
  })
  expect(
    nearDirectQuoteAsset({
      id: NEAR_MAINNET_WRAPPED_ASSET_ID,
      chainId: 'near:mainnet',
      kind: 'token',
      reference: 'wrap.near'
    })
  ).toEqual({
    protocolAssetId: NEAR_WRAPPED_PROTOCOL_ASSET_ID,
    address: 'wrap.near',
    native: false
  })
  expect(
    nearDirectQuoteAsset({
      id: 'near:mainnet/nep141:other.near',
      chainId: 'near:mainnet',
      kind: 'token',
      reference: 'wrap.near'
    })
  ).toBeNull()
  expect(
    nearDirectQuoteAsset({
      id: 'near:mainnet/nep141:usdt.tether-token.near',
      chainId: 'near:mainnet',
      kind: 'token',
      reference: 'usdt.tether-token.near'
    })
  ).toEqual({
    protocolAssetId: 'nep141:usdt.tether-token.near',
    address: 'usdt.tether-token.near',
    native: false
  })
  expect(
    nearDirectQuoteAsset({
      id: 'near:mainnet/nep141:zec.omft.near',
      chainId: 'near:mainnet',
      kind: 'token',
      reference: 'zec.omft.near'
    })
  ).toBeNull()
  expect(
    nearDirectQuoteAsset({
      id: 'near:mainnet/nep141:zec.omft.near',
      chainId: 'near:mainnet',
      kind: 'token',
      reference: 'zec.omft.near',
      catalogProtocolAssetId: 'nep141:zec.omft.near'
    })
  ).toBeNull()
  expect(
    nearDirectQuoteAsset({
      id: 'near:mainnet/nep141:zec.omft.near',
      chainId: 'near:mainnet',
      kind: 'token',
      reference: 'zec.omft.near',
      catalogProtocolAssetId: '1cs_v1:near:nep141:zec.omft.near'
    })
  ).toEqual({
    protocolAssetId: '1cs_v1:near:nep141:zec.omft.near',
    address: '1cs_v1:near:nep141:zec.omft.near',
    native: false
  })
  expect(
    isNearWrappedProtocolAsset(NEAR_MAINNET_WRAPPED_ASSET_ID, NEAR_WRAPPED_PROTOCOL_ASSET_ID)
  ).toBe(true)
  expect(
    isNearWrappedProtocolAsset(NEAR_MAINNET_NATIVE_ASSET_ID, NEAR_WRAPPED_PROTOCOL_ASSET_ID)
  ).toBe(false)
})

test('direct catalog selection prefers the native flag that matches the quote', () => {
  const wrapped = {
    assetId: NEAR_WRAPPED_PROTOCOL_ASSET_ID,
    rheaAddress: 'wrap.near',
    rheaChainId: 'near',
    isNative: false,
    symbol: 'wNEAR'
  }
  const native = {
    assetId: NEAR_WRAPPED_PROTOCOL_ASSET_ID,
    rheaAddress: 'wrap.near',
    rheaChainId: 'near',
    isNative: true,
    symbol: 'NEAR'
  }
  const quote = nativeFlag => ({
    protocolAssetId: NEAR_WRAPPED_PROTOCOL_ASSET_ID,
    address: 'wrap.near',
    native: nativeFlag
  })
  expect(nearDirectCatalogToken([wrapped, native], quote(true))).toBe(native)
  expect(nearDirectCatalogToken([native, wrapped], quote(false))).toBe(wrapped)
  expect(nearDirectCatalogToken([wrapped], quote(true))).toBe(wrapped)
  const unlabeled = [
    { assetId: NEAR_WRAPPED_PROTOCOL_ASSET_ID, rheaAddress: 'wrap.near', rheaChainId: 'near' },
    {
      assetId: NEAR_WRAPPED_PROTOCOL_ASSET_ID,
      rheaAddress: 'wrap.near',
      rheaChainId: 'near',
      symbol: 'second'
    }
  ]
  expect(nearDirectCatalogToken(unlabeled, quote(false))).toBe(unlabeled[0])
})

test('cluster mapping accepts on-chain wNEAR and rejects native NEAR and USDT', () => {
  const tokens = [
    {
      assetId: NEAR_WRAPPED_PROTOCOL_ASSET_ID,
      blockchain: 'near',
      decimals: 24,
      symbol: 'wNEAR'
    }
  ]
  expect(
    nearWrappedClusterAsset(
      { id: NEAR_MAINNET_WRAPPED_ASSET_ID, chainId: 'near:mainnet', decimals: 24 },
      tokens
    )
  ).toEqual({
    assetId: NEAR_MAINNET_WRAPPED_ASSET_ID,
    chainId: 'near:mainnet',
    protocolAssetId: NEAR_WRAPPED_PROTOCOL_ASSET_ID,
    blockchain: 'near'
  })
  expect(
    nearWrappedClusterAsset(
      { id: NEAR_MAINNET_NATIVE_ASSET_ID, chainId: 'near:mainnet', decimals: 24 },
      tokens
    )
  ).toBeNull()
  expect(
    nearWrappedClusterAsset(
      {
        id: 'near:mainnet/nep141:usdt.tether-token.near',
        chainId: 'near:mainnet',
        decimals: 6
      },
      tokens
    )
  ).toBeNull()
  expect(
    nearWrappedClusterAsset(
      { id: NEAR_MAINNET_WRAPPED_ASSET_ID, chainId: 'near:mainnet', decimals: 24 },
      [{ ...tokens[0], symbol: 'wNEAR (DEPRECATED)' }]
    )
  ).toBeNull()
})

test('binds a NEAR Incognito cross-chain quote to the account and asset group', () => {
  const evmPea = `0x${'1'.repeat(40)}`
  const evmPublic = `0x${'2'.repeat(40)}`
  const ethereumUsdt = '0xdac17f958d2ee523a2206206994597c13d831ec7'
  const nearUsdt = 'usdt.tether-token.near'
  const bnbNear = '0x1fa4a73a3f0133f0025378af00236f3abdee5d63'
  const account = {
    walletId: 'wallet',
    accountId: 'account',
    accountIndex: 0,
    walletSource: { kind: 'software' },
    networks: [
      {
        chainId: 'near:mainnet',
        privateExecutionAddress: PEA,
        addresses: [{ value: MAIN }]
      },
      {
        chainId: 'eip155:1',
        privateExecutionAddress: evmPea,
        addresses: [{ value: evmPublic }]
      },
      {
        chainId: 'eip155:56',
        privateExecutionAddress: evmPea,
        addresses: [{ value: evmPublic }]
      }
    ]
  }
  const scope = { walletId: 'wallet', accountId: 'account' }
  const token = (chain, address, isNative = false) => ({ chain, address, isNative })
  const deposit = {
    fromChain: 'near',
    toChain: '1',
    tokenIn: token('near', nearUsdt),
    tokenOut: token('1', ethereumUsdt),
    sender: MAIN,
    recipient: evmPea,
    confidentiality: 'basic'
  }
  const withdraw = {
    fromChain: 'near',
    toChain: '56',
    tokenIn: token('near', 'wrap.near', true),
    tokenOut: token('56', bnbNear),
    sender: PEA,
    recipient: evmPublic,
    confidentiality: 'basic'
  }
  const rejectPublic = () => {
    throw new Error('public route')
  }
  expect(() =>
    assertNearPrivateQuoteRoute(
      deposit,
      account,
      'public-private-move',
      scope,
      rejectPublic,
      getPrivateWithdrawAsset
    )
  ).not.toThrow()
  expect(() =>
    assertNearPrivateQuoteRoute(
      withdraw,
      account,
      'private-cross-chain-withdraw',
      scope,
      rejectPublic,
      getPrivateWithdrawAsset
    )
  ).not.toThrow()
  expect(() =>
    assertNearPrivateQuoteRoute(
      {
        fromChain: 'near',
        toChain: 'near',
        tokenIn: token('near', nearUsdt),
        tokenOut: token('near', 'wrap.near'),
        sender: MAIN,
        recipient: PEA,
        confidentiality: 'basic'
      },
      account,
      'public-private-move',
      scope,
      rejectPublic,
      getPrivateWithdrawAsset
    )
  ).toThrow('NEAR Move is unavailable.')
  expect(() =>
    assertNearPrivateQuoteRoute(
      { ...deposit, sender: PEA },
      account,
      'public-private-move',
      scope,
      rejectPublic,
      getPrivateWithdrawAsset
    )
  ).toThrow('Private quote account changed. Get a new quote.')
  expect(() =>
    assertNearPrivateQuoteRoute(
      { ...deposit, tokenOut: token('1', bnbNear) },
      account,
      'public-private-move',
      scope,
      rejectPublic,
      getPrivateWithdrawAsset
    )
  ).toThrow('NEAR Move is unavailable.')
  expect(() =>
    assertNearPrivateQuoteRoute(
      { ...withdraw, recipient: evmPea },
      account,
      'private-cross-chain-withdraw',
      scope,
      rejectPublic,
      getPrivateWithdrawAsset
    )
  ).toThrow('Private quote account changed. Get a new quote.')
  const evmWithdraw = {
    fromChain: '56',
    toChain: 'near',
    tokenIn: token('56', bnbNear),
    tokenOut: token('near', 'wrap.near', true),
    sender: evmPea,
    recipient: MAIN,
    confidentiality: 'basic'
  }
  expect(() =>
    assertPrivateQuoteRoute(evmWithdraw, account, 'private-cross-chain-withdraw', scope)
  ).not.toThrow()
  expect(() =>
    assertPrivateQuoteRoute(
      { ...evmWithdraw, recipient: PEA },
      account,
      'private-cross-chain-withdraw',
      scope
    )
  ).toThrow('Cross-chain Withdraw must stay in this Account and asset.')
  expect(() =>
    assertPrivateQuoteRoute(
      { ...evmWithdraw, recipient: 'Alice.near' },
      account,
      'private-cross-chain-withdraw',
      scope
    )
  ).toThrow('Cross-chain Withdraw must stay in this Account and asset.')
  const evmDeposit = {
    fromChain: '1',
    toChain: 'near',
    tokenIn: token('1', ethereumUsdt),
    tokenOut: token('near', nearUsdt),
    sender: evmPublic,
    recipient: PEA,
    confidentiality: 'basic'
  }
  expect(() =>
    assertPrivateQuoteRoute(evmDeposit, account, 'public-private-move', scope)
  ).not.toThrow()
  expect(() =>
    assertPrivateQuoteRoute(
      { ...evmDeposit, tokenOut: token('near', 'wrap.near', true) },
      account,
      'public-private-move',
      scope
    )
  ).toThrow('Confidential funding must stay in this Account.')
})

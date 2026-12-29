import { test } from 'node:test'
import { expect } from '@playwright/test'

import { BackgroundMultichainSessionDAppHandler } from '../../../src/background/dapp/multichain-session-dapp-handler.ts'
import { selectDAppSessionAccounts } from '../../../src/background/dapp/dapp-session-accounts.ts'
import {
  BITCOIN_SESSION_METHODS,
  createDAppSessionScope,
  EVM_SESSION_METHODS,
  NEAR_SESSION_METHODS,
  ZCASH_SESSION_METHODS
} from '../../../src/background/dapp/dapp-session-capabilities.ts'
import { DAppManager } from '../../../src/core/dapp/dapp-manager.ts'
import { resolveDappAccess } from '../../../src/core/dapp/access-policy.ts'
import { getBitcoinChainId, getZcashChainId } from '../../../src/core/chains/registry/index.ts'

const ethereum = 'eip155:1'
const custom = 'eip155:4663'
const reference = { walletId: 'wallet-1', accountId: 'account-1' }
const address = '0x1111111111111111111111111111111111111111'

function proposal(scope = { chainId: ethereum, chainName: 'Ethereum', iconChain: 'eth' }) {
  return {
    ...scope,
    accounts: [
      {
        id: 'account-1',
        label: 'Account 1',
        address,
        reference,
        required: true
      }
    ],
    preselectedIds: ['account-1'],
    activeReference: reference,
    activeAddress: address
  }
}

function createHandler({
  selectedIds,
  selectScopes = choices =>
    selectedIds
      ? { evm: selectedIds }
      : Object.fromEntries(choices.map(choice => [choice.chainId, choice.preselectedIds])),
  prepareProposal = proposal,
  manager,
  readFirstPartySnapshot,
  readTokenList,
  openTokenManager,
  openNetworkManager,
  readZcashAccounts = async () => [],
  executionAccounts = [address],
  near = null,
  nearScope
} = {}) {
  let stored = null
  const approvals = []
  const events = []
  const invocations = []
  const bindScope = (family, scope, methods, accountHandler, getActiveChainId) =>
    createDAppSessionScope(
      {
        family,
        ...scope,
        methods,
        getActiveChainId,
        invoke: async (...args) => {
          invocations.push([family, ...args])
          return 'invoked'
        }
      },
      {
        prepareSessionAccountSelection: async (_origin, identity) => proposal(identity),
        resolveSessionAccountSelection: async (value, ids) => selectDAppSessionAccounts(value, ids),
        getSessionAccounts: async () => [],
        ...accountHandler
      },
      { revalidateAllSelections: family === 'zcash' }
    )
  const handler = new BackgroundMultichainSessionDAppHandler({
    readTokenList,
    openTokenManager,
    openNetworkManager,
    ...(readFirstPartySnapshot === undefined ? {} : { readFirstPartySnapshot }),
    scopes: [
      bindScope(
        'zcash',
        { chainId: getZcashChainId('mainnet'), chainName: 'Zcash', iconChain: 'zec' },
        ZCASH_SESSION_METHODS,
        {
          getSessionAccountAddresses: async () => ({
            transparent: 't-other',
            shielded: 'other-address',
            bonsai: 'pq-other'
          }),
          getSessionAccounts: readZcashAccounts
        }
      ),
      ...[ethereum, custom].map(chainId =>
        bindScope(
          'evm',
          { chainId, chainName: 'Ethereum', iconChain: 'eth' },
          EVM_SESSION_METHODS,
          {
            prepareSessionAccountSelection: async (_origin, scope) => prepareProposal(scope),
            getSessionAccounts: async () => executionAccounts
          },
          () => ethereum
        )
      ),
      bindScope(
        'bitcoin',
        {
          chainId: getBitcoinChainId('mainnet'),
          chainName: 'Bitcoin',
          iconChain: 'btc'
        },
        BITCOIN_SESSION_METHODS
      ),
      ...(near && nearScope ? [bindScope('near', nearScope, NEAR_SESSION_METHODS, near)] : [])
    ],
    manager: manager ?? {
      canAutoConnectSession: async () => false,
      getAllConnections: async () => [],
      getAuthorizationRevision: async () => 4,
      getCaip25Session: async () => stored,
      getChainAuthorization: async (_origin, chainId) =>
        stored?.scopes.some(scope => scope.chainId === chainId)
          ? { accounts: [reference], binding: reference, chainId }
          : null,
      setCaip25Session: async (_origin, _tab, authorizations, session, _zcash, revision) => {
        expect(revision).toBe(4)
        expect(authorizations).toEqual(
          session.scopes.map(scope => ({
            chainId: scope.chainId,
            accounts: [reference],
            binding: reference
          }))
        )
        stored = session
      }
    },
    approval: {
      requestExternalApproval: async (_origin, action, data) => {
        approvals.push({ action, data })
        return {
          approved: true,
          requestId: 'approval-1',
          selectedScopes: selectScopes(data.scopes)
        }
      },
      broadcastProviderEvent: async (...args) => {
        events.push(args)
      },
      cancelPendingApprovals: () => 0,
      revokeAllPermissions: async () => {
        stored = null
      }
    }
  })
  return {
    handler,
    approvals,
    events,
    invocations,
    getStored: () => stored,
    setStored: value => {
      stored = value
    }
  }
}

test('token metadata and wallet managers require the current authorized account and reject context changes', async () => {
  const initialSnapshot = {
    identity: 'one',
    activeReference: reference,
    canManageNetworks: true,
    executionMode: 'main',
    accounts: { [ethereum]: [{ reference, address, label: 'Account 1' }] }
  }
  let snapshot = initialSnapshot
  let reads = 0
  let opens = 0
  const networkOpens = []
  let changeDuringRead = false
  const metadata = [
    {
      assetId: 'eip155:1/slip44:60',
      chainId: ethereum,
      contractAddress: null,
      symbol: 'ETH',
      decimals: 18,
      enabled: true
    }
  ]
  const { handler } = createHandler({
    readFirstPartySnapshot: async () => snapshot,
    readTokenList: async scope => {
      reads++
      expect(scope).toEqual({
        keyDomainId: reference.walletId,
        accountId: reference.accountId,
        chainIds: [ethereum]
      })
      if (changeDuringRead) snapshot = { ...snapshot, identity: 'changed' }
      return metadata
    },
    openTokenManager: async () => {
      opens++
    },
    openNetworkManager: async (account, windowId) => {
      networkOpens.push({ account, windowId })
    }
  })
  const origin = 'https://dapp.example'
  const networkRequest = { method: 'wallet_openNetworkManager' }
  for (const method of ['wallet_getTokenList', 'wallet_openTokenManager', networkRequest.method]) {
    await expect(handler.request({ method }, origin, {})).rejects.toMatchObject({ code: 4100 })
  }
  expect(reads).toBe(0)
  expect(opens).toBe(0)
  await handler.request(
    {
      method: 'wallet_createSession',
      params: { scopes: { [ethereum]: { methods: ['eth_accounts'], notifications: [] } } }
    },
    origin,
    {}
  )
  await expect(handler.request({ method: 'wallet_getTokenList' }, origin, {})).resolves.toEqual(
    metadata
  )
  await expect(
    handler.request({ method: 'wallet_openTokenManager' }, origin, {})
  ).resolves.toBeNull()
  expect(opens).toBe(1)
  await expect(
    handler.request({ ...networkRequest, params: { accountId: 'other' } }, origin, {})
  ).rejects.toMatchObject({ code: -32602 })
  await expect(handler.request(networkRequest, origin, { windowId: 7 })).resolves.toBeNull()
  snapshot = { ...initialSnapshot, canManageNetworks: false }
  await expect(handler.request(networkRequest, origin, {})).rejects.toMatchObject({ code: 4200 })
  snapshot = { ...initialSnapshot, activeReference: { walletId: 'other', accountId: 'other' } }
  await expect(handler.request(networkRequest, origin, {})).rejects.toMatchObject({ code: 4100 })
  expect(networkOpens).toEqual([{ account: reference, windowId: 7 }])
  await expect(
    handler.request({ method: 'wallet_getTokenList' }, origin, {})
  ).rejects.toMatchObject({ code: 4100 })
  expect(reads).toBe(1)
  snapshot = initialSnapshot
  changeDuringRead = true
  await expect(
    handler.request({ method: 'wallet_getTokenList' }, origin, {})
  ).rejects.toMatchObject({ code: 4100 })
})

test('token list includes a NEAR grant that stores its accounts on the chain authorization', async () => {
  const nearChain = 'near:mainnet'
  const nearAddress = 'alice.near'
  const nearProposal = {
    chainId: nearChain,
    chainName: 'NEAR',
    iconChain: 'near',
    accounts: [
      {
        id: 'account-1',
        label: 'Account 1',
        address: nearAddress,
        reference,
        required: true
      }
    ],
    preselectedIds: ['account-1'],
    activeReference: reference,
    activeAddress: nearAddress
  }
  const scopes = []
  const { handler, getStored, setStored } = createHandler({
    readFirstPartySnapshot: async () => ({
      identity: 'one',
      activeReference: reference,
      executionMode: 'main',
      accounts: {
        [ethereum]: [{ reference, address, label: 'Account 1' }],
        [nearChain]: [{ reference, address: nearAddress, label: 'Account 1' }]
      }
    }),
    near: {
      prepareSessionAccountSelection: async () => nearProposal,
      resolveSessionAccountSelection: async (value, ids) => selectDAppSessionAccounts(value, ids),
      getSessionAccounts: async () => [nearAddress]
    },
    nearScope: { chainId: nearChain, chainName: 'NEAR', iconChain: 'near' },
    readTokenList: async scope => {
      scopes.push(scope.chainIds)
      return []
    }
  })
  const origin = 'https://dapp.example'
  await handler.request(
    {
      method: 'wallet_createSession',
      params: {
        scopes: {
          [ethereum]: { methods: ['eth_accounts'], notifications: [] },
          [nearChain]: { methods: ['getAccounts'], notifications: [] }
        }
      }
    },
    origin,
    {}
  )
  const storedNear = getStored().scopes.find(scope => scope.chainId === nearChain)
  expect(storedNear.accounts).toBeUndefined()
  await handler.request({ method: 'wallet_getTokenList' }, origin, {})
  expect(scopes[0]).toEqual([ethereum, nearChain])

  const granted = getStored()
  setStored({
    ...granted,
    scopes: granted.scopes.map(scope =>
      scope.chainId === ethereum ? { ...scope, accounts: [] } : scope
    )
  })
  await handler.request({ method: 'wallet_getTokenList' }, origin, {})
  expect(scopes[1]).toEqual([nearChain])
})

test('creates one shared EVM approval while preserving atomic chain scopes and methods', async () => {
  const { handler, approvals, events, invocations, getStored } = createHandler()

  const session = await handler.request(
    {
      method: 'wallet_createSession',
      params: {
        scopes: {
          [ethereum]: {
            methods: ['eth_accounts'],
            notifications: ['wallet_sessionChanged']
          },
          [custom]: {
            methods: ['eth_accounts'],
            notifications: []
          }
        }
      }
    },
    'https://dapp.example',
    {
      title: 'Example',
      favIconUrl: 'https://dapp.example/icon.png',
      pageUrl: 'https://dapp.example/swap'
    }
  )

  expect(approvals).toHaveLength(1)
  expect(approvals[0].data.favicon).toBe('https://dapp.example/icon.png')
  expect(approvals[0].data.faviconPageUrl).toBe('https://dapp.example/swap')
  expect(approvals[0].data.scopes).toHaveLength(1)
  expect(approvals[0].data.scopes[0]).toMatchObject({ chainId: 'evm', chainName: 'EVM' })
  expect(approvals[0].data.scopes[0].accounts[0].accountKey).toBe(
    JSON.stringify([reference.walletId, reference.accountId])
  )
  expect(approvals[0].data.scopes[0].networks.map(network => network.chainId)).toEqual([
    ethereum,
    custom
  ])
  expect(session.scopes[ethereum].accounts).toEqual([`${ethereum}:${address}`])
  expect(session.scopes[custom].accounts).toEqual([`${custom}:${address}`])
  expect(getStored().scopes.map(scope => scope.accounts)).toEqual([[reference], [reference]])
  expect(events.at(-1).slice(0, 3)).toEqual([
    'https://dapp.example',
    'multichain',
    'wallet_sessionChanged'
  ])

  await expect(
    handler.request(
      {
        method: 'wallet_invokeMethod',
        params: { scope: ethereum, request: { method: 'eth_accounts' } }
      },
      'https://dapp.example',
      {}
    )
  ).resolves.toBe('invoked')
  expect(invocations).toHaveLength(1)
  expect(invocations[0][4]).toBe(ethereum)

  await expect(
    handler.request(
      {
        method: 'wallet_invokeMethod',
        params: { scope: custom, request: { method: 'eth_accounts' } }
      },
      'https://dapp.example',
      {}
    )
  ).rejects.toMatchObject({ code: 4901 })
  expect(invocations).toHaveLength(1)

  await expect(
    handler.request(
      {
        method: 'wallet_invokeMethod',
        params: { scope: ethereum, request: { method: 'eth_sendTransaction', params: [] } }
      },
      'https://dapp.example',
      {}
    )
  ).rejects.toMatchObject({ code: 4100 })

  await expect(
    handler.request(
      {
        method: 'wallet_invokeMethod',
        params: { scope: 'eip155:999', request: { method: 'eth_accounts' } }
      },
      'https://dapp.example',
      {}
    )
  ).rejects.toMatchObject({ code: 4100 })
})

test('multichain Connect omits networks unavailable across wallet accounts', async () => {
  const zcash = 'bip122:00040fe8ec8471911baa1db1266ea15d'
  const bitcoin = 'bip122:000000000019d6689c085ae165831e93'
  const { handler, approvals, getStored } = createHandler({
    selectScopes: choices => ({ evm: choices[0].preselectedIds }),
    readFirstPartySnapshot: async () => ({
      identity: 'evm-only',
      executionMode: 'main',
      activeReference: reference,
      accounts: { [ethereum]: [{ reference, address, label: 'Current wallet' }] }
    })
  })
  const origin = 'https://dapp.example'
  const request = scopes =>
    handler.request({ method: 'wallet_createSession', params: { scopes } }, origin, {})
  const session = await request({
    [zcash]: { methods: ['zcash_getAccounts'], notifications: [] },
    [ethereum]: { methods: ['eth_accounts'], notifications: [] },
    [custom]: { methods: ['eth_accounts'], notifications: [] },
    [bitcoin]: { methods: ['getAccounts'], notifications: [] },
    'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp': { methods: ['getAccounts'], notifications: [] },
    'near:mainnet': { methods: ['getAccounts'], notifications: [] }
  })
  expect(Object.keys(session.scopes)).toEqual([ethereum])
  expect(getStored().scopes.map(scope => scope.chainId)).toEqual([ethereum])
  expect(approvals).toHaveLength(1)
  expect(approvals[0].data.scopes.map(scope => scope.chainId)).toEqual(['evm'])
  await expect(
    handler.request(
      {
        method: 'wallet_invokeMethod',
        params: { scope: zcash, request: { method: 'zcash_getAccounts' } }
      },
      origin,
      {}
    )
  ).rejects.toMatchObject({ code: 4100 })
  await expect(
    request({ [zcash]: { methods: ['zcash_getAccounts'], notifications: [] } })
  ).rejects.toMatchObject({ code: 5100 })
  await expect(
    request({ [ethereum]: { methods: ['zcash_getAccounts'], notifications: [] } })
  ).rejects.toMatchObject({ code: 5101 })
  expect(approvals).toHaveLength(1)
  expect(getStored().scopes.map(scope => scope.chainId)).toEqual([ethereum])
})

test('multichain Connect offers other wallets without granting an unchecked or stale scope', async () => {
  const zcash = 'bip122:00040fe8ec8471911baa1db1266ea15d'
  const origin = 'https://dapp.example'
  const scopes = {
    [zcash]: { methods: ['zcash_getAccounts'], notifications: [] },
    [ethereum]: { methods: ['eth_accounts'], notifications: [] }
  }
  for (const activeChain of [zcash, ethereum]) {
    const inactiveChain = activeChain === zcash ? ethereum : zcash
    const other = { walletId: 'wallet-2', accountId: 'account-2' }
    let snapshot = {
      identity: 'active-generation',
      activeReference: reference,
      executionMode: 'main',
      accounts: {
        [activeChain]: [{ reference, address, label: 'Current wallet' }],
        [inactiveChain]: [{ reference: other, address: 'other-address', label: 'Other wallet' }]
      }
    }
    let mode = 'current-only'
    let written
    const { handler } = createHandler({
      readFirstPartySnapshot: async () => snapshot,
      executionAccounts: activeChain === ethereum ? [address] : [],
      manager: {
        getAuthorizationRevision: async () => 1,
        getCaip25Session: async () => written?.session ?? null,
        getChainAuthorization: async (_origin, chainId) =>
          written?.authorizations.find(item => item.chainId === chainId),
        setCaip25Session: async (_origin, _tab, authorizations, session) => {
          written = { authorizations, session }
        }
      },
      selectScopes: choices => {
        const scopeKey = chainId => (chainId === ethereum ? 'evm' : chainId)
        expect(choices.map(choice => choice.chainId)).toEqual([
          scopeKey(activeChain),
          scopeKey(inactiveChain)
        ])
        const [current, optional] = choices
        expect(optional.preselectedIds).toEqual([])
        expect(optional.accounts).toMatchObject([{ required: false, label: 'Other wallet' }])
        if (inactiveChain === zcash) expect(optional.accounts[0].addresses.bonsai).toBe('pq-other')
        if (mode === 'changed') snapshot = { ...snapshot, identity: 'changed-generation' }
        return {
          [current.chainId]: current.preselectedIds,
          [optional.chainId]: mode === 'current-only' ? [] : [optional.accounts[0].id]
        }
      }
    })
    const connect = () =>
      handler.request({ method: 'wallet_createSession', params: { scopes } }, origin, {})
    expect(Object.keys((await connect()).scopes)).toEqual([activeChain])
    const first = written
    mode = 'changed'
    await expect(connect()).rejects.toMatchObject({ code: 4100 })
    expect(written).toBe(first)
    mode = 'all'
    const result = await connect()
    expect(Object.keys(result.scopes)).toEqual([activeChain, inactiveChain])
    expect(written.authorizations[1]).toMatchObject({
      chainId: inactiveChain,
      accounts: [other],
      binding: other
    })
    if (inactiveChain === ethereum) {
      expect(result.scopes[ethereum].accounts).toEqual([`${ethereum}:other-address`])
    }
  }
})

test('shared EVM selection cannot widen a scope with a narrower account request', async () => {
  const otherAddress = '0x2222222222222222222222222222222222222222'
  const { handler, approvals, getStored } = createHandler({
    selectedIds: ['account-1', 'account-2'],
    prepareProposal: scope => ({
      ...proposal(scope),
      accounts: [
        ...proposal(scope).accounts,
        {
          id: 'account-2',
          label: 'Account 2',
          address: otherAddress,
          reference: { walletId: 'wallet-2', accountId: 'account-2' },
          required: false
        }
      ]
    })
  })
  await expect(
    handler.request(
      {
        method: 'wallet_createSession',
        params: {
          scopes: {
            [ethereum]: { methods: ['eth_accounts'], notifications: [] },
            [custom]: {
              accounts: [`${custom}:${address}`],
              methods: ['eth_accounts'],
              notifications: []
            }
          }
        }
      },
      'https://dapp.example',
      {}
    )
  ).rejects.toMatchObject({ code: 4100 })
  expect(approvals[0].data.scopes[0].accounts.map(account => account.id)).toEqual(['account-1'])
  expect(getStored()).toBeNull()
})

const near = 'near:mainnet'
const nearPublicAddress = 'alice.near'
const nearIncognitoAddress = 'b'.repeat(64)

function firstPartyFixture({
  executionAccounts,
  executionMode = 'main',
  nearExecutionAccounts,
  includeNear = false
} = {}) {
  const values = new Map()
  let writes = 0
  const manager = new DAppManager({
    get: async keys =>
      Object.fromEntries((Array.isArray(keys) ? keys : [keys]).map(key => [key, values.get(key)])),
    set: async entries => {
      writes++
      for (const [key, value] of Object.entries(entries)) values.set(key, value)
    }
  })
  const other = { walletId: 'wallet-2', accountId: 'account-2' }
  const zcash = 'bip122:00040fe8ec8471911baa1db1266ea15d'
  const bitcoin = 'bip122:000000000019d6689c085ae165831e93'
  const state = {
    zcashAddresses: ['u1publicfixture'],
    snapshot: {
      identity: 'unlocked-generation-1',
      executionMode,
      activeReference: reference,
      accounts: {
        [ethereum]: [{ reference, address }],
        [custom]: [{ reference, address }],
        [zcash]: [{ reference: other, address: 'u1publicfixture' }],
        [bitcoin]: [{ reference: other, address: 'bc1publicfixture' }],
        ...(includeNear ? { [near]: [{ reference, address: nearPublicAddress }] } : {})
      }
    }
  }
  const options = {
    manager,
    readFirstPartySnapshot: async () => state.snapshot,
    readZcashAccounts: async () => state.zcashAddresses,
    ...(executionAccounts === undefined ? {} : { executionAccounts }),
    ...(includeNear
      ? {
          near: {
            prepareSessionAccountSelection: async () => ({
              chainId: near,
              chainName: 'NEAR',
              iconChain: 'near',
              accounts: [
                {
                  id: 'account-1',
                  label: 'Account 1',
                  address: nearExecutionAccounts?.[0] ?? nearPublicAddress,
                  reference,
                  required: true
                }
              ],
              preselectedIds: ['account-1'],
              activeReference: reference,
              activeAddress: nearExecutionAccounts?.[0] ?? nearPublicAddress
            }),
            resolveSessionAccountSelection: async (value, ids) =>
              selectDAppSessionAccounts(value, ids),
            getSessionAccounts: async () => nearExecutionAccounts ?? [nearPublicAddress]
          },
          nearScope: { chainId: near, chainName: 'NEAR', iconChain: 'near' }
        }
      : {})
  }
  return {
    ...createHandler(options),
    manager,
    state,
    other,
    zcash,
    bitcoin,
    createAgain: () => createHandler(options).handler,
    getWrites: () => writes
  }
}

test('first-party session reads connect every enabled network and synchronize account changes', async context => {
  globalThis.__PR_APP_ORIGIN__ = 'https://preview.example'
  context.after(() => Reflect.deleteProperty(globalThis, '__PR_APP_ORIGIN__'))
  for (const origin of ['https://app.zknoir.com', globalThis.__PR_APP_ORIGIN__]) {
    const { handler, manager, state, other, zcash, bitcoin, approvals, getWrites, createAgain } =
      firstPartyFixture()
    const top = { access: resolveDappAccess(origin) }
    const frame = { access: resolveDappAccess(origin, origin) }
    const read = () => handler.request({ method: 'wallet_getSession' }, origin, top)
    expect(await handler.request({ method: 'wallet_getSession' }, origin, frame)).toBeNull()
    await handler.notifySessionChanged(origin, { request: frame })
    expect(getWrites()).toBe(0)
    const [session, concurrent] = await Promise.all([read(), read()])
    expect(concurrent).toEqual(session)
    expect(Object.keys(session.scopes)).toEqual([zcash, ethereum, custom, bitcoin])
    expect(session.scopes[zcash].accounts).toEqual([`${zcash}:u1publicfixture`])
    expect((await manager.getChainAuthorization(origin, bitcoin)).accounts).toEqual([other])
    expect(approvals).toHaveLength(0)
    const writes = getWrites()
    await read()
    expect(getWrites()).toBe(writes)

    state.snapshot = {
      ...state.snapshot,
      identity: 'unlocked-generation-2',
      accounts: {
        ...state.snapshot.accounts,
        [ethereum]: [
          ...state.snapshot.accounts[ethereum],
          { reference: other, address: '0x2222222222222222222222222222222222222222' }
        ]
      }
    }
    const updated = await read()
    expect(updated.scopes[ethereum].accounts).toHaveLength(2)
    expect((await manager.getConnection(origin)).evmAuthorization.accounts).toEqual([
      reference,
      other
    ])
    expect(await createAgain().request({ method: 'wallet_getSession' }, origin, top)).toEqual(
      updated
    )

    state.snapshot = null
    expect(await read()).toBeNull()
    expect(approvals).toHaveLength(0)
  }
})

test('automatic session events hide unavailable Zcash identities and preserve the grant for switching back', async () => {
  const { handler, manager, state, other, zcash, events } = firstPartyFixture()
  const origin = 'https://app.zknoir.com'
  const read = () =>
    handler.request({ method: 'wallet_getSession' }, origin, { access: resolveDappAccess(origin) })
  expect((await read()).scopes[zcash].accounts).toEqual([`${zcash}:u1publicfixture`])

  state.zcashAddresses = []
  await handler.notifyAllSessionsChanged()
  expect(events.at(-1)[3].scopes[zcash].accounts).toEqual([])
  expect((await read()).scopes[zcash].accounts).toEqual([])
  expect((await manager.getChainAuthorization(origin, zcash)).accounts).toEqual([other])

  state.zcashAddresses = ['u1publicfixture']
  await handler.notifyAllSessionsChanged()
  expect(events.at(-1)[3].scopes[zcash].accounts).toEqual([`${zcash}:u1publicfixture`])
})

test('iframe sessions withhold both catalog and private addresses until mode approval', async () => {
  const privateAddress = '0x3333333333333333333333333333333333333333'
  const executionAccounts = [address]
  const { handler, state, events, approvals, manager, invocations } = firstPartyFixture({
    executionAccounts
  })
  const tab = { access: resolveDappAccess('https://app.zknoir.com', 'https://top.example') }
  const frame = tab.access.siteKey
  const connect = {
    method: 'wallet_createSession',
    params: { scopes: { [ethereum]: { methods: ['eth_accounts'], notifications: [] } } }
  }
  const read = () => handler.request({ method: 'wallet_getSession' }, frame, tab)
  const expired = {
    ...tab,
    sourceDocument: { check: () => Promise.reject(new Error('Document changed')) }
  }
  await expect(handler.request(connect, frame, expired)).rejects.toThrow('Document changed')
  expect(await manager.getConnection(frame)).toBeNull()
  const initial = await handler.request(connect, frame, tab)
  expect(initial.scopes[ethereum].accounts).toEqual([`${ethereum}:${address}`])
  executionAccounts[0] = privateAddress
  state.snapshot = { ...state.snapshot, identity: 'private', executionMode: 'private' }
  await handler.notifyAllSessionsChanged({ storedAuthorizationOnly: true })
  expect(events.at(-1)[3].scopes[ethereum].accounts).toEqual([])
  await expect(
    handler.request(
      {
        method: 'wallet_invokeMethod',
        params: { scope: ethereum, request: { method: 'eth_accounts' } }
      },
      frame,
      tab
    )
  ).rejects.toMatchObject({ code: 4100 })
  expect(invocations).toHaveLength(0)
  const reconnected = await handler.request(connect, frame, tab)
  expect(approvals.at(-1).data.executionMode).toBe('private')
  expect(reconnected.scopes[ethereum].accounts).toEqual([`${ethereum}:${privateAddress}`])
  state.snapshot = { ...state.snapshot, identity: 'main', executionMode: 'main' }
  expect((await read()).scopes[ethereum].accounts).toEqual([])
})

test('notifications based on stored authorization update the mode address without granting accounts', async () => {
  const privateAddress = '0x3333333333333333333333333333333333333333'
  const executionAccounts = [address]
  const { handler, manager, state, other, events, getWrites } = firstPartyFixture({
    executionAccounts
  })
  const origin = 'https://app.zknoir.com'
  await handler.request({ method: 'wallet_getSession' }, origin, {
    access: resolveDappAccess(origin)
  })
  const writes = getWrites()
  const revision = await manager.getAuthorizationRevision(origin)
  executionAccounts[0] = privateAddress
  state.snapshot = {
    ...state.snapshot,
    identity: 'incognito-generation',
    executionMode: 'private',
    accounts: {
      ...state.snapshot.accounts,
      [ethereum]: [
        ...state.snapshot.accounts[ethereum],
        { reference: other, address: '0x2222222222222222222222222222222222222222' }
      ]
    }
  }

  await handler.notifyAllSessionsChanged({ storedAuthorizationOnly: true })

  expect(events).toHaveLength(1)
  expect(events[0]).toEqual([
    origin,
    'multichain',
    'wallet_sessionChanged',
    expect.objectContaining({
      scopes: expect.objectContaining({
        [ethereum]: expect.objectContaining({ accounts: [`${ethereum}:${privateAddress}`] })
      })
    })
  ])
  expect((await manager.getConnection(origin)).evmAuthorization.accounts).toEqual([reference])
  expect(await manager.getAuthorizationRevision(origin)).toBe(revision)
  expect(getWrites()).toBe(writes)
})

test('official Connect all skips connection approval while third-party Connect retains it', async () => {
  const { handler, manager, approvals, zcash } = firstPartyFixture()
  const request = {
    method: 'wallet_createSession',
    params: {
      properties: { application: 'Official application' },
      scopes: {
        [ethereum]: { methods: ['eth_accounts'], notifications: [] }
      }
    }
  }
  const origin = 'https://app.zknoir.com'
  const top = { access: resolveDappAccess(origin) }
  const [, session] = await Promise.all([
    handler.request({ method: 'wallet_getSession' }, origin, top),
    handler.request(request, origin, top)
  ])
  expect(session.properties).toEqual({ application: 'Official application' })
  expect(session.scopes[zcash].accounts).toHaveLength(1)
  expect(approvals).toHaveLength(0)
  expect(await manager.canAutoConnectSession(origin)).toBe(true)
  expect(
    await handler.request({ method: 'wallet_getSession' }, 'https://untrusted.example', {})
  ).toBeNull()
  await handler.request(request, 'https://untrusted.example', {})
  expect(approvals).toHaveLength(1)
})

test('automatic refresh preserves chain revocation and declines changed or locked snapshots', async () => {
  const { handler, manager, bitcoin, state, approvals } = firstPartyFixture()
  const origin = 'https://app.zknoir.com'
  const top = { access: resolveDappAccess(origin) }
  const read = () => handler.request({ method: 'wallet_getSession' }, origin, top)
  await read()
  await manager.removeChainAuthorization(origin, bitcoin)
  const retained = await read()
  expect(retained.scopes[bitcoin]).toBeUndefined()
  expect(await manager.getChainAuthorization(origin, bitcoin)).toBeNull()
  await manager.removeConnection(origin)
  const snapshot = state.snapshot
  state.snapshot = null
  expect(await read()).toBeNull()
  expect(await manager.getCaip25Session(origin)).toBeNull()
  state.snapshot = snapshot
  const restored = await read()
  expect(restored).toBeNull()
  expect(await manager.isRevoked(origin)).toBe(true)
  expect(await manager.canAutoConnectSession(origin)).toBe(false)
  const reconnected = await handler.request(
    {
      method: 'wallet_createSession',
      params: { scopes: { [ethereum]: { methods: ['eth_accounts'], notifications: [] } } }
    },
    origin,
    top
  )
  expect(approvals).toHaveLength(1)
  expect(reconnected.scopes[ethereum].accounts).toHaveLength(1)
  expect(await manager.canAutoConnectSession(origin)).toBe(false)

  const fresh = firstPartyFixture()
  let reads = 0
  const changed = createHandler({
    manager: fresh.manager,
    readFirstPartySnapshot: async () => ({ ...state.snapshot, identity: `changed-${reads++}` })
  }).handler
  expect(await changed.request({ method: 'wallet_getSession' }, origin, top)).toBeNull()
  expect(await fresh.manager.getCaip25Session(origin)).toBeNull()
})

test('first-party sessions retain the current Private EVM identity without a Main fallback', async () => {
  const privateAddress = '0x3333333333333333333333333333333333333333'
  for (const executionAccounts of [[privateAddress], [], [address]]) {
    const { handler } = firstPartyFixture({ executionAccounts, executionMode: 'private' })
    const origin = 'https://app.zknoir.com'
    const session = await handler.request({ method: 'wallet_getSession' }, origin, {
      access: resolveDappAccess(origin)
    })
    for (const chainId of [ethereum, custom]) {
      expect(session.scopes[chainId].accounts).toEqual(
        executionAccounts[0] === privateAddress ? [`${chainId}:${privateAddress}`] : []
      )
    }
  }
})

test('first-party sessions retain the current Private NEAR identity without a public fallback', async () => {
  const origin = 'https://app.zknoir.com'
  for (const nearExecutionAccounts of [[nearIncognitoAddress], [], [nearPublicAddress]]) {
    const { handler } = firstPartyFixture({
      executionMode: 'private',
      includeNear: true,
      nearExecutionAccounts
    })
    const session = await handler.request({ method: 'wallet_getSession' }, origin, {
      access: resolveDappAccess(origin)
    })
    expect(session.scopes[near].accounts).toEqual(
      nearExecutionAccounts[0] === nearIncognitoAddress ? [`${near}:${nearIncognitoAddress}`] : []
    )
  }
})

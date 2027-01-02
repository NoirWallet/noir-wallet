import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import {
  connectionHasEvmAuthorization,
  DAppManager,
  evmNetworkAuthorizationSnapshot,
  getConnectionAccountRefs,
  getConnectionChainAuthorization,
  parseStoredDAppConnection
} from '../../../src/core/dapp/dapp-manager.ts'
import {
  CurrentDAppEvmNetworkCoordinator,
  initializeEvmSiteNetworks
} from '../../../src/background/dapp/wallet-dapp-evm-networks.ts'
import { WalletDAppConnectionCoordinator } from '../../../src/background/dapp/wallet-dapp-connection.ts'
import { DAppExecutionModeTransitionCoordinator } from '../../../src/core/dapp/dapp-execution-mode.ts'
import { AccountContextTransitionCoordinator } from '../../../src/background/account/account-context-transition.ts'
import { getTrustedChainAdapter } from '../../../src/background/chains/index.ts'
import { readPromptSourceWindowId } from '../../../src/background/surface/extension-prompt-surface.ts'
import { dappApprovalMetadata } from '../../../src/background/dapp/dapp-document.ts'
import { canAutoAuthorize, resolveDappAccess } from '../../../src/core/dapp/access-policy.ts'
import { getDAppSessionScopeLimit } from '../../../src/core/dapp/first-party-policy.ts'
import { dappSiteKey, parseDappSiteKey } from '../../../src/core/dapp/site-scope.ts'
import { getShieldableTransparentBalance } from '../../../src/core/zcash/shielding.ts'
import * as sessionAccounts from '../../../src/background/dapp/dapp-session-accounts.ts'
import { isAccountProjected } from '../../../src/core/wallet/account-network-selection.ts'
import { toZcashProviderBalance } from '../../../src/core/wallet/balance-summary.ts'
import { resolveProviderPayment } from '../../../src/core/zcash/address.ts'
import { marginalFeeForTier } from '../../../src/core/zcash/fee-policy.ts'
import {
  formatBaseUnitDecimalAmount,
  parseDisplayUnitAmount
} from '../../../src/lib/number-format.ts'
import { ZEC_DECIMALS } from '../../../src/config/wallet.ts'
import { clearIdentityCache, fetchCachedIdentity } from '../../../src/core/wallet/identity-cache.ts'
import * as bitcoinProvider from '../../../src/core/dapp/bitcoin-provider.ts'
import * as caip25Provider from '../../../src/core/dapp/caip25.ts'
import * as evmProvider from '../../../src/core/dapp/eip1193.ts'
import * as nativeTransferProvider from '../../../src/core/dapp/native-transfer-provider.ts'
import * as shieldProvider from '../../../src/core/dapp/shield-provider.ts'
import * as workbenchProvider from '../../../src/core/dapp/workbench.ts'
import { ZCASH_DAPP_RUNTIME_METHODS } from '../../../src/lib/runtime-message-security.ts'

const require = createRequire(import.meta.url)
const typescript = require('typescript')

const origin = 'https://connected.example'
const account = { walletId: 'wallet-1', accountId: 'account-1' }

test('site keys retain legacy HTTP origins and accept only canonical, distinct frame pairs', async () => {
  const legacy = 'http://legacy.example'
  const local = 'http://localhost:5002'
  assert.equal(dappSiteKey(legacy, legacy), legacy)
  assert.deepEqual(parseDappSiteKey(dappSiteKey(origin, local)), { origin, topOrigin: local })
  const longest = `https://${'a'.repeat(2040)}`
  for (const invalid of [
    `${origin}/`,
    '[',
    `["${local}", "${origin}"]`,
    JSON.stringify([origin, origin]),
    JSON.stringify([local, origin, origin]),
    JSON.stringify([null, origin]),
    JSON.stringify([`${longest}a`, origin]),
    JSON.stringify([origin, 'http://localhost.example']),
    JSON.stringify([origin, 'https://user@host.example'])
  ]) {
    assert.throws(() => parseDappSiteKey(invalid), /origin/)
  }
  const { manager, storage } = managerFixture()
  const longKey = dappSiteKey(longest, origin)
  await manager.setAuthorizedAccounts(legacy, {}, [account], account)
  await manager.setChainAuthorizedAccounts(longKey, {}, 'near:mainnet', [account], account)
  const invalidPair = JSON.stringify([legacy, origin])
  await assert.rejects(manager.removeConnection(invalidPair), /origin/)
  await assert.rejects(manager.removeEvmAuthorization(invalidPair), /origin/)
  const restored = new DAppManager(storage)
  assert.deepEqual(await restored.getAuthorizedAccounts(legacy), [account])
  assert.deepEqual((await restored.getChainAuthorization(longKey, 'near:mainnet')).accounts, [
    account
  ])
})

test('iframe grants, sessions, network consent and revisions persist per top and request origin', async () => {
  const { manager, storage } = managerFixture()
  const top = 'https://top.example'
  const frame = dappSiteKey(origin, top)
  const otherFrame = dappSiteKey(origin, 'https://other.example')
  const otherAccount = { walletId: 'wallet-2', accountId: 'account-2' }
  const grant = { accounts: [otherAccount], binding: otherAccount }
  const chainId = 'eip155:1'
  await manager.setAuthorizedAccounts(origin, {}, [account], account)
  assert.deepEqual(await manager.getAuthorizedAccounts(frame), [])
  await manager.setCaip25Session(
    frame,
    { title: 'Top', favIconUrl: `${top}/top.ico` },
    [{ chainId, ...grant }],
    { scopes: [{ chainId, methods: ['eth_accounts'], notifications: [] }] },
    grant,
    0,
    { executionMode: 'private' }
  )
  await manager.setEvmAuthorizedAccounts(otherFrame, {}, [account], account, 0, 'eip155:56', 'main')
  const restored = new DAppManager(storage)
  const connection = await restored.getConnection(frame)
  assert.equal(connection.evmExecutionMode, 'private')
  assert.equal((await restored.getConnection(otherFrame)).evmExecutionMode, 'main')
  await assert.rejects(restored.addCaip25AuthorizedAccount(frame, [chainId], account), /Reconnect/)
  assert.equal(connection.host, 'connected.example')
  assert.equal(connection.favicon, `${origin}/favicon.ico`)
  const spoofed = parseStoredDAppConnection({ ...connection, favicon: `${top}/top.ico` })
  assert.equal(spoofed.favicon, `${origin}/favicon.ico`)
  assert.throws(() => parseStoredDAppConnection({ ...connection, host: 'top.example' }), /host/)
  assert.deepEqual(await restored.getAuthorizedAccounts(frame), [otherAccount])
  assert.deepEqual((await restored.getCaip25Session(frame)).scopes[0].accounts, [otherAccount])
  assert.equal((await restored.getEvmNetworkState(frame)).activeChainId, chainId)
  assert.equal(await restored.getCaip25Session(otherFrame), null)
  assert.equal(await restored.getConnection(dappSiteKey('https://sibling.example', top)), null)

  const expectedRevision = await restored.getAuthorizationRevision(frame)
  await restored.removeConnection(frame, 'site')
  const revoked = new DAppManager(storage)
  assert.equal(await revoked.isRevoked(frame), true)
  assert.equal(await revoked.getCaip25Session(frame), null)
  assert.equal(await revoked.getEvmNetworkState(frame), null)
  await assert.rejects(
    revoked.setAuthorizedAccounts(frame, {}, [account], account, { expectedRevision }),
    /authorization changed/
  )
  assert.deepEqual(await revoked.getAuthorization(origin), { revision: 0, accounts: [account] })
  assert.equal(await revoked.getAuthorizationRevision(otherFrame), 0)
  assert.equal((await revoked.getEvmNetworkState(otherFrame)).activeChainId, 'eip155:56')
})

test('EVM network consent is origin-scoped, persistent, and cleared by EVM revocation', async () => {
  const { manager, storage } = managerFixture()
  const otherOrigin = 'https://other.example'
  await manager.setEvmAuthorizedAccounts(origin, {}, [account], account)
  await manager.setEvmAuthorizedAccounts(otherOrigin, {}, [account], account)
  assert.equal(await manager.getEvmNetworkState(origin), null)
  await assert.rejects(
    manager.setEvmActiveChain(origin, 'eip155:56', { approve: false, expectedActiveChainId: null }),
    /network permission/
  )
  await manager.setEvmActiveChain(origin, 'eip155:1', {
    approve: true,
    expectedActiveChainId: null
  })
  await manager.setEvmActiveChain(origin, 'eip155:56', {
    approve: true,
    expectedActiveChainId: 'eip155:1'
  })
  await manager.setEvmActiveChain(origin, 'eip155:1', {
    approve: false,
    expectedActiveChainId: 'eip155:56'
  })
  await assert.rejects(
    manager.setEvmActiveChain(origin, 'eip155:137', {
      approve: false,
      expectedActiveChainId: 'eip155:1'
    }),
    /network permission/
  )
  await assert.rejects(
    manager.setEvmActiveChain(origin, 'eip155:56', {
      approve: false,
      expectedActiveChainId: null
    }),
    /network changed/
  )
  const reloaded = new DAppManager(storage)
  assert.deepEqual(await reloaded.getEvmNetworkState(origin), {
    activeChainId: 'eip155:1',
    approvedChainIds: ['eip155:1', 'eip155:56']
  })
  assert.equal(await reloaded.getEvmNetworkState(otherOrigin), null)
  await reloaded.setEvmActiveChain(origin, 'eip155:56', { approve: false })
  await reloaded.removeEvmAuthorization(origin)
  const disconnected = new DAppManager(storage)
  assert.equal(await disconnected.getEvmNetworkState(origin), null)
  assert.equal(await disconnected.getChainAuthorization(origin, 'eip155:56'), null)
  assert.equal(await disconnected.getEvmReconnectChainId(origin), 'eip155:56')
  assert.equal(await disconnected.getEvmReconnectChainId(otherOrigin), undefined)
  await assert.rejects(
    reloaded.setEvmActiveChain(origin, 'eip155:56', { approve: false }),
    /network permission/
  )
  await disconnected.setEvmAuthorizedAccounts(
    origin,
    {},
    [account],
    account,
    await disconnected.getAuthorizationRevision(origin),
    'eip155:56'
  )
  assert.deepEqual(await disconnected.getEvmNetworkState(origin), {
    activeChainId: 'eip155:56',
    approvedChainIds: ['eip155:56']
  })
  assert.equal(await disconnected.getEvmReconnectChainId(origin), undefined)
  await disconnected.removeEvmAuthorization(origin)
  await disconnected.removeChainAuthorizations(['eip155:56'])
  assert.equal(await disconnected.getEvmReconnectChainId(origin), undefined)
})

test('a stale EVM network approval cannot survive revoke and reconnect', async () => {
  const { manager } = managerFixture()
  await manager.setEvmAuthorizedAccounts(origin, {}, [account], account)
  const expectedRevision = await manager.getAuthorizationRevision(origin)
  await manager.removeEvmAuthorization(origin)
  await manager.setEvmAuthorizedAccounts(origin, {}, [account], account)
  await assert.rejects(
    manager.setEvmActiveChain(origin, 'eip155:56', {
      approve: true,
      expectedActiveChainId: null,
      expectedRevision
    }),
    /authorization changed/
  )
  assert.equal(await manager.getEvmNetworkState(origin), null)
})

test('site revocation keeps a display-only marker for the active tab', async () => {
  const { manager, storage } = managerFixture()
  const tab = { url: `${origin}/market` }

  await manager.removeEvmAuthorization(origin)
  assert.equal(await manager.getSiteForWallet(tab), null)
  await manager.setEvmAuthorizedAccounts(origin, {}, [account], account)
  await manager.removeEvmAuthorization(origin)
  const reloaded = new DAppManager(storage)
  const marker = await reloaded.getSiteForWallet(tab)
  assert.equal(marker?.disconnectedBySite, 'evm')
  assert.deepEqual(await reloaded.getAllConnections(), [])
  assert.equal(await reloaded.getConnection(origin), null)
  assert.equal(await reloaded.getChainAuthorization(origin, 'eip155:1'), null)

  const getCurrentTabDApp = () => reloaded.getSiteForWallet(tab)
  const connection = new WalletDAppConnectionCoordinator({
    getCurrentTabDApp,
    runActiveOperation: operation => operation(),
    loadActiveAccount: async () => {
      throw new Error('A revoked site cannot read the active account')
    }
  })
  assert.deepEqual(await connection.getCurrentTabDAppStatus(), {
    dapp: marker,
    currentAccountAuthorized: false,
    canConnectCurrentAccount: false
  })
  const { currentDAppEvmNetworks } = loadDAppModule('dapp-network', {
    './wallet-dapp-evm-networks': { CurrentDAppEvmNetworkCoordinator },
    '@/infrastructure/chains/runtime-network': { DEFAULT_NETWORK: 'mainnet' },
    '@/core/dapp/bitcoin-provider': bitcoinProvider,
    '@/core/dapp/caip25': caip25Provider,
    '@/core/dapp/eip1193': evmProvider,
    '@/core/dapp/native-transfer-provider': nativeTransferProvider,
    '@/core/dapp/shield-provider': shieldProvider,
    '@/core/dapp/workbench': workbenchProvider,
    '@/lib/runtime-message-security': { ZCASH_DAPP_RUNTIME_METHODS },
    '@/core/dapp/dapp-execution-mode': { DAppExecutionModeTransitionCoordinator },
    '@/store/wallet-store': { rehydrateWalletStore: async () => {} },
    './dapp-runtime': {
      getCurrentTabDAppForWallet: getCurrentTabDApp,
      dappManager: {
        getEvmNetworkState: async () => {
          throw new Error('A revoked site cannot read EVM network state')
        }
      }
    }
  })
  assert.equal(await currentDAppEvmNetworks.get(), null)

  assert.equal(await reloaded.getSiteForWallet({ url: 'https://unrelated.example/' }), null)
  await reloaded.setEvmAuthorizedAccounts(origin, {}, [account], account)
  await reloaded.removeConnection(origin)
  assert.equal(await reloaded.getSiteForWallet(tab), null)
})

test('legacy grants allow only their explicitly reviewed EVM networks', async () => {
  const { manager, storage } = managerFixture()
  await manager.setChainAuthorizedAccounts(origin, {}, 'eip155:1', [account], account)
  assert.deepEqual(await manager.getEvmNetworkState(origin), {
    activeChainId: 'eip155:1',
    approvedChainIds: ['eip155:1']
  })
  await assert.rejects(
    manager.setEvmActiveChain(origin, 'eip155:56', { approve: false }),
    /network permission/
  )
  await manager.setEvmActiveChain(origin, 'eip155:1', { approve: false })
  await manager.removeChainAuthorization(origin, 'eip155:1')
  assert.equal(await new DAppManager(storage).getEvmNetworkState(origin), null)
})

test('stored EVM network consent rejects malformed or widened state', () => {
  const connection = {
    id: 'stored',
    name: 'Stored',
    host: 'connected.example',
    origin,
    favicon: '',
    connectedAt: 1,
    lastActiveAt: 1,
    evmAuthorization: { accounts: [account], binding: account }
  }
  for (const evmNetworkState of [
    { activeChainId: 'eip155:1', approvedChainIds: ['eip155:56'] },
    { activeChainId: 'eip155:1', approvedChainIds: ['eip155:1', 'eip155:1'] },
    { activeChainId: 'eip155:01', approvedChainIds: ['eip155:01'] },
    {
      activeChainId: 'eip155:1',
      approvedChainIds: Array.from({ length: 17 }, (_, i) => `eip155:${i + 1}`)
    }
  ]) {
    assert.throws(
      () => parseStoredDAppConnection({ ...connection, evmNetworkState }),
      /EVM network state|EVM network chain ID/
    )
  }
})

function managerFixture() {
  const values = new Map()
  let failWrites = false
  const storage = {
    async get(keys) {
      return Object.fromEntries(
        (Array.isArray(keys) ? keys : [keys])
          .filter(key => values.has(key))
          .map(key => [key, structuredClone(values.get(key))])
      )
    },
    async set(items) {
      if (failWrites) throw new Error('storage unavailable')
      for (const [key, value] of Object.entries(items)) values.set(key, structuredClone(value))
    }
  }
  return {
    manager: new DAppManager(storage),
    storage,
    values,
    setFailWrites: value => {
      failWrites = value
    }
  }
}

function loadDAppModule(name, dependencies) {
  const source = readFileSync(
    new URL(`../../../src/background/dapp/${name}.ts`, import.meta.url),
    'utf8'
  )
  const { outputText } = typescript.transpileModule(source, {
    compilerOptions: {
      module: typescript.ModuleKind.CommonJS,
      target: typescript.ScriptTarget.ES2022
    }
  })
  const module = { exports: {} }
  new Function('require', 'module', 'exports', outputText)(
    specifier => dependencies[specifier] ?? {},
    module,
    module.exports
  )
  return module.exports
}

function balanceHandlerFixture(manager) {
  let balancesAvailable = true
  const first = {
    id: account.accountId,
    name: 'First',
    derivationIndex: 0,
    addresses: { transparent: 't-first', shielded: 'zs-first' }
  }
  const second = {
    id: 'account-2',
    name: 'Second',
    derivationIndex: 1,
    addresses: { transparent: 't-second', shielded: 'zs-second' }
  }
  const wallet = { id: account.walletId, name: 'Wallet', accounts: [first, second] }
  const enabled = new Set([first.id, second.id])
  const state = {
    currentWalletId: wallet.id,
    currentAccountId: first.id,
    currentNetwork: 'mainnet',
    wallets: [wallet],
    accountDisplayNames: {},
    getAccount(walletId, accountId) {
      return this.wallets
        .find(item => item.id === walletId)
        ?.accounts.find(item => item.id === accountId)
    },
    getWallet(walletId) {
      return this.wallets.find(item => item.id === walletId)
    },
    getCurrentWallet() {
      return this.getWallet(this.currentWalletId)
    }
  }
  const runtime = {
    locked: false,
    isLocked() {
      return this.locked
    },
    isWalletSyncing: () => false,
    getCurrentAccount() {
      return state.getAccount(state.currentWalletId, state.currentAccountId)
    },
    async prepareDAppAccount() {
      this.locked = false
    },
    async refreshBalances() {
      balancesAvailable = true
    }
  }
  const session = { unlocked: true, epoch: 'first' }
  const sync = {
    running: false,
    pauses: 0,
    isRunning() {
      return this.running
    },
    requestPassiveSync() {},
    onRequestSync() {}
  }
  const balance = {
    transparent: '1',
    shielded: '2',
    bonsai: '5',
    total: '8',
    spendable: '2',
    available: '2'
  }
  const dependencies = {
    '@/core/wallet/hardware-wallet-data': {
      isZcashHardwareKeySource: keySource => keySource === 'keystone' || keySource === 'ledger'
    },
    './dapp-runtime': { dappManager: manager },
    '../../core/dapp/dapp-manager': {
      connectionHasEvmAuthorization,
      getConnectionAccountRefs,
      getConnectionChainAuthorization
    },
    '@/core/dapp/access-policy': { canAutoAuthorize },
    '@/core/wallet/account-network-selection': { isAccountProjected },
    '@/core/wallet/balance-summary': { toZcashProviderBalance },
    '@/core/zcash/address': { resolveProviderPayment },
    '@/core/zcash/shielding': { getShieldableTransparentBalance },
    '@/core/zcash/fee-policy': { marginalFeeForTier },
    '@/lib/number-format': { formatBaseUnitDecimalAmount, parseDisplayUnitAmount },
    '@/core/chains/registry': {
      getZcashChainId: () => 'bip122:00040fe8ec8471911baa1db1266ea15d'
    },
    '../wallet/credential-session': {
      credentialSession: {
        hasUnlockSession: async () => session.unlocked,
        getUnlockEpoch: async () => (session.unlocked ? session.epoch : null),
        getBonsaiSigner: async (...args) => {
          if (!session.getBonsaiSigner) throw new Error('Bonsai unavailable')
          return session.getBonsaiSigner(...args)
        },
        getCredentialBinding: async () => ({ kind: 'credential' }),
        getZcashPublicKey: (...args) => session.getZcashPublicKey(...args)
      }
    },
    '../chains/zcash/zcash-wallet-runtime': { backgroundZcashWalletRuntime: runtime },
    // Requests in these tests come from no window, so prompts open without a source window.
    '../sync/sync-scheduler': {
      syncScheduler: sync,
      withTxSyncPause(_walletId, operation) {
        sync.pauses += 1
        return operation()
      }
    },
    '../chains/index': { getTrustedChainAdapter },
    '../surface/extension-prompt-surface': { readPromptSourceWindowId },
    './dapp-document': { dappApprovalMetadata },
    './dapp-session-accounts': sessionAccounts,
    '@/infrastructure/chains/runtime-network': { DEFAULT_NETWORK: 'mainnet' },
    '@/core/wallet/identity-cache': { fetchCachedIdentity },
    '../account/account-context-transition': {
      accountContextTransition: new AccountContextTransitionCoordinator()
    },
    '@/store/wallet-store': {
      useWalletStore: { getState: () => state, subscribe: () => () => {} },
      rehydrateWalletStore: async () => {}
    },
    '@/lib/wallet-metadata-storage': {
      isStoredAccountNetworkEnabled: async (_walletId, accountId) => enabled.has(accountId)
    },
    '@/store/account-data-store': {
      useAccountDataStore: {
        getState: () => ({
          getBalance: (_network, _wallet, accountId) =>
            !balancesAvailable
              ? null
              : accountId === 'account-2'
                ? { ...balance, bonsai: '1', total: '4' }
                : balance
        })
      }
    },
    '@/config/wallet': {
      ZEC_DECIMALS,
      WALLET_CONFIG: {
        SYNC: {
          DAPP_BALANCE_SYNC_STALE_MS: 30_000,
          MAX_BLOCKING_WAIT_MS: 30_000
        }
      }
    },
    '@/lib/format': {
      getAccountDisplayName: (_walletId, _accountId, name) => name,
      formatWalletName: item => item.name
    },
    '@/core/zcash/wallet-rpc-errors': { isRetryableWalletRpcError: () => false }
  }
  const { DAppHandler } = loadDAppModule('dapp-handler', dependencies)
  return {
    handler: new DAppHandler(),
    state,
    runtime,
    session,
    sync,
    balance,
    enabled,
    setBalancesAvailable: value => {
      balancesAvailable = value
    }
  }
}

test('first-party silent account reads authorize without restoring the Zcash runtime', async t => {
  globalThis.__PR_APP_ORIGIN__ = 'https://preview.example'
  t.after(() => Reflect.deleteProperty(globalThis, '__PR_APP_ORIGIN__'))
  for (const site of ['https://app.zknoir.com', globalThis.__PR_APP_ORIGIN__]) {
    await t.test(site, async () => {
      const { manager } = managerFixture()
      const { handler, runtime, state, enabled } = balanceHandlerFixture(manager)
      runtime.locked = true
      await handler.initialize()
      const read = () =>
        handler.handleRequest({
          origin: site,
          method: 'zcash_getAccounts',
          tabInfo: { access: resolveDappAccess(site) }
        })
      assert.equal(
        await handler.getSilentAccounts(site, { access: resolveDappAccess(site, site) }),
        null
      )
      const result = await read()
      assert.deepEqual(
        result.accounts.map(item => item.accountId),
        ['account-1', 'account-2']
      )
      assert.equal(runtime.locked, true)
      assert.deepEqual(await manager.getAuthorizedAccounts(site), [
        account,
        { walletId: account.walletId, accountId: 'account-2' }
      ])
      state.currentAccountId = 'account-2'
      assert.equal((await read()).shielded, 'zs-second')
      assert.deepEqual(
        [
          (await manager.getConnection(site)).boundWalletId,
          (await manager.getConnection(site)).boundAccountId
        ],
        [account.walletId, account.accountId]
      )
      enabled.delete('account-2')
      assert.equal(await read(), null)
      assert.equal((await manager.getConnection(site)).boundAccountId, account.accountId)
    })
  }
})

test('only the top-level official app can establish automatic consent for same-origin frames', async () => {
  const { manager } = managerFixture()
  const { handler } = balanceHandlerFixture(manager)
  await handler.initialize()
  const site = 'https://app.zknoir.com'
  const read = access =>
    handler.handleRequest({
      origin: access.siteKey,
      method: 'zcash_getAddresses',
      tabInfo: { access }
    })
  const embedded = resolveDappAccess(site, site)
  await assert.rejects(read(embedded), /Not authorized/)
  const addresses = await read(resolveDappAccess(site))
  assert.equal(addresses.shielded, 'zs-first')
  assert.deepEqual(await read(embedded), addresses)
})

test('automatic first-party consent never bypasses Zcash action approvals', async () => {
  const { manager } = managerFixture()
  const { handler } = balanceHandlerFixture(manager)
  await handler.initialize()
  const site = 'https://app.zknoir.com'
  const tabInfo = { access: resolveDappAccess(site) }
  const transfer = { to: 't1Ku2KLyndDPsR32jwnrTMd3yvi9tfFP8ML', amount: '0.01' }
  for (const [action, params] of [
    ['sendTransaction', [transfer]],
    ['sendTransaction', [{ ...transfer, fundingSource: 'transparent' }]],
    ['signMessage', ['test message']],
    ['shieldFunds', []]
  ]) {
    const reviews = []
    handler.requestUserApprovalWithId = async (requester, type) => {
      reviews.push([requester, type])
      return { approved: false }
    }
    await assert.rejects(
      handler.handleRequest({ origin: site, method: `zcash_${action}`, params, tabInfo }),
      /User rejected/
    )
    assert.deepEqual(reviews, [[site, action]])
  }
})

test('silent auto-connect respects site consent, unlock, and Zcash availability', async t => {
  const site = 'https://app.zknoir.com'
  for (const boundary of ['third-party', 'revoked', 'selected-account', 'locked', 'disabled']) {
    await t.test(boundary, async () => {
      const { manager, storage } = managerFixture()
      const { handler, session, enabled } = balanceHandlerFixture(manager)
      const requestOrigin = boundary === 'third-party' ? origin : site
      if (boundary === 'revoked') {
        await manager.setAuthorizedAccounts(site, {}, [account], account)
        await manager.removeConnection(site)
      }
      if (boundary === 'selected-account')
        await manager.setAuthorizedAccounts(site, {}, [account], account)
      if (boundary === 'locked') session.unlocked = false
      if (boundary === 'disabled') enabled.clear()
      const result = await handler.getSilentAccounts(requestOrigin, {
        access: resolveDappAccess(requestOrigin)
      })
      if (boundary === 'selected-account') {
        assert.deepEqual(
          result.accounts.map(item => item.accountId),
          ['account-1']
        )
      } else {
        assert.equal(result, null)
      }
      assert.deepEqual(
        await manager.getAuthorizedAccounts(requestOrigin),
        boundary === 'selected-account' ? [account] : []
      )
      if (boundary === 'revoked') {
        assert.equal(await manager.isRevoked(site), true)
        assert.equal(await new DAppManager(storage).canAutoConnect(site), false)
      }
    })
  }
})

test('Zcash batch authorization omits accounts disabled after site approval', async () => {
  const { manager } = managerFixture()
  await manager.setAuthorizedAccounts(
    origin,
    {},
    [account, { walletId: account.walletId, accountId: 'account-2' }],
    account
  )
  const { handler, enabled } = balanceHandlerFixture(manager)
  const snapshot = () => handler.getAuthorizedActiveAccountSnapshot(origin)

  assert.deepEqual(
    (await snapshot()).accounts.map(item => item.accountId),
    ['account-1', 'account-2']
  )
  enabled.delete('account-2')
  assert.deepEqual(
    (await snapshot()).accounts.map(item => item.accountId),
    ['account-1']
  )
  enabled.delete('account-1')
  assert.equal(await snapshot(), null)
  enabled.add('account-1')
  enabled.add('account-2')
  assert.deepEqual(
    (await snapshot()).accounts.map(item => item.accountId),
    ['account-1', 'account-2']
  )
})

test('legacy and batch Zcash site bindings stay isolated without changing the active account', async () => {
  const { manager, values } = managerFixture()
  const firstSite = 'https://first.example'
  const secondSite = 'https://second.example'
  const second = { walletId: account.walletId, accountId: 'account-2' }
  values.set('connectedDApps', [
    {
      id: 'legacy-zcash',
      name: 'First Site',
      host: 'first.example',
      origin: firstSite,
      favicon: '',
      connectedAt: 1,
      lastActiveAt: 1,
      boundWalletId: account.walletId,
      boundAccountId: account.accountId
    }
  ])
  const { handler, state, runtime, session } = balanceHandlerFixture(manager)
  await handler.initialize()
  const firstId = `${account.walletId}:${account.accountId}`
  const secondId = `${second.walletId}:${second.accountId}`
  state.getCurrentWallet().accounts[0].networkAddresses = {
    mainnet: { bonsai: 'pq-first' },
    testnet: { bonsai: 'other-network' }
  }
  session.getBonsaiSigner = async (_walletId, _network, index) => ({
    address: index === 1 ? 'pq-second' : 'unexpected',
    pubkey: 'not-for-connect'
  })
  const connect = () =>
    handler.handleRequest({ method: 'zcash_requestAccounts', origin: secondSite })
  handler.requestUserApprovalWithId = async (_origin, action, data) => {
    assert.equal(action, 'connect')
    assert.deepEqual(data.preselectedIds, [firstId])
    return { approved: true, selectedIds: [secondId] }
  }
  await assert.rejects(connect(), /active Zcash account must remain authorized/)
  handler.requestUserApprovalWithId = async () => {
    state.currentAccountId = second.accountId
    return { approved: true, selectedIds: [firstId, secondId] }
  }
  await assert.rejects(connect(), /active Zcash account changed/)
  assert.deepEqual(await manager.getAuthorizedAccounts(secondSite), [])
  await manager.setAuthorizedAccounts(secondSite, {}, [account], account)
  handler.requestUserApprovalWithId = async (_origin, _action, data) => {
    state.getCurrentWallet().accounts[0].networkAddresses.mainnet.bonsai = 'changed'
    return { approved: true, selectedIds: data.preselectedIds }
  }
  await assert.rejects(connect(), /selected Zcash accounts changed/)
  state.getCurrentWallet().accounts[0].networkAddresses.mainnet.bonsai = 'pq-first'
  handler.requestUserApprovalWithId = async (_origin, _action, data) => {
    assert.deepEqual(data.preselectedIds, [firstId, secondId])
    assert.deepEqual(
      data.accounts.map(item => item.addresses.bonsai),
      ['pq-first', 'pq-second']
    )
    assert.deepEqual(
      data.accounts.filter(item => item.required).map(item => item.id),
      [secondId]
    )
    return { approved: true, selectedIds: data.preselectedIds }
  }
  const connected = await connect()
  assert.equal(connected.shielded, 'zs-second')
  assert.equal(connected.bonsai, 'pq-second')
  assert.equal('pubkey' in connected, false)
  assert.deepEqual(connected.accounts[0].addresses, {
    transparent: 't-second',
    shielded: 'zs-second',
    bonsai: 'pq-second'
  })
  assert.equal(connected.accounts[1].addresses.bonsai, 'pq-first')
  assert.deepEqual(await handler.getSilentAccounts(secondSite), connected)
  assert.equal(state.currentWalletId, account.walletId)
  assert.equal(state.currentAccountId, second.accountId)
  assert.equal(await handler.getSilentAccounts(firstSite), null)
  runtime.locked = true
  const request = { method: 'zcash_getBalance', origin: secondSite }
  const balances = await handler.handleRequest(request)
  assert.equal(balances.total, '4')
  assert.equal(balances.bonsai, '1')
  assert.deepEqual(
    balances.accounts.map(item => item.balance.bonsai),
    ['1', '5']
  )
  const targeted = await handler.handleRequest({ ...request, params: [{ accountId: firstId }] })
  assert.equal(targeted.bonsai, '5')
  assert.equal(targeted.total, '8')
  state.currentAccountId = account.accountId
  const legacy = await handler.getSilentAccounts(firstSite)
  assert.equal(legacy.shielded, 'zs-first')
  assert.deepEqual(
    legacy.accounts.map(item => item.accountId),
    [account.accountId]
  )
  assert.equal((await handler.getSilentAccounts(secondSite)).shielded, 'zs-first')
  assert.deepEqual(
    await handler.handleRequest({
      method: 'zcash_getAddresses',
      origin: firstSite
    }),
    { transparent: 't-first', shielded: 'zs-first', bonsai: 'pq-first' }
  )

  await manager.removeConnection(secondSite)
  assert.equal(await handler.getSilentAccounts(secondSite), null)
  assert.equal((await handler.getSilentAccounts(firstSite)).shielded, 'zs-first')
  session.unlocked = false
  assert.equal(await handler.getSilentAccounts(firstSite), null)
})

test('Zcash dApps suspend the connection while the selected account has no Zcash', async t => {
  for (const [site, selection] of [
    ['https://app.zknoir.com', 'evm-only'],
    [origin, 'evm-only'],
    [origin, 'native-wallet']
  ]) {
    await t.test(`${site} ${selection}`, async () => {
      const { manager } = managerFixture()
      const { handler, state, enabled } = balanceHandlerFixture(manager)
      await manager.setAuthorizedAccounts(site, {}, [account], account)
      await handler.initialize()
      const notifications = []
      handler.broadcastEvent = async (eventOrigin, event, payload) => {
        assert.equal(eventOrigin, site)
        assert.equal(event, 'accountsChanged')
        notifications.push(payload)
      }
      assert.equal((await handler.getSilentAccounts(site))?.shielded, 'zs-first')
      assert.deepEqual(await handler.getSessionAccounts(site), ['zs-first'])

      enabled.delete('account-2')
      state.currentAccountId = selection === 'native-wallet' ? null : 'account-2'
      if (selection === 'native-wallet') state.currentWalletId = null
      await handler.notifyAccountsChanged([])

      assert.deepEqual(notifications, [null])
      assert.equal(await handler.getSilentAccounts(site), null)
      assert.deepEqual(await handler.getSessionAccounts(site), [])
      await assert.rejects(
        handler.handleRequest({ method: 'zcash_getAddresses', origin: site }),
        /Not authorized/
      )
      await assert.rejects(
        handler.handleRequest({ method: 'zcash_requestAccounts', origin: site }),
        /active wallet has no Zcash account/
      )
      assert.deepEqual(await manager.getAuthorizedAccounts(site), [account])

      state.currentWalletId = account.walletId
      state.currentAccountId = account.accountId
      const addresses = { transparent: 't-first', shielded: 'zs-first' }
      await handler.notifyAccountsChanged(addresses)
      assert.deepEqual(notifications, [null, addresses])
      assert.equal((await handler.getSilentAccounts(site))?.shielded, 'zs-first')
      assert.deepEqual(await handler.getSessionAccounts(site), ['zs-first'])
    })
  }
})

async function verifySavedZcashSelection(site, kind) {
  const chainId = 'bip122:00040fe8ec8471911baa1db1266ea15d'
  const second = { walletId: account.walletId, accountId: 'account-2' }
  const { manager } = managerFixture()
  const { handler, state } = balanceHandlerFixture(manager)
  const saveSelection = accounts => {
    if (kind === 'legacy') return manager.setAuthorizedAccounts(site, {}, accounts, account)
    const scopes = [
      { chainId, methods: ['zcash_getAccounts'], notifications: ['accountsChanged'], accounts }
    ]
    return manager.setCaip25Session(
      site,
      {},
      [{ chainId, accounts, binding: account }],
      { scopes },
      { accounts, binding: account }
    )
  }
  await saveSelection([account, second])
  await handler.initialize()
  const notifications = []
  handler.broadcastEvent = async (_origin, _event, payload) => {
    notifications.push(payload?.shielded ?? null)
  }
  assert.equal((await handler.getSilentAccounts(site))?.shielded, 'zs-first')
  const revision = await manager.getAuthorizationRevision(site)
  const isCurrent = ref =>
    handler.isAuthorizedZcashAccountCurrent(site, ref.walletId, ref.accountId, revision)
  assert.equal(await isCurrent(account), true)
  assert.equal(
    await handler.isAuthorizedZcashAccountCurrent(
      site,
      account.walletId,
      account.accountId,
      revision + 1
    ),
    false
  )

  state.currentAccountId = second.accountId
  await handler.notifyAccountsChanged({ transparent: 't-second', shielded: 'zs-second' })
  assert.deepEqual(notifications, ['zs-second'])
  const connection = await handler.getSilentAccounts(site)
  assert.equal(connection?.shielded, 'zs-second')
  assert.deepEqual(
    connection.accounts.map(item => item.accountId),
    [second.accountId, account.accountId]
  )
  assert.deepEqual(await handler.getSessionAccounts(site), ['zs-second', 'zs-first'])
  assert.equal(await isCurrent(account), false)
  assert.equal(await isCurrent(second), true)
  assert.deepEqual(await handler.handleRequest({ method: 'zcash_getAddresses', origin: site }), {
    transparent: 't-second',
    shielded: 'zs-second'
  })

  await saveSelection([account])
  await handler.notifyAccountsChanged({ transparent: 't-second', shielded: 'zs-second' })
  assert.equal(notifications.at(-1), null)
  assert.equal(await handler.getSilentAccounts(site), null)
  assert.deepEqual(await handler.getSessionAccounts(site), [])
  for (const method of ['zcash_getBalance', 'zcash_getPublicKey', 'zcash_signBonsaiMessage']) {
    await assert.rejects(
      handler.handleRequest({ origin: site, method, params: ['test'] }),
      /Not authorized/
    )
  }
  assert.deepEqual(await manager.getAuthorizedAccounts(site), [account])
  state.currentAccountId = account.accountId
  assert.equal((await handler.getSilentAccounts(site))?.shielded, 'zs-first')
}

test('Zcash account changes follow the active account only within each approved selection', async t => {
  for (const site of ['https://app.zknoir.com', 'https://noirwallet.github.io']) {
    for (const kind of ['legacy', 'CAIP-25']) {
      await t.test(`${site} ${kind}`, () => verifySavedZcashSelection(site, kind))
    }
  }
})

test('ordinary Zcash reconnect replaces only the previous Zcash session selection', async () => {
  const { manager } = managerFixture()
  const { handler, state } = balanceHandlerFixture(manager)
  const second = { walletId: account.walletId, accountId: 'account-2' }
  const chainId = 'bip122:00040fe8ec8471911baa1db1266ea15d'
  const evm = {
    chainId: 'eip155:1',
    methods: ['eth_accounts'],
    notifications: [],
    accounts: [account]
  }
  await manager.setCaip25Session(
    origin,
    {},
    [
      { chainId, accounts: [account], binding: account },
      { chainId: evm.chainId, accounts: [account], binding: account }
    ],
    {
      scopes: [
        { chainId, methods: ['zcash_getBalance'], notifications: [], accounts: [account] },
        evm
      ]
    },
    { accounts: [account, second], binding: account }
  )
  await handler.initialize()
  const read = () => handler.handleRequest({ method: 'zcash_getBalance', origin })
  assert.deepEqual(
    (await read()).accounts.map(item => item.accountId),
    [account.accountId]
  )
  state.currentAccountId = second.accountId
  await assert.rejects(read(), /Not authorized/)
  handler.requestUserApprovalWithId = async () => ({
    approved: true,
    selectedIds: [`${second.walletId}:${second.accountId}`]
  })
  const connected = await handler.handleRequest({ method: 'zcash_requestAccounts', origin })
  assert.equal(connected.shielded, 'zs-second')
  assert.deepEqual(
    (await read()).accounts.map(item => item.accountId),
    [second.accountId]
  )
  assert.deepEqual((await manager.getConnection(origin)).caip25Session.scopes, [evm])
})

test('Zcash Max uses the site-bound account and requested tier only after authorization', async () => {
  const { manager } = managerFixture()
  const bound = { walletId: account.walletId, accountId: 'account-2' }
  await manager.setAuthorizedAccounts(origin, {}, [bound], bound)
  const { handler, runtime, state } = balanceHandlerFixture(manager)
  state.currentAccountId = bound.accountId
  await handler.initialize()
  const to = 't1Ku2KLyndDPsR32jwnrTMd3yvi9tfFP8ML'
  const params = [{ to, fundingSource: 'transparent', feeTier: 'fast' }]
  const request = { method: 'zcash_getMaxTransfer', origin, params }
  await assert.rejects(
    handler.handleRequest({ ...request, origin: 'https://other.example' }),
    /Not authorized/
  )
  const quote = { id: 'quote', standardMarginalFeeZats: 7300, expiresAt: Date.now() + 60000 }
  runtime.getWalletCore = async () => ({ getFeeQuote: async () => quote })
  runtime.estimatePayment = async (walletId, accountId, _core, payment) => {
    assert.deepEqual({ walletId, accountId }, bound)
    assert.equal(payment.type, 'ESTIMATE_ZCASH_MAX_TRANSFER')
    assert.equal(payment.to, to)
    assert.equal(payment.fundingSource, 'transparent')
    assert.equal(payment.marginalFeeZats, marginalFeeForTier('fast', quote.standardMarginalFeeZats))
    assert.equal(payment.feeQuoteId, quote.id)
    return { maxAmountZats: '123456', feeZats: '87600' }
  }
  assert.deepEqual(await handler.handleRequest(request), {
    maxAmount: '0.00123456',
    fee: '0.000876'
  })
})

test('Bonsai Max, send and shield bind the default receiver and never accept a changed approval fee', async () => {
  const { manager } = managerFixture()
  await manager.setAuthorizedAccounts(origin, {}, [account], account)
  const { handler, state, runtime } = balanceHandlerFixture(manager)
  await handler.initialize()
  const addresses = state.getAccount(account.walletId, account.accountId).addresses
  addresses.bonsai =
    'tu1ej886rq24fpfl53k0ku55z7a7fzeddvp3yksmxzupx4n867j60gzwax6kw8s5g8ukmlhc2g6h4vcq68r95p8a6zy'
  const to = 't1Ku2KLyndDPsR32jwnrTMd3yvi9tfFP8ML'
  const transfer = { fundingSource: 'bonsai', to, amount: '0.001' }
  runtime.getWalletCore = async () => ({})
  runtime.runPaymentQuoteWithCatchUp = run => run()
  runtime.estimatePayment = async (_wallet, _account, _core, payment) => {
    assert.equal(payment.sourceAddress, addresses.bonsai)
    assert.equal(payment.fundingSource, 'bonsai')
    const maximum = payment.type === 'ESTIMATE_ZCASH_MAX_TRANSFER'
    return {
      amountZats: maximum ? '900000' : '100000',
      ...(maximum && { maxAmountZats: '900000' }),
      feeZats: '10000',
      quoteId: 'a'.repeat(64)
    }
  }
  const call = (method, params = []) => handler.handleRequest({ origin, method, params })
  assert.deepEqual(await call('zcash_getMaxTransfer', [{ fundingSource: 'bonsai', to }]), {
    maxAmount: '0.009',
    fee: '0.0001'
  })
  const reviews = []
  handler.requestUserApprovalWithId = async (_origin, action, data) => {
    reviews.push([action, data.to, data.amount, data.bonsaiFeeZats])
    return { approved: true, feeZats: 9999 }
  }
  await assert.rejects(call('zcash_sendTransaction', [transfer]), /Payment changed/)
  await assert.rejects(call('zcash_shieldBonsaiFunds'), /Payment changed/)
  await assert.rejects(call('zcash_shieldBonsaiFunds', [{ to }]), /does not accept/)
  assert.deepEqual(reviews, [
    ['sendTransaction', to, '0.001', '10000'],
    ['shieldFunds', addresses.shielded, '0.009', '10000']
  ])
})

test('during sync a site reads its bound balance and only pauses for a cache miss', async () => {
  const { manager } = managerFixture()
  const second = { walletId: account.walletId, accountId: 'account-2' }
  await manager.setAuthorizedAccounts(origin, {}, [second], second)
  const { handler, state, runtime, sync, setBalancesAvailable } = balanceHandlerFixture(manager)
  state.currentAccountId = second.accountId
  await handler.initialize()
  sync.running = true
  const request = { method: 'zcash_getBalance', origin }
  assert.equal((await handler.handleRequest(request)).total, '4')
  assert.equal(sync.pauses, 0)
  setBalancesAvailable(false)
  const refreshedWallets = []
  runtime.refreshBalances = async walletId => {
    refreshedWallets.push(walletId)
    setBalancesAvailable(true)
  }
  assert.equal((await handler.handleRequest(request)).total, '4')
  assert.deepEqual(refreshedWallets, [second.walletId])
  assert.equal(sync.pauses, 1)
  assert.equal(state.currentWalletId, account.walletId)
  assert.equal(state.currentAccountId, second.accountId)
  setBalancesAvailable(false)
  runtime.refreshBalances = async () => {}
  await assert.rejects(handler.handleRequest(request), /Zcash balance is unavailable/)
})

test('Zcash balance reads retain the site binding and recheck it after account resolution', async t => {
  for (const change of ['none', 'revoke', 'account', 'binding', 'lock', 'network', 'selection']) {
    await t.test(change, async () => {
      const { manager } = managerFixture()
      const other = { walletId: account.walletId, accountId: 'account-2' }
      await manager.setAuthorizedAccounts(
        origin,
        {},
        change === 'binding' ? [account, other] : [account],
        account
      )
      const { handler, state, session, balance, enabled } = balanceHandlerFixture(manager)
      await handler.initialize()

      let signalResolved
      let releaseResolution
      const resolved = new Promise(resolve => {
        signalResolved = resolve
      })
      const hold = new Promise(resolve => {
        releaseResolution = resolve
      })
      const resolveBalances = handler.resolveAccountBalances.bind(handler)
      handler.resolveAccountBalances = async (...args) => {
        const accounts = await resolveBalances(...args)
        signalResolved()
        await hold
        return accounts
      }

      const reading = handler.handleRequest({ method: 'zcash_getBalance', origin })
      await resolved
      try {
        if (change === 'revoke') await manager.removeConnection(origin)
        if (change === 'account') state.currentAccountId = 'account-2'
        if (change === 'binding') await manager.updateConnectionBinding(origin, other)
        if (change === 'lock') session.unlocked = false
        if (change === 'network') state.currentNetwork = 'testnet'
        if (change === 'selection') enabled.delete(account.accountId)
      } finally {
        releaseResolution()
      }

      if (change === 'none') {
        const result = await reading
        assert.equal(result.total, balance.total)
        assert.deepEqual(
          result.accounts.map(item => item.accountId),
          [account.accountId]
        )
      } else {
        await assert.rejects(reading, /Wallet account or site connection changed/)
      }
    })
  }
})

test('hardware Zcash public keys stay bound to the site without enabling signing', async () => {
  const { manager } = managerFixture()
  const { handler, state, runtime, session } = balanceHandlerFixture(manager)
  await manager.setAuthorizedAccounts(origin, {}, [account], account)
  await handler.initialize()
  const request = { method: 'zcash_getPublicKey', origin }
  const identity = { pubkey: 'synthetic-key', address: 't-first' }
  runtime.getReadyAccountCore = () => ({ isWatchOnly: () => true })
  runtime.getHardwarePublicKey = async () => identity
  for (const vendor of ['ledger', 'keystone']) {
    clearIdentityCache()
    state.getCurrentWallet().keySource = vendor
    assert.deepEqual(await handler.handleRequest(request), { ...identity, signingMode: 'current' })
    await assert.rejects(
      handler.handleRequest({ ...request, params: [{ signingMode: 'derived' }] }),
      /not supported/
    )
    await assert.rejects(
      handler.handleRequest({ origin, method: 'zcash_signMessage', params: ['test'] }),
      /not supported/
    )
    await assert.rejects(
      handler.handleRequest({ origin, method: 'zcash_signBonsaiMessage', params: ['test'] }),
      /software seed wallet/
    )
    await assert.rejects(
      handler.handleRequest({ origin, method: 'zcash_checkLendingMcaAccount' }),
      /not supported/
    )
  }
  session.unlocked = false
  await assert.rejects(handler.handleRequest(request), /Not authorized/)
  session.unlocked = true
  await manager.removeConnection(origin)
  await assert.rejects(handler.handleRequest(request), /Not authorized/)
  clearIdentityCache()
})

test('Bonsai requests cannot select a receiver or fall back to transparent signing', async () => {
  const { manager } = managerFixture()
  const { handler } = balanceHandlerFixture(manager)
  await handler.initialize()
  await assert.rejects(
    handler.handleRequest({
      origin,
      method: 'zcash_signBonsaiMessage',
      params: ['test', { index: 1 }]
    }),
    /single message/
  )
  await assert.rejects(
    handler.handleRequest({
      origin,
      method: 'zcash_signMessage',
      params: ['test', { signingMode: 'bonsai' }]
    }),
    /Invalid signing mode/
  )
})

test('Bonsai approval expires on identity changes and a late revocation discards the signature', async t => {
  for (const change of ['account', 'network', 'lock', 'unlock again', 'revoke during signing']) {
    await t.test(change, async () => {
      const { manager } = managerFixture()
      await manager.setAuthorizedAccounts(origin, {}, [account], account)
      const { handler, state, session } = balanceHandlerFixture(manager)
      await handler.initialize()
      let signed = false
      session.getBonsaiSigner = async () => ({
        address: 'approved-address',
        async sign() {
          signed = true
          await manager.removeConnection(origin)
          return { address: 'approved-address', signature: 'signature', pubkey: 'pubkey' }
        }
      })
      handler.createUserApprovalWithId = async () => {
        if (change === 'account') state.currentAccountId = 'account-2'
        if (change === 'network') state.currentNetwork = 'testnet'
        if (change === 'lock') session.unlocked = false
        if (change === 'unlock again') session.epoch = 'second'
        return { approved: true }
      }
      await assert.rejects(
        handler.handleRequest({ origin, method: 'zcash_signBonsaiMessage', params: ['test'] }),
        /Wallet account or site connection changed/
      )
      assert.equal(signed, change === 'revoke during signing')
    })
  }
})

test('ready Zcash dApp identity operations leave sync running and discard revoked signatures', async () => {
  const { manager } = managerFixture()
  await manager.setAuthorizedAccounts(origin, {}, [account], account)
  const { handler, runtime, sync, session } = balanceHandlerFixture(manager)
  await handler.initialize()
  sync.running = true
  const identity = { pubkey: 'synthetic-key', address: 't-first' }
  session.getZcashPublicKey = async (walletId, network, index) => {
    assert.deepEqual([walletId, network, index], [account.walletId, 'mainnet', 0])
    return identity
  }
  clearIdentityCache(account.walletId, account.accountId)
  assert.equal(
    (await handler.handleRequest({ method: 'zcash_getPublicKey', origin })).pubkey,
    identity.pubkey
  )
  let revokeDuringSign = false
  runtime.getReadyAccountCore = (walletId, accountId) => {
    assert.deepEqual({ walletId, accountId }, account)
    return {
      async signMessage(message, derivationIndex) {
        assert.equal(message, 'approved message')
        assert.equal(derivationIndex, 0)
        if (revokeDuringSign) await manager.removeConnection(origin)
        return { ...identity, signature: 'synthetic-signature' }
      }
    }
  }
  handler.requestUserApprovalWithId = async () => ({
    ...account,
    approved: true,
    authorizationRevision: await manager.getAuthorizationRevision(origin)
  })
  const request = { method: 'zcash_signMessage', origin, params: ['approved message'] }
  assert.equal((await handler.handleRequest(request)).signature, 'synthetic-signature')
  revokeDuringSign = true
  await assert.rejects(handler.handleRequest(request), /Not authorized/)
  assert.equal(sync.pauses, 0)
})

test('explicit revocation survives reload and a stale connect approval cannot restore access', async () => {
  const { manager, storage } = managerFixture()
  await manager.setAuthorizedAccounts(origin, {}, [account], account, { automatic: true })
  assert.deepEqual((await manager.getAuthorization(origin)).accounts, [account])
  const pendingRevision = await manager.getAuthorizationRevision(origin)

  await manager.removeConnection(origin)
  const reloaded = new DAppManager(storage)
  assert.equal(await reloaded.isRevoked(origin), true)
  assert.equal(await reloaded.canAutoConnect(origin), false)
  assert.deepEqual(await reloaded.getAuthorizedAccounts(origin), [])
  await assert.rejects(
    reloaded.setAuthorizedAccounts(origin, {}, [account], account, { automatic: true }),
    /Site authorization changed/
  )
  await assert.rejects(
    reloaded.setAuthorizedAccounts(origin, {}, [account], account, {
      expectedRevision: pendingRevision
    }),
    /Site authorization changed/
  )

  const reconnectRevision = await reloaded.getAuthorizationRevision(origin)
  await reloaded.setAuthorizedAccounts(origin, {}, [account], account, {
    expectedRevision: reconnectRevision
  })
  assert.equal(await reloaded.isRevoked(origin), false)
  assert.deepEqual(await reloaded.getAuthorizedAccounts(origin), [account])

  await reloaded.clearConnections()
  const afterModeChange = new DAppManager(storage)
  assert.equal(await afterModeChange.isRevoked(origin), true)
  assert.deepEqual(await afterModeChange.getAuthorizedAccounts(origin), [])
})

test('changing a Zcash site binding invalidates approvals from the previous account', async () => {
  const { manager } = managerFixture()
  const other = { walletId: account.walletId, accountId: 'account-2' }
  await manager.setAuthorizedAccounts(origin, {}, [account, other], account)
  const initialRevision = await manager.getAuthorizationRevision(origin)
  await manager.updateConnectionBinding(origin, other)
  const reboundRevision = await manager.getAuthorizationRevision(origin)
  assert.equal(reboundRevision, initialRevision + 1)
  await manager.updateConnectionBinding(origin, other)
  assert.equal(await manager.getAuthorizationRevision(origin), reboundRevision)
  await manager.setAuthorizedAccounts(origin, {}, [account, other], account, {
    expectedRevision: reboundRevision
  })
  assert.equal(await manager.getAuthorizationRevision(origin), reboundRevision + 1)
  await assert.rejects(
    manager.setAuthorizedAccounts(origin, {}, [account, other], other, {
      expectedRevision: initialRevision
    }),
    /Site authorization changed/
  )
})

test('Public authorization metadata survives reload without restoring revoked or automatic access', async () => {
  const { manager, storage } = managerFixture()
  const revokedOrigin = 'https://revoked.example'
  const publicOrigin = 'https://public.example'
  const unreviewedOrigin = 'https://unreviewed.example'
  const legacyOrigin = 'https://legacy.example'
  await manager.setAuthorizedAccounts(origin, {}, [account], account)
  await storage.set({
    dapp_authorization_state: {
      [origin]: { revision: 3, mode: 'approved', publicExplicit: true },
      [revokedOrigin]: { revision: 4, mode: 'revoked', publicExplicit: true },
      [publicOrigin]: { revision: 5, publicExplicit: true },
      [unreviewedOrigin]: { revision: 6, mode: 'unreviewed' },
      [legacyOrigin]: { revision: 7 }
    }
  })
  const restored = new DAppManager(storage)
  await restored.initialize()
  assert.deepEqual(await restored.getAuthorization(origin), { revision: 3, accounts: [account] })
  assert.equal(await restored.isRevoked(revokedOrigin), true)
  assert.equal(await restored.canAutoConnect(revokedOrigin), false)
  assert.equal(await restored.canAutoConnect(publicOrigin), false)
  assert.deepEqual(await restored.getAuthorizedAccounts(publicOrigin), [])
  assert.equal(await restored.canAutoConnect(unreviewedOrigin), true)
  assert.equal(await restored.canAutoConnect(legacyOrigin), true)
  await assert.rejects(
    restored.setAuthorizedAccounts(publicOrigin, {}, [account], account, { automatic: true }),
    /Site authorization changed/
  )
  await assert.rejects(
    restored.setAuthorizedAccounts(unreviewedOrigin, {}, [account], account, {
      expectedRevision: 5
    }),
    /Site authorization changed/
  )
  await restored.setAuthorizedAccounts(unreviewedOrigin, {}, [account], account, {
    automatic: true,
    expectedRevision: 6
  })
  await restored.setAuthorizedAccounts(publicOrigin, {}, [account], account, {
    expectedRevision: 5
  })
  await restored.removeConnection(publicOrigin)
  const { dapp_authorization_state: persisted } = await storage.get('dapp_authorization_state')
  assert.deepEqual(persisted[publicOrigin], { revision: 6, mode: 'revoked', publicExplicit: true })
  const reloaded = new DAppManager(storage)
  assert.equal(await reloaded.canAutoConnect(publicOrigin), false)
  assert.equal(await reloaded.isRevoked(revokedOrigin), true)
  assert.deepEqual(await reloaded.getAuthorizedAccounts(unreviewedOrigin), [account])
})

test('an existing browser favicon data URL does not erase approved connections on reload', async () => {
  const { manager, storage } = managerFixture()
  const favicon = `data:image/png;base64,${'a'.repeat(20_000)}`
  await manager.setAuthorizedAccounts(origin, {}, [account], account)
  const { connectedDApps } = await storage.get('connectedDApps')
  await storage.set({ connectedDApps: [{ ...connectedDApps[0], favicon }] })

  const restored = new DAppManager(storage)
  const [connection] = await restored.getAllConnections()
  assert.equal(connection?.favicon, favicon)
  assert.deepEqual(await restored.getAuthorizedAccounts(origin), [account])

  await storage.set({
    connectedDApps: [
      { ...connectedDApps[0], favicon: `data:image/png;base64,${'a'.repeat(300_000)}` }
    ]
  })
  const oversizedLegacy = new DAppManager(storage)
  assert.equal((await oversizedLegacy.getAllConnections())[0]?.favicon, `${origin}/favicon.ico`)
  assert.deepEqual(await oversizedLegacy.getAuthorizedAccounts(origin), [account])
  await oversizedLegacy.removeConnection(origin)
  const disconnected = new DAppManager(storage)
  assert.deepEqual(await disconnected.getAllConnections(), [])
  assert.equal(await disconnected.isRevoked(origin), true)
})

test('shared EVM authorization projects onto custom chains and revokes without removing Zcash', async () => {
  const { manager, storage, setFailWrites } = managerFixture()
  const other = { walletId: 'wallet-2', accountId: 'account-2' }
  await manager.setAuthorizedAccounts(origin, {}, [account], account)
  await manager.setEvmAuthorizedAccounts(origin, {}, [account, other], other)
  assert.deepEqual(await manager.getChainAuthorization(origin, 'eip155:31337'), {
    chainId: 'eip155:31337',
    accounts: [account, other],
    binding: other
  })
  assert.deepEqual(
    (await new DAppManager(storage).getConnection(origin))?.evmAuthorization?.accounts,
    [account, other]
  )

  setFailWrites(true)
  await assert.rejects(manager.removeEvmAuthorization(origin), /storage unavailable/)
  assert.deepEqual((await manager.getConnection(origin))?.evmAuthorization?.accounts, [
    account,
    other
  ])
  setFailWrites(false)
  const staleRevision = await manager.getAuthorizationRevision(origin)
  await manager.removeEvmAuthorization(origin)
  assert.equal((await manager.getConnection(origin))?.evmAuthorization, undefined)
  assert.equal(await manager.getChainAuthorization(origin, 'eip155:1'), null)
  assert.deepEqual(await manager.getAuthorizedAccounts(origin), [account])
  assert.equal(await manager.getAuthorizationRevision(origin), staleRevision + 1)
  await assert.rejects(
    manager.setEvmAuthorizedAccounts(origin, {}, [other], other, staleRevision),
    /authorization changed/
  )
  await assert.rejects(
    manager.setCaip25Session(
      origin,
      {},
      [{ chainId: 'eip155:1', accounts: [other], binding: other }],
      { scopes: [{ chainId: 'eip155:1', methods: ['eth_accounts'], notifications: [] }] },
      undefined,
      staleRevision
    ),
    /authorization changed/
  )
})

test('adding a site network persists only the active account and the source EVM scope', async () => {
  const { manager, storage } = managerFixture()
  const other = { walletId: 'wallet-2', accountId: 'account-2' }
  const accounts = [account, other]
  const source = { chainId: 'eip155:1', methods: ['eth_accounts'], notifications: ['chainChanged'] }
  const target = 'eip155:31337'
  await manager.setCaip25Session(
    origin,
    {},
    [{ chainId: source.chainId, accounts, binding: account }],
    { scopes: [source], properties: { name: 'example' } }
  )
  const expectedRevision = await manager.getAuthorizationRevision(origin)
  const context = { account, expectedActiveChainId: source.chainId, expectedRevision }
  await assert.rejects(
    manager.setEvmActiveChain(origin, target, { ...context, approve: false }),
    /not authorized/
  )
  await manager.setEvmActiveChain(origin, target, { ...context, approve: true })
  const restored = new DAppManager(storage)
  const session = await restored.getCaip25Session(origin)
  assert.deepEqual(session.scopes, [
    { ...source, accounts },
    { ...source, chainId: target, accounts: [account] }
  ])
  assert.deepEqual({ ...session.properties }, { name: 'example' })
  assert.deepEqual((await restored.getChainAuthorization(origin, target)).accounts, [account])
  assert.deepEqual(await restored.getEvmNetworkState(origin), {
    activeChainId: target,
    approvedChainIds: [source.chainId, target]
  })
  await restored.setEvmActiveChain(origin, source.chainId, { account, approve: false })
  await assert.rejects(
    restored.setEvmActiveChain(origin, target, { account: other, approve: true }),
    /not authorized/
  )
  assert.deepEqual(
    (await restored.getChainAuthorization(origin, source.chainId)).accounts,
    accounts
  )
})

test('a pending network approval cannot copy methods from a replacement session', async () => {
  const { manager } = managerFixture()
  const chainId = 'eip155:1'
  const connect = methods =>
    manager.setCaip25Session(origin, {}, [{ chainId, accounts: [account], binding: account }], {
      scopes: [{ chainId, methods, notifications: [] }]
    })
  await connect(['eth_accounts'])
  const reviewed = {
    account,
    approve: true,
    expectedActiveChainId: chainId,
    expectedRevision: await manager.getAuthorizationRevision(origin),
    expectedAuthorizationSnapshot: evmNetworkAuthorizationSnapshot(
      await manager.getConnection(origin)
    )
  }
  await connect(['eth_accounts', 'personal_sign'])
  await assert.rejects(
    manager.setEvmActiveChain(origin, 'eip155:56', reviewed),
    /authorization changed/
  )
  assert.equal((await manager.getCaip25Session(origin)).scopes.length, 1)
  assert.equal((await manager.getEvmNetworkState(origin)).activeChainId, chainId)
})

test('CAIP-25 EVM account selections stay chain-scoped and an ordinary reconnect replaces them', async () => {
  const { manager, storage } = managerFixture()
  const other = { walletId: 'wallet-2', accountId: 'account-2' }
  await manager.setCaip25Session(
    origin,
    {},
    [
      { chainId: 'eip155:1', accounts: [account], binding: account },
      { chainId: 'eip155:56', accounts: [other], binding: other }
    ],
    {
      scopes: [
        { chainId: 'eip155:1', methods: ['eth_accounts'], notifications: [] },
        { chainId: 'eip155:56', methods: ['eth_accounts'], notifications: [] }
      ]
    }
  )
  assert.deepEqual((await manager.getCaip25Session(origin))?.scopes[0].accounts, [account])
  const restored = new DAppManager(storage)
  assert.deepEqual((await restored.getChainAuthorization(origin, 'eip155:1'))?.accounts, [account])
  assert.deepEqual((await restored.getChainAuthorization(origin, 'eip155:56'))?.accounts, [other])
  assert.equal(await restored.getChainAuthorization(origin, 'eip155:137'), null)
  await restored.setEvmActiveChain(origin, 'eip155:137', { account, approve: true })
  assert.deepEqual((await restored.getChainAuthorization(origin, 'eip155:137')).accounts, [account])
  assert.deepEqual((await restored.getChainAuthorization(origin, 'eip155:56')).accounts, [other])
  await manager.setEvmAuthorizedAccounts(origin, {}, [other], other)
  assert.deepEqual(await manager.getChainAuthorization(origin, 'eip155:1'), {
    chainId: 'eip155:1',
    accounts: [other],
    binding: other
  })
  assert.deepEqual(await manager.getChainAuthorization(origin, 'eip155:137'), {
    chainId: 'eip155:137',
    accounts: [other],
    binding: other
  })
  assert.equal(await manager.getCaip25Session(origin), null)
})

test('ordinary EVM reconnect preserves explicitly granted legacy network consent', async () => {
  const { manager, storage } = managerFixture()
  const other = { walletId: 'wallet-2', accountId: 'account-2' }
  await manager.setChainAuthorizedAccounts(origin, {}, 'eip155:56', [account], account)
  assert.deepEqual(await manager.getEvmNetworkState(origin), {
    activeChainId: 'eip155:56',
    approvedChainIds: ['eip155:56']
  })
  await manager.setEvmAuthorizedAccounts(origin, {}, [other], other)
  assert.deepEqual(await new DAppManager(storage).getEvmNetworkState(origin), {
    activeChainId: 'eip155:56',
    approvedChainIds: ['eip155:56']
  })
  await assert.rejects(
    manager.setEvmActiveChain(origin, 'eip155:1', { approve: false }),
    /network permission/
  )
})

test('removing a custom chain drops its session scope but retains the shared EVM grant', async () => {
  const { manager } = managerFixture()
  await manager.setEvmAuthorizedAccounts(origin, {}, [account], account)
  await manager.setEvmActiveChain(origin, 'eip155:56', { approve: true })
  await manager.setCaip25Session(
    origin,
    {},
    [
      { chainId: 'eip155:1', accounts: [account], binding: account },
      { chainId: 'eip155:31337', accounts: [account], binding: account }
    ],
    {
      scopes: [
        { chainId: 'eip155:1', methods: ['eth_accounts'], notifications: [] },
        { chainId: 'eip155:31337', methods: ['eth_accounts'], notifications: [] }
      ]
    }
  )
  assert.deepEqual(await manager.getEvmNetworkState(origin), {
    activeChainId: 'eip155:56',
    approvedChainIds: ['eip155:56', 'eip155:1', 'eip155:31337']
  })
  const result = await manager.removeChainAuthorizations(['eip155:31337'])
  assert.deepEqual(result.affectedOrigins, [origin])
  assert.deepEqual(
    (await manager.getCaip25Session(origin))?.scopes.map(scope => scope.chainId),
    ['eip155:1']
  )
  assert.deepEqual((await manager.getConnection(origin))?.evmAuthorization?.accounts, [account])
  assert.deepEqual(await manager.getEvmNetworkState(origin), {
    activeChainId: 'eip155:56',
    approvedChainIds: ['eip155:56', 'eip155:1']
  })

  await manager.setEvmActiveChain(origin, 'eip155:31337', { approve: true })
  const consentOnly = await manager.removeChainAuthorizations(['eip155:31337'])
  assert.deepEqual(consentOnly.affectedOrigins, [origin])
  assert.equal(
    (await manager.getEvmNetworkState(origin))?.approvedChainIds.includes('eip155:31337'),
    false
  )
})

test('removing the only approved EVM chain does not approve the fallback chain on reload', async () => {
  const { manager, storage } = managerFixture()
  await manager.setEvmAuthorizedAccounts(origin, {}, [account], account)
  await manager.setEvmActiveChain(origin, 'eip155:31337', { approve: true })
  await manager.removeChainAuthorizations(['eip155:31337'])

  const reloaded = new DAppManager(storage)
  await initializeEvmSiteNetworks(reloaded, 'eip155:1')
  assert.deepEqual((await reloaded.getConnection(origin)).evmAuthorization, {
    accounts: [account],
    binding: account
  })
  assert.equal(await reloaded.getEvmNetworkState(origin), null)
  assert.equal(await reloaded.getChainAuthorization(origin, 'eip155:1'), null)
  await assert.rejects(
    reloaded.setEvmActiveChain(origin, 'eip155:1', { approve: false }),
    /network permission/
  )
  await reloaded.setEvmAuthorizedAccounts(origin, {}, [account], account)
  await reloaded.setEvmActiveChain(origin, 'eip155:1', { approve: true })
  assert.deepEqual(await reloaded.getChainAuthorization(origin, 'eip155:1'), {
    chainId: 'eip155:1',
    accounts: [account],
    binding: account
  })
})

test('identical legacy EVM grants migrate with their session account snapshot', async () => {
  const { storage, values, setFailWrites } = managerFixture()
  values.set('connectedDApps', [
    {
      id: 'legacy',
      name: 'Legacy',
      host: 'connected.example',
      origin,
      favicon: '',
      connectedAt: 1,
      lastActiveAt: 1,
      chainAuthorizations: [
        { chainId: 'eip155:1', accounts: [account], binding: account },
        { chainId: 'eip155:56', accounts: [account], binding: account }
      ],
      caip25Session: {
        scopes: [{ chainId: 'eip155:1', methods: ['eth_accounts'], notifications: [] }]
      }
    }
  ])
  const manager = new DAppManager(storage)
  setFailWrites(true)
  await assert.rejects(manager.getConnection(origin), /storage unavailable/)
  assert.equal(values.get('connectedDApps')[0].evmAuthorization, undefined)
  setFailWrites(false)
  assert.deepEqual((await manager.getConnection(origin))?.evmAuthorization?.accounts, [account])
  assert.deepEqual(values.get('connectedDApps')[0].caip25Session.scopes[0].accounts, [account])
  assert.deepEqual(values.get('connectedDApps')[0].chainAuthorizations, [])
  assert.deepEqual(await manager.getEvmNetworkState(origin), {
    activeChainId: 'eip155:1',
    approvedChainIds: ['eip155:1', 'eip155:56']
  })
})

test('EVM-only revoke advances its revision without consuming Zcash auto-connect', async () => {
  const { manager } = managerFixture()
  const pendingRevision = await manager.getAuthorizationRevision(origin)
  await manager.removeEvmAuthorization(origin)
  assert.equal(await manager.getAuthorizationRevision(origin), pendingRevision + 1)
  assert.equal(await manager.canAutoConnect(origin), true)
  await assert.rejects(
    manager.setEvmAuthorizedAccounts(origin, {}, [account], account, pendingRevision),
    /authorization changed/
  )
  await manager.setAuthorizedAccounts(origin, {}, [account], account, { automatic: true })
  assert.deepEqual(await manager.getAuthorizedAccounts(origin), [account])
  assert.equal(await manager.canAutoConnect(origin), true)
})

test('first-party automatic sessions can refresh without consuming Zcash auto-connect', async context => {
  const { manager, storage } = managerFixture()
  const site = 'https://preview.example'
  globalThis.__PR_APP_ORIGIN__ = site
  context.after(() => Reflect.deleteProperty(globalThis, '__PR_APP_ORIGIN__'))
  const zcash = 'bip122:00040fe8ec8471911baa1db1266ea15d'
  const authorizations = [
    { chainId: zcash, accounts: [account], binding: account },
    { chainId: 'eip155:1', accounts: [account], binding: account }
  ]
  const session = {
    scopes: [
      { chainId: zcash, methods: ['zcash_getBalance'], notifications: [] },
      { chainId: 'eip155:1', methods: ['eth_accounts'], notifications: [] }
    ]
  }
  await manager.setAuthorizedAccounts(site, {}, [account], account, { automatic: true })
  assert.equal(await manager.canAutoConnectSession(site), true)
  delete globalThis.__PR_APP_ORIGIN__
  assert.deepEqual(await new DAppManager(storage).getAuthorizedAccounts(site), [])
  globalThis.__PR_APP_ORIGIN__ = site
  await assert.rejects(
    manager.setCaip25Session(site, {}, authorizations, session, undefined, undefined, {
      automatic: true
    }),
    /authorization changed/
  )
  for (let refresh = 0; refresh < 2; refresh++) {
    await manager.setCaip25Session(
      site,
      {},
      authorizations,
      session,
      { accounts: [account], binding: account },
      await manager.getAuthorizationRevision(site),
      { automatic: true }
    )
  }
  delete globalThis.__PR_APP_ORIGIN__
  assert.equal(await new DAppManager(storage).getConnection(site), null)
  globalThis.__PR_APP_ORIGIN__ = site
  const restored = new DAppManager(storage)
  assert.equal(await restored.canAutoConnectSession(site), true)
  assert.equal(await restored.canAutoConnect(site), true)
  assert.deepEqual(
    (await restored.getCaip25Session(site)).scopes.map(scope => scope.chainId),
    [zcash, 'eip155:1']
  )
  await restored.addCaip25AuthorizedAccount(site, ['eip155:1'], {
    walletId: 'wallet-2',
    accountId: 'account-2'
  })
  assert.equal(await restored.canAutoConnectSession(site), false)
  assert.equal(await restored.canAutoConnect(site), true)
  delete globalThis.__PR_APP_ORIGIN__
  assert.ok(await new DAppManager(storage).getCaip25Session(site))
})

test('automatic sessions respect exact origins, old manual grants, and explicit choices', async context => {
  const { manager, storage } = managerFixture()
  const site = 'https://preview.example'
  globalThis.__PR_APP_ORIGIN__ = site
  context.after(() => Reflect.deleteProperty(globalThis, '__PR_APP_ORIGIN__'))
  const authorization = [{ chainId: 'eip155:1', accounts: [account], binding: account }]
  const session = {
    scopes: [{ chainId: 'eip155:1', methods: ['eth_accounts'], notifications: [] }]
  }
  const top = resolveDappAccess(site)
  const sameSite = resolveDappAccess(site, site)
  const crossSite = resolveDappAccess(site, 'https://app.zknoir.com')
  const embedded = crossSite.siteKey
  assert.equal(top.allowWorkbench, true)
  assert.equal(sameSite.allowWorkbench, false)
  assert.equal(crossSite.allowWorkbench, false)
  assert.equal(canAutoAuthorize(embedded, top), false)
  assert.equal(getDAppSessionScopeLimit(embedded), 16)
  assert.equal(await manager.canAutoConnect(embedded), false)
  await assert.rejects(
    manager.setAuthorizedAccounts(embedded, {}, [account], account, { automatic: true }),
    /authorization changed/
  )
  for (const untrusted of [origin, 'https://app.zknoir.com.evil.example', embedded]) {
    assert.equal(await manager.canAutoConnectSession(untrusted), false)
    await assert.rejects(
      manager.setCaip25Session(untrusted, {}, authorization, session, undefined, 0, {
        automatic: true
      }),
      /authorization changed/
    )
  }

  await manager.setEvmAuthorizedAccounts(site, {}, [account], account)
  assert.equal(await new DAppManager(storage).canAutoConnectSession(site), false)
  await assert.rejects(
    manager.setCaip25Session(site, {}, authorization, session, undefined, 0, {
      automatic: true
    }),
    /authorization changed/
  )
  await manager.setCaip25Session(site, {}, authorization, session)
  assert.equal(await manager.canAutoConnectSession(site), false)
  await manager.removeEvmAuthorization(site)
  assert.equal(await manager.canAutoConnectSession(site), false)
  assert.equal(await manager.canAutoConnect(site), true)
  const pendingRevision = await manager.getAuthorizationRevision(site)
  await manager.removeConnection(site)
  const reloaded = new DAppManager(storage)
  assert.equal(await reloaded.canAutoConnectSession(site), false)
  assert.equal(await reloaded.canAutoConnect(site), false)
  assert.equal(await reloaded.isRevoked(site), true)
  await assert.rejects(
    reloaded.setCaip25Session(site, {}, authorization, session, undefined, pendingRevision, {
      automatic: true
    }),
    /authorization changed/
  )
  await assert.rejects(
    reloaded.setCaip25Session(
      site,
      {},
      authorization,
      session,
      undefined,
      await reloaded.getAuthorizationRevision(site),
      { automatic: true }
    ),
    /authorization changed/
  )
  await reloaded.setEvmAuthorizedAccounts(site, {}, [account], account)
  assert.deepEqual((await reloaded.getConnection(site)).evmAuthorization.accounts, [account])
  assert.equal(await new DAppManager(storage).canAutoConnectSession(site), false)
})

test('chain revocation invalidates an in-flight automatic session without blocking Zcash auto-connect', async () => {
  const { manager } = managerFixture()
  const site = 'https://app.zknoir.com'
  const authorization = [{ chainId: 'eip155:1', accounts: [account], binding: account }]
  const session = {
    scopes: [{ chainId: 'eip155:1', methods: ['eth_accounts'], notifications: [] }]
  }
  const pendingRevision = await manager.getAuthorizationRevision(site)
  await manager.setCaip25Session(site, {}, authorization, session, undefined, pendingRevision, {
    automatic: true
  })
  await manager.removeChainAuthorization(site, 'eip155:1')
  assert.equal(await manager.getAuthorizationRevision(site), pendingRevision + 1)
  assert.equal(await manager.canAutoConnect(site), true)
  assert.equal(await manager.canAutoConnectSession(site), false)
  await assert.rejects(
    manager.setCaip25Session(site, {}, authorization, session, undefined, pendingRevision, {
      automatic: true
    }),
    /authorization changed/
  )
  assert.equal(await manager.getCaip25Session(site), null)
})

test('account deletion cannot widen a CAIP-25 scope to another shared EVM account', async () => {
  const { storage, values } = managerFixture()
  const other = { walletId: 'wallet-2', accountId: 'account-2' }
  values.set('connectedDApps', [
    {
      id: 'scoped',
      name: 'Scoped',
      host: 'connected.example',
      origin,
      favicon: '',
      connectedAt: 1,
      lastActiveAt: 1,
      evmAuthorization: { accounts: [account, other], binding: account },
      caip25Session: {
        scopes: [
          {
            chainId: 'eip155:1',
            accounts: [account],
            methods: ['eth_accounts'],
            notifications: []
          }
        ]
      }
    }
  ])
  const manager = new DAppManager(storage)
  assert.deepEqual((await manager.getChainAuthorization(origin, 'eip155:1'))?.accounts, [account])
  await manager.removeAccountReferences(account.walletId, account.accountId)
  assert.deepEqual((await manager.getConnection(origin))?.evmAuthorization?.accounts, [other])
  assert.deepEqual((await manager.getCaip25Session(origin))?.scopes[0].accounts, [])
  assert.equal(await manager.getChainAuthorization(origin, 'eip155:1'), null)
  assert.deepEqual((await manager.getChainAuthorization(origin, 'eip155:56'))?.accounts, [other])
})

test('account deletion retains network consent only for surviving EVM grants', async () => {
  const { manager, storage } = managerFixture()
  const other = { walletId: 'wallet-2', accountId: 'account-2' }
  await manager.setEvmAuthorizedAccounts(origin, {}, [account], account)
  await manager.setChainAuthorizedAccounts(origin, {}, 'eip155:1', [other], other)
  await manager.setEvmActiveChain(origin, 'eip155:56', { approve: true })
  await manager.removeAccountReferences(account.walletId, account.accountId)
  assert.equal((await manager.getConnection(origin))?.evmAuthorization, undefined)
  assert.deepEqual(await new DAppManager(storage).getEvmNetworkState(origin), {
    activeChainId: 'eip155:1',
    approvedChainIds: ['eip155:1']
  })
})

test('wallet-side CAIP-25 account authorization stays within approved scopes and commits atomically', async () => {
  const { manager, storage, setFailWrites } = managerFixture()
  const next = { walletId: 'wallet-2', accountId: 'account-2' }
  const zcash = 'bip122:00040fe8ec8471911baa1db1266ea15d'
  await manager.setCaip25Session(
    origin,
    {},
    [
      { chainId: 'eip155:1', accounts: [account], binding: account },
      { chainId: 'eip155:56', accounts: [account], binding: account },
      { chainId: zcash, accounts: [account], binding: account }
    ],
    {
      scopes: [
        {
          chainId: 'eip155:1',
          methods: ['eth_accounts'],
          notifications: ['wallet_sessionChanged']
        },
        { chainId: 'eip155:56', methods: ['eth_accounts', 'personal_sign'], notifications: [] },
        { chainId: zcash, methods: ['zcash_getBalance'], notifications: [] }
      ],
      properties: { purpose: 'lending' }
    },
    { accounts: [account], binding: account }
  )
  const before = await manager.getConnection(origin)
  const pendingRevision = await manager.getAuthorizationRevision(origin)
  await assert.rejects(
    manager.addCaip25AuthorizedAccount(origin, ['eip155:137'], next),
    /network permission/
  )
  assert.deepEqual(await manager.getConnection(origin), before)
  setFailWrites(true)
  await assert.rejects(
    manager.addCaip25AuthorizedAccount(origin, ['eip155:1', zcash], next),
    /storage unavailable/
  )
  assert.deepEqual(await manager.getConnection(origin), before)
  assert.equal(await manager.getAuthorizationRevision(origin), pendingRevision)
  setFailWrites(false)
  await manager.addCaip25AuthorizedAccount(origin, ['eip155:1', zcash], next)
  assert.equal(await manager.getAuthorizationRevision(origin), pendingRevision + 1)
  await assert.rejects(
    manager.setCaip25Session(
      origin,
      {},
      [{ chainId: 'eip155:1', accounts: [account], binding: account }],
      { scopes: [{ chainId: 'eip155:1', methods: ['eth_accounts'], notifications: [] }] },
      undefined,
      pendingRevision
    ),
    /authorization changed/
  )
  const reloaded = new DAppManager(storage)
  assert.deepEqual((await reloaded.getChainAuthorization(origin, 'eip155:1'))?.accounts, [
    account,
    next
  ])
  assert.deepEqual((await reloaded.getChainAuthorization(origin, 'eip155:56'))?.accounts, [account])
  assert.deepEqual((await reloaded.getChainAuthorization(origin, 'eip155:137'))?.accounts, [
    account
  ])
  assert.deepEqual((await reloaded.getChainAuthorization(origin, zcash))?.accounts, [account, next])
  assert.deepEqual(await reloaded.getAuthorizedAccounts(origin), [account, next])
  const after = await reloaded.getConnection(origin)
  assert.deepEqual(
    after.caip25Session.scopes.map(scope => scope.methods),
    before.caip25Session.scopes.map(scope => scope.methods)
  )
  assert.deepEqual(
    after.caip25Session.scopes.map(scope => scope.chainId),
    before.caip25Session.scopes.map(scope => scope.chainId)
  )
  assert.deepEqual(after.caip25Session.properties, before.caip25Session.properties)
  assert.deepEqual(after.caip25Session.scopes[0].accounts, [account, next])
  assert.deepEqual(after.caip25Session.scopes[1].accounts, [account])
})

test('revoking legacy Zcash permission does not block an existing EVM session account', async () => {
  const { manager } = managerFixture()
  const next = { walletId: 'wallet-2', accountId: 'account-2' }
  await manager.setCaip25Session(
    origin,
    {},
    [{ chainId: 'eip155:1', accounts: [account], binding: account }],
    { scopes: [{ chainId: 'eip155:1', methods: ['eth_accounts'], notifications: [] }] }
  )
  await manager.removeLegacyAuthorization(origin)
  assert.equal(await manager.isRevoked(origin), true)
  await manager.addCaip25AuthorizedAccount(origin, ['eip155:1'], next)
  assert.deepEqual((await manager.getChainAuthorization(origin, 'eip155:1'))?.accounts, [
    account,
    next
  ])

  const zcash = 'bip122:00040fe8ec8471911baa1db1266ea15d'
  await manager.setCaip25Session(
    origin,
    {},
    [
      { chainId: 'eip155:1', accounts: [account], binding: account },
      { chainId: zcash, accounts: [account], binding: account }
    ],
    {
      scopes: [
        { chainId: 'eip155:1', methods: ['eth_accounts'], notifications: [] },
        { chainId: zcash, methods: ['zcash_getBalance'], notifications: [] }
      ]
    },
    { accounts: [account], binding: account }
  )
  await manager.removeLegacyAuthorization(origin)
  await assert.rejects(
    manager.addCaip25AuthorizedAccount(origin, [zcash], next),
    /Zcash permission/
  )
})

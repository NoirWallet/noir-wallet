import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, test } from 'node:test'
import ts from 'typescript'

const storage = {
  async get() {
    return {}
  },
  async set() {},
  async remove() {}
}
globalThis.location = { href: 'chrome-extension://test/index.html', pathname: '/index.html' }
const originalLocks = Object.getOwnPropertyDescriptor(globalThis.navigator, 'locks')
Object.defineProperty(globalThis.navigator, 'locks', {
  configurable: true,
  value: { request: async (_name, operation) => operation() }
})
globalThis.chrome = {
  storage: { local: storage, session: storage, onChanged: { addListener() {} } },
  runtime: {
    id: 'test',
    getURL: path => `chrome-extension://test${path}`,
    async sendMessage() {}
  }
}

const [
  { WalletSessionLifecycle },
  { BackgroundZcashWalletRuntime },
  { SecureStorage },
  { useWalletStore },
  { credentialSession }
] = await Promise.all([
  import('../../../src/background/wallet/session/session-lifecycle'),
  import('../../../src/background/network/zcash/zcash-wallet-runtime'),
  import('../../../src/core/wallet/secure-storage'),
  import('../../../src/store/wallet-store'),
  import('../../../src/background/wallet/session/credential-session')
])

after(() => {
  if (originalLocks === undefined) delete globalThis.navigator.locks
  else Object.defineProperty(globalThis.navigator, 'locks', originalLocks)
  delete globalThis.chrome
  delete globalThis.location
})

test('failed unlock activity persistence does not expose a session or start credential restore', async () => {
  const originalState = useWalletStore.getState()
  const originalGetLoginAttempts = SecureStorage.getLoginAttempts
  const originalResetLoginAttempts = SecureStorage.resetLoginAttempts
  const originalSaveLastActivityTime = SecureStorage.saveLastActivityTime
  const runtime = new BackgroundZcashWalletRuntime()
  let restoreStarted = false
  try {
    useWalletStore.setState({
      currentWalletId: 'wallet-1',
      currentAccountId: 'account-1',
      wallets: [
        {
          id: 'wallet-1',
          keySource: 'seed',
          accounts: [{ id: 'account-1', derivationIndex: 0 }]
        }
      ]
    })
    SecureStorage.getLoginAttempts = async () => ({ isLocked: false })
    SecureStorage.resetLoginAttempts = async () => {}
    SecureStorage.saveLastActivityTime = async () => {
      throw new Error('storage unavailable')
    }
    runtime.inspectWalletCredential = async () => ({
      status: 'valid',
      credential: { kind: 'software', seedPhrase: 'test-only' }
    })
    runtime.initialize = async () => {}
    runtime.withWalletCoreLock = async () => {
      restoreStarted = true
    }

    assert.deepEqual(await runtime.unlock('test-only'), {
      success: false,
      failure: 'operation_failed'
    })
    assert.equal(runtime.isLocked(), true)
    assert.equal(runtime.getSessionPassword(), null)
    assert.equal(restoreStarted, false)
  } finally {
    SecureStorage.getLoginAttempts = originalGetLoginAttempts
    SecureStorage.resetLoginAttempts = originalResetLoginAttempts
    SecureStorage.saveLastActivityTime = originalSaveLastActivityTime
    useWalletStore.setState(originalState, true)
  }
})

test('failed first-wallet persistence does not install the session password', async () => {
  const originalState = useWalletStore.getState()
  const originalSaveLastActivityTime = SecureStorage.saveLastActivityTime
  const runtime = new BackgroundZcashWalletRuntime()
  try {
    SecureStorage.saveLastActivityTime = async () => {
      throw new Error('storage unavailable')
    }
    await assert.rejects(
      runtime.setPrimaryWalletState(
        {
          id: 'wallet-1',
          accounts: [
            {
              id: 'account-1',
              addresses: { transparent: '', shielded: '' }
            }
          ]
        },
        'test-only'
      ),
      /storage unavailable/
    )
    assert.equal(runtime.isLocked(), true)
    assert.equal(runtime.getSessionPassword(), null)
  } finally {
    SecureStorage.saveLastActivityTime = originalSaveLastActivityTime
    useWalletStore.setState(originalState, true)
  }
})

test('additional software wallet provision succeeds after selecting a native account', async () => {
  const source = ts.transpileModule(
    readFileSync(
      new URL(
        '../../../src/background/credentials/software-wallet-provisioning.ts',
        import.meta.url
      ),
      'utf8'
    ),
    { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
  ).outputText
  const state = {
    wallets: [{ id: 'retained-wallet' }],
    currentWalletId: null,
    getWallet: () => null
  }
  let credentialLocked = false
  let syncRequests = 0
  let createdFamilies
  const runtime = {
    initialize: async () => {},
    getSessionPassword: () => null,
    unlock: async (_password, options) => {
      if (options?.allowMissingCredentialRecovery === true) {
        state.currentWalletId = 'retained-wallet'
      }
      return { success: state.currentWalletId !== null }
    },
    addNewWallet: async (_mnemonic, _walletName, _accountName, families) => {
      createdFamilies = families
      return { walletId: 'created-wallet' }
    },
    addImportedWallet: async () => ({ walletId: 'imported-wallet' }),
    lock: async () => {}
  }
  const dependencies = {
    '@/core/wallet/hardware-wallet-data': { isZcashHardwareKeySource: () => false },
    '@scure/bip39': { validateMnemonic: () => true },
    '@scure/bip39/wordlists/english': { wordlist: [] },
    '../../network/zcash/zcash-wallet-runtime': { backgroundZcashWalletRuntime: runtime },
    '@/config/wallet': {},
    '@/store/wallet-store': {
      rehydrateWalletStore: async () => {},
      useWalletStore: { getState: () => state }
    },
    '@/infrastructure/keyring/multichain/canonical-mnemonic-generator': {},
    '@/infrastructure/keyring/multichain/background-transport': {},
    './credential-lifecycle': {
      credentialLifecycle: { synchronizeRetainedV1: async () => ({ status: 'synchronized' }) }
    },
    '../session/credential-session': {
      credentialSession: {
        hasUnlockSession: async () => true,
        getProvisioningPassword: async () => 'synthetic-password',
        unlock: async () => ({ unlockedCredentials: [] }),
        bindZcashCredential: async () => true,
        lock: async () => {
          credentialLocked = true
        }
      }
    },
    '../../network/zcash/sync-scheduler': {
      syncScheduler: {
        pauseForTx() {},
        abortSync() {},
        resumeAfterTx() {},
        onRequestSync() {
          syncRequests++
        }
      }
    },
    '@/core/wallet/account-name': { normalizeAccountName: name => name },
    '@/core/wallet/account-network-selection': {
      parseSelectedNetworkFamilies: value => {
        if (!Array.isArray(value) || value.length === 0) throw new Error('Invalid networks')
        return value
      }
    },
    '@/core/chains/feature-runtime-policy': { isNewWalletFamilyEnabled: () => true },
    '@/core/chains/near/mnemonic-create': {
      takeNearMnemonicCreateKind: async () => null
    },
    '@/core/chains/near/mnemonic-import': {
      takeNearMnemonicImportChoice: async () => null,
      shouldSyncImportedSoftwareWallet: duplicate => duplicate === false
    },
    '@/background/network/near/near-mnemonic-create': {
      prepareMnemonicNearAccount: async () => ({ finish: () => 'congratulations' })
    },
    '@/background/network/near/near-mnemonic-import': {
      prepareImportedMnemonicNearAccount: async () => 'congratulations'
    }
  }
  const module = { exports: {} }
  new Function('__ENABLED_CHAIN_FEATURE_FLAGS__', 'require', 'module', 'exports', source)(
    [],
    specifier => dependencies[specifier] ?? {},
    module,
    module.exports
  )

  const result = await module.exports.addSoftwareWallet({
    mode: 'import',
    mnemonic: [...Array(11).fill('abandon'), 'about'].join(' '),
    accountName: 'Imported'
  })

  assert.equal(result.walletId, 'imported-wallet')
  assert.equal(credentialLocked, false)

  const created = await module.exports.addSoftwareWallet({
    mode: 'create',
    mnemonic: [...Array(11).fill('abandon'), 'about'].join(' '),
    accountName: 'Created',
    selectedNetworkFamilies: ['evm', 'bitcoin']
  })
  assert.equal(created.walletId, 'created-wallet')
  assert.deepEqual(createdFamilies, ['evm', 'bitcoin'])
  assert.equal(syncRequests, 1)
})

test('Ledger Zcash provisioning recovers a cold runtime from an unlocked EVM account', async ({
  mock
}) => {
  const [
    { provisionHardwareWallet },
    { backgroundZcashWalletRuntime: runtime },
    { createLedgerHardwareCredential },
    { credentialLifecycle },
    { syncScheduler }
  ] = await Promise.all([
    import('../../../src/background/credentials/hardware-wallet-provisioning'),
    import('../../../src/background/network/zcash/zcash-wallet-runtime'),
    import('../../../src/core/wallet/hardware-wallet-data'),
    import('../../../src/background/credentials/credential-lifecycle'),
    import('../../../src/background/network/zcash/sync-scheduler')
  ])
  const originalState = useWalletStore.getState()
  const originalChainFlags = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  const password = 'synthetic-password'
  const addresses = { transparent: '', shielded: '' }
  const retained = {
    id: 'retained-zcash',
    name: 'Existing Zcash wallet',
    keySource: 'seed',
    accounts: [{ id: 'retained-account', derivationIndex: 0, addresses }]
  }
  const imported = {
    id: 'new-ledger',
    name: 'Ledger',
    keySource: 'ledger',
    accounts: [{ id: 'ledger-account', derivationIndex: 0, addresses }]
  }
  const credential = createLedgerHardwareCredential({
    ufvk: 'uview1ledgerfixture',
    accountHdIndex: 0,
    deviceModel: 'nanoX',
    deviceName: 'Ledger Nano X'
  })
  const retainedKey = `seed_${retained.id}`
  const importedKey = `hw_${imported.id}`
  const credentials = new Map([
    [
      retainedKey,
      await SecureStorage.encrypt(JSON.stringify({ seedPhrase: 'test-only' }), password)
    ]
  ])
  const readStored = storage.get

  try {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.zcash']
    useWalletStore.setState({ wallets: [retained], currentWalletId: null, currentAccountId: null })
    assert.equal(runtime.isLocked(), true)
    mock.method(storage, 'get', async key =>
      credentials.has(key) ? { [key]: credentials.get(key) } : readStored(key)
    )
    mock.method(credentialLifecycle, 'getActiveWalletSetMode', async () => 'native-v2-mixed')
    mock.method(credentialLifecycle, 'synchronizeRetainedV1', async () => ({
      status: 'synchronized',
      generationId: 'ledger-generation'
    }))
    mock.method(credentialSession, 'hasUnlockSession', async () => true)
    mock.method(credentialSession, 'getProvisioningPassword', async () => password)
    mock.method(credentialSession, 'unlock', async () => ({ unlockedCredentials: [] }))
    const lockCredentialSession = mock.method(credentialSession, 'lock', async () => {})
    for (const method of ['pauseForTx', 'abortSync', 'resumeAfterTx', 'onRequestSync']) {
      mock.method(syncScheduler, method, () => {})
    }
    mock.method(SecureStorage, 'getLoginAttempts', async () => ({ isLocked: false }))
    mock.method(SecureStorage, 'resetLoginAttempts', async () => {})
    mock.method(SecureStorage, 'saveLastActivityTime', async () => {})
    mock.method(runtime, 'initialize', async () => {})
    mock.method(runtime, 'withWalletCoreLock', async () => {})
    mock.method(runtime, 'createHardwareWallet', async ({ birthdayHeight }) => {
      assert.equal(runtime.isLocked(), false)
      assert.equal(useWalletStore.getState().currentWalletId, retained.id)
      assert.equal(birthdayHeight, 2_000_000)
      credentials.set(
        importedKey,
        await SecureStorage.encrypt(JSON.stringify(credential), password)
      )
      useWalletStore.setState({
        wallets: [retained, imported],
        currentWalletId: imported.id,
        currentAccountId: imported.accounts[0].id
      })
      return imported.id
    })

    const result = await provisionHardwareWallet(
      { credential, displayName: imported.name, birthdayHeight: 2_000_000 },
      'ledger'
    )

    assert.equal(result.keyDomainId, imported.id)
    assert.equal(useWalletStore.getState().currentWalletId, imported.id)
    assert.equal(runtime.isLocked(), false)
    assert.equal(lockCredentialSession.mock.callCount(), 0)
  } finally {
    runtime.beginLock()
    useWalletStore.setState(originalState, true)
    if (originalChainFlags === undefined) delete globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
    else globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = originalChainFlags
  }
})

test('same-wallet session restoration preserves an in-flight backup authorization', async () => {
  const originalState = useWalletStore.getState()
  const originalGetBinding = credentialSession.getCredentialBinding
  const originalGetPassword = credentialSession.getProvisioningPassword
  const runtime = new BackgroundZcashWalletRuntime()
  const binding = { globalUnlockEpoch: 1, credentialGenerationId: 'test-generation' }
  let releasePendingBinding = () => {}
  let failRestore = false
  const beginBlockedChallenge = () => {
    let bindingStarted
    const started = new Promise(resolve => {
      bindingStarted = resolve
    })
    const pendingBinding = new Promise(resolve => {
      releasePendingBinding = () => resolve(binding)
    })
    credentialSession.getCredentialBinding = async () => {
      credentialSession.getCredentialBinding = async () => binding
      bindingStarted()
      return pendingBinding
    }
    return {
      started,
      challenge: runtime.getWalletBackupWordIndices('wallet-1'),
      release: () => releasePendingBinding()
    }
  }
  try {
    useWalletStore.setState({
      currentWalletId: 'wallet-1',
      currentAccountId: 'account-1',
      wallets: [
        {
          id: 'wallet-1',
          name: 'Test wallet',
          keySource: 'software',
          createdAt: 1,
          seedPhraseKey: 'seed_wallet-1',
          accounts: [{ id: 'account-1', derivationIndex: 0 }]
        }
      ]
    })
    runtime.withWalletCoreLock = async () => {
      if (failRestore) throw new Error('core busy')
    }
    runtime.inspectWalletCredential = async () => ({
      status: 'valid',
      credential: { kind: 'seed', seedPhrase: 'alpha beta gamma' }
    })
    credentialSession.getProvisioningPassword = async () => 'test-only'

    assert.equal(await runtime.restoreFromCredentialSession('wallet-1', 'account-1'), true)
    const sameWallet = beginBlockedChallenge()
    await sameWallet.started
    assert.equal(await runtime.restoreFromCredentialSession('wallet-1', 'account-1'), true)
    sameWallet.release()
    const indices = await sameWallet.challenge
    assert.equal(indices.length, 2)
    assert.notEqual(indices[0], indices[1])

    const retry = beginBlockedChallenge()
    await retry.started
    failRestore = true
    await assert.rejects(runtime.restoreFromCredentialSession('wallet-1', 'account-1'), /core busy/)
    failRestore = false
    assert.equal(await runtime.restoreFromCredentialSession('wallet-1', 'account-1'), true)
    retry.release()
    assert.equal((await retry.challenge).length, 2)

    const locked = beginBlockedChallenge()
    await locked.started
    await runtime.lock()
    locked.release()
    await assert.rejects(locked.challenge, /Unable to verify this wallet backup/)
  } finally {
    releasePendingBinding()
    credentialSession.getCredentialBinding = originalGetBinding
    credentialSession.getProvisioningPassword = originalGetPassword
    useWalletStore.setState(originalState, true)
  }
})

for (const vendor of ['keystone', 'ledger']) {
  test(`${vendor} restores a cold runtime from an attested session without a software capsule`, async () => {
    const originalState = useWalletStore.getState()
    const originalEpoch = credentialSession.getUnlockEpoch
    const originalPassword = credentialSession.getProvisioningPassword
    const runtime = new BackgroundZcashWalletRuntime()
    let epoch = 'unlock-1'
    let completeInspection = async () => {}
    let restored = 0
    try {
      useWalletStore.setState({
        currentWalletId: 'hardware-wallet',
        currentAccountId: 'hardware-account',
        wallets: [
          {
            id: 'hardware-wallet',
            keySource: vendor,
            createdAt: 1,
            accounts: [{ id: 'hardware-account', derivationIndex: 0 }]
          }
        ]
      })
      credentialSession.getUnlockEpoch = async () => epoch
      credentialSession.getProvisioningPassword = async () => 'synthetic-password'
      runtime.inspectWalletCredential = async () => {
        await completeInspection()
        return { status: 'valid', credential: { kind: 'hardware', hw: {} } }
      }
      runtime.ensureWalletCoreAccount = async (walletId, accountId) => {
        assert.equal(walletId, 'hardware-wallet')
        assert.equal(accountId, 'hardware-account')
        assert.equal(runtime.getSessionPassword(), 'synthetic-password')
        restored++
      }

      assert.equal(runtime.isLocked(), true)
      assert.equal(
        await runtime.restoreFromCredentialSession('hardware-wallet', 'hardware-account'),
        true
      )
      assert.equal(runtime.isLocked(), false)
      assert.equal(restored, 1)

      runtime.beginLock()
      completeInspection = async () => {
        epoch = 'unlock-2'
      }
      assert.equal(
        await runtime.restoreFromCredentialSession('hardware-wallet', 'hardware-account'),
        false
      )
      assert.equal(runtime.isLocked(), true)

      completeInspection = async () => {
        runtime.beginLock()
      }
      assert.equal(
        await runtime.restoreFromCredentialSession('hardware-wallet', 'hardware-account'),
        false
      )
      assert.equal(runtime.getSessionPassword(), null)
      assert.equal(restored, 1)

      runtime.inspectWalletCredential = async () => ({ status: 'missing' })
      await assert.rejects(
        runtime.restoreFromCredentialSession('hardware-wallet', 'hardware-account'),
        /Hardware Wallet credential is unavailable/
      )
      assert.equal(runtime.isLocked(), true)
    } finally {
      credentialSession.getUnlockEpoch = originalEpoch
      credentialSession.getProvisioningPassword = originalPassword
      useWalletStore.setState(originalState, true)
    }
  })
}

function readWalletFactory(filename, name) {
  const source = ts.createSourceFile(
    filename,
    readFileSync(new URL(`../../../src/background/${filename}`, import.meta.url), 'utf8'),
    ts.ScriptTarget.Latest,
    true
  )
  const declaration = source.statements.find(
    statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name
  )
  assert.ok(declaration)
  return declaration.getText(source).replace(/^export /, '')
}

test('a switch cannot report success or schedule sync after reselecting its account', async () => {
  const factories = [
    readWalletFactory('network/zcash/zcash-account-operations.ts', 'createZcashAccountOperations'),
    readWalletFactory('accounts/account-switch.ts', 'createAccountSwitchHandlers')
  ]
  const compiled = ts.transpileModule(factories.join('\n'), {
    compilerOptions: { module: ts.ModuleKind.None, target: ts.ScriptTarget.ES2022 }
  }).outputText
  let active = {
    currentNetwork: 'mainnet',
    currentWalletId: 'wallet',
    currentAccountId: 'account',
    getWallet: () => ({ id: 'wallet' })
  }
  let markRestoring
  const restoring = new Promise(resolve => {
    markRestoring = resolve
  })
  let finishRestore
  const restored = new Promise(resolve => {
    finishRestore = resolve
  })
  const effects = []
  let onAccountChanged
  const dependencies = {
    withSyncPriority: operation => operation(),
    rehydrateWalletStore: async () => {},
    useWalletStore: {
      getState: () => active,
      subscribe: listener => {
        onAccountChanged = listener
      }
    },
    syncScheduler: {
      abortSync() {},
      waitForWalletSyncIdle: async () => true,
      onAccountSwitched: walletId => effects.push(walletId)
    },
    credentialSession: { hasUnlockSession: async () => true },
    backgroundZcashWalletRuntime: {
      initialize: async () => {},
      getNetwork: () => 'mainnet',
      getSessionPassword: () => true,
      ensureWalletCoreAccount: async () => {
        markRestoring()
        await restored
      }
    },
    switchActiveAccountPersistently: async () => ({ status: 'selected' }),
    pendingRequestsManager: { cancelExceptContext() {} },
    buildAccountKey: (...parts) => parts.join(':'),
    handleAccountSwitched: () => effects.push('notification')
  }
  const switchAccount = new Function(
    ...Object.keys(dependencies),
    `
    ${compiled}
    const { captureAccountSwitchCompletion } = createZcashAccountOperations({
      isRecoveryUnavailable: () => false
    });
    return createAccountSwitchHandlers({
      isLockCleanupPending: () => false,
      captureAccountSwitchCompletion,
      handleAccountSwitched
    }).handleSwitchWalletAccount;
    `
  )(...Object.values(dependencies))

  const select = accountId => {
    const previous = active
    active = { ...active, currentAccountId: accountId }
    onAccountChanged(active, previous)
  }

  const switched = assert.rejects(switchAccount('wallet', 'account'), /switch was superseded/i)
  await restoring
  select('other-account')
  select('account')
  finishRestore()
  await switched
  assert.deepEqual(effects, [])
})

function lockHarness({
  authenticate,
  zcashFails = false,
  workerFails = false,
  sessionFails = false,
  drain,
  reconcile,
  loadRestoreTarget = async () => ({ walletId: 'wallet', accountId: 'account', isHardware: false })
} = {}) {
  const state = {
    pauseDepth: 0,
    syncDrained: false,
    keystoneSigningCancelled: false,
    ledgerSigningCancelled: false,
    pendingRequestsCancelled: false,
    zcashLocked: true,
    sessionLocked: false,
    workerResetScope: null,
    workerRecreated: false,
    confidentialSessionsCleared: false,
    lockNotified: false,
    restoredTarget: null,
    bindings: []
  }
  const zcashError = new Error('Zcash cleanup failed')
  const lifecycle = new WalletSessionLifecycle({
    authenticate,
    async resumePendingCleanup() {},
    async refreshReceiptsWhenReady() {},
    accountContext: { runActiveOperation: operation => operation() },
    invalidateRecoveryScope() {},
    loadRestoreTarget,
    reconcileWalletBeforeLock: async () => reconcile,
    cancelKeystoneSigning() {
      state.keystoneSigningCancelled = true
    },
    async cancelLedgerSigning() {
      state.ledgerSigningCancelled = true
    },
    cancelPendingRequests() {
      state.pendingRequestsCancelled = true
    },
    sync: {
      abortSync() {},
      pauseForTx() {
        state.pauseDepth++
      },
      resumeAfterTx() {
        state.pauseDepth--
      },
      async waitForActiveSyncIdle() {
        await drain
        state.syncDrained = true
        return true
      }
    },
    runtime: {
      beginLock() {
        state.zcashLocked = true
      },
      isLocked: () => state.zcashLocked,
      async initialize() {},
      async lock() {
        if (zcashFails) throw zcashError
        state.zcashLocked = true
      },
      async restoreFromCredentialSession(walletId, accountId) {
        state.restoredTarget = [walletId, accountId]
        state.zcashLocked = false
        return true
      }
    },
    credentials: {
      hasUnlockSession: async () => !state.sessionLocked,
      async bindZcashCredential(walletId) {
        state.bindings.push(walletId)
        return !state.sessionLocked
      },
      async lock() {
        if (sessionFails) throw new Error('Session cleanup failed')
        state.sessionLocked = true
      }
    },
    async clearConfidentialSessions() {
      state.confidentialSessionsCleared = true
    },
    async recreateKeyringWorkers(scope) {
      state.workerResetScope = scope
      if (workerFails) throw new Error('Worker recreation failed')
      state.workerRecreated = true
    },
    hasOffscreenDocument: async () => true,
    async notifyWalletLocked() {
      state.lockNotified = true
    },
    async scheduleLockRetry() {},
    readLastActivityTime: async () => null,
    readAutoLockMs: async () => 0
  })
  return { lifecycle, state, zcashError }
}

test('wallet lock drains active sync before recreating workers when Zcash cleanup fails', async () => {
  let releaseDrain
  const drain = new Promise(resolve => {
    releaseDrain = resolve
  })
  const { lifecycle, state, zcashError } = lockHarness({ zcashFails: true, drain })
  const result = lifecycle.lock()
  const rejected = assert.rejects(result, error => error === zcashError)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(state.pauseDepth, 2)
  assert.equal(state.workerResetScope, null)
  releaseDrain()
  await rejected
  assert.equal(state.syncDrained, true)
  assert.equal(state.sessionLocked, true)
  assert.equal(state.workerRecreated, true)
  assert.equal(state.pauseDepth, 0)
  assert.equal(lifecycle.isLockCleanupPending, true)
})

for (const [functionName, expectedScope] of [
  ['lockRuntimeState', '__global_lock__'],
  ['resetAfterCredentialChange', '__password_change__']
]) {
  test(`${functionName} still locks the multichain session when Zcash cleanup fails`, async () => {
    const { lifecycle, state, zcashError } = lockHarness({ zcashFails: true })
    await assert.rejects(lifecycle[functionName](), error => error === zcashError)
    assert.equal(state.pendingRequestsCancelled, true)
    assert.equal(state.sessionLocked, true)
    assert.equal(state.workerRecreated, true)
    if (functionName === 'lockRuntimeState') {
      assert.equal(state.keystoneSigningCancelled, true)
      assert.equal(state.ledgerSigningCancelled, true)
      assert.equal(state.confidentialSessionsCleared, true)
    }
  })

  test(`${functionName} fails closed when the keyring Worker cannot be recreated`, async () => {
    const { lifecycle, state } = lockHarness({ workerFails: true })
    state.zcashLocked = false
    await assert.rejects(lifecycle[functionName](), /Unable to confirm/)
    assert.equal(state.zcashLocked, true)
    assert.equal(state.sessionLocked, true)
    assert.equal(state.workerResetScope, expectedScope)
    assert.equal(state.workerRecreated, false)
  })

  test(`${functionName} fails closed when session cleanup fails`, async () => {
    const { lifecycle, state } = lockHarness({ sessionFails: true })
    state.zcashLocked = false
    await assert.rejects(lifecycle[functionName](), /Unable to confirm/)
    assert.equal(state.zcashLocked, true)
    assert.equal(state.sessionLocked, false)
    assert.equal(state.workerRecreated, true)
  })
}

test('cold runtime restore shares one credential bind and leaves attestation intact', async () => {
  const { lifecycle, state } = lockHarness()
  assert.deepEqual(
    await Promise.all([
      lifecycle.restoreRuntimeFromSession(),
      lifecycle.restoreRuntimeFromSession()
    ]),
    [true, true]
  )
  assert.deepEqual(state.bindings, ['wallet'])
  assert.deepEqual(state.restoredTarget, ['wallet', 'account'])
  assert.equal(state.sessionLocked, false)
})

for (const operation of ['lock', 'resetAfterCredentialChange']) {
  test(`${operation} cancels cold restoration before it can bind a credential`, async () => {
    const target = Promise.withResolvers()
    const { lifecycle, state } = lockHarness({ loadRestoreTarget: () => target.promise })
    const restoring = lifecycle.restoreRuntimeFromSession()

    await lifecycle[operation]()
    target.resolve({ walletId: 'wallet', accountId: 'account', isHardware: false })

    assert.equal(await restoring, false)
    assert.deepEqual(state.bindings, [])
    assert.equal(state.restoredTarget, null)
    assert.equal(state.sessionLocked, true)
  })
}

test('wallet lock quiesces immediately and queued unlock waits for Worker cleanup', async () => {
  const reconciliation = Promise.withResolvers()
  const { lifecycle, state } = lockHarness({
    reconcile: reconciliation.promise,
    async authenticate() {
      assert.equal(state.workerResetScope, '__global_lock__')
      assert.equal(state.lockNotified, true)
      state.zcashLocked = false
      state.sessionLocked = false
      return { success: true }
    }
  })
  await lifecycle.restoreRuntimeFromSession()

  const locking = lifecycle.lock()
  const unlocked = lifecycle.unlockWallet('test-only')

  assert.equal(state.zcashLocked, true)
  assert.equal(lifecycle.isLockCleanupPending, true)
  assert.equal(await lifecycle.restoreRuntimeFromSession(), false)
  assert.equal(state.workerResetScope, null)
  reconciliation.resolve()
  await locking
  assert.deepEqual(await unlocked, { success: true })
  assert.equal(lifecycle.isLockCleanupPending, false)
  assert.equal(state.sessionLocked, false)
  assert.equal(state.pauseDepth, 0)
})

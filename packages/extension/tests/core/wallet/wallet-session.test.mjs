import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, test } from 'node:test'
import { generateMnemonic } from '@scure/bip39'
import { wordlist } from '@scure/bip39/wordlists/english'
import { nearImplicitAccountIdFromPublicKey } from '../../../src/core/chains/near/identifiers.ts'
import { nearMnemonicWordCount } from '../../../src/core/chains/near/mnemonic-create.ts'
import { shouldSyncImportedSoftwareWallet } from '../../../src/core/chains/near/mnemonic-import.ts'
import { isNewWalletFamilyEnabled } from '../../../src/core/chains/feature-runtime-policy.ts'
import { parseSelectedNetworkFamilies } from '../../../src/core/wallet/account-network-selection.ts'
import ts from 'typescript'
import { retainedWalletSwitchRoute } from '../../../src/core/wallet/retained-wallet-switch-route'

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
  { BackgroundZcashWalletRuntime },
  { SecureStorage },
  { useWalletStore },
  { credentialSession }
] = await Promise.all([
  import('../../../src/background/chains/zcash/zcash-wallet-runtime.ts'),
  import('../../../src/infrastructure/keyring/secure-storage.ts'),
  import('../../../src/store/wallet-store.ts'),
  import('../../../src/background/wallet/credential-session.ts')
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

const IMPORT_MNEMONIC = [...Array(11).fill('abandon'), 'about'].join(' ')

test('NEAR preview returns only addresses and a matching wallet without account discovery', async t => {
  const { previewSoftwareWalletAddresses, softwareWalletAddressPreviewMessage } =
    await import('../../../src/background/wallet/software-wallet-provisioning.ts')
  const previous = globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
  globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.near']
  t.after(() => {
    if (previous === undefined) delete globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
    else globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = previous
  })
  const fetch = t.mock.method(globalThis, 'fetch', async () => assert.fail('Unexpected discovery'))
  const publicKey = 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'
  const address = nearImplicitAccountIdFromPublicKey(publicKey)
  const addresses = [{ family: 'near', chainId: 'near:mainnet', address }]
  const existing = { walletId: 'wallet-1', walletName: 'Savings' }
  for (const [mnemonic, match] of [
    [IMPORT_MNEMONIC, existing],
    [IMPORT_MNEMONIC, null],
    [generateMnemonic(wordlist, 256), null]
  ]) {
    const result = await previewSoftwareWalletAddresses(
      { mnemonic, selectedNetworkFamilies: ['near'] },
      {
        matchExistingMnemonic: async () => match,
        importedNearAccountId: async () => 'quan001.near',
        deriveNearPreviewKeys: async () => ({ ed25519PublicKey: publicKey })
      }
    )
    const matchingWallet = match ? { ...match, nearAccountId: 'quan001.near' } : null
    assert.deepEqual(result, { status: 'ready', addresses, matchingWallet })
    assert.deepEqual(softwareWalletAddressPreviewMessage(result), { addresses, matchingWallet })
  }
  assert.equal(fetch.mock.callCount(), 0)
})

const provisioningSource = ts.transpileModule(
  readFileSync(
    new URL('../../../src/background/wallet/software-wallet-provisioning.ts', import.meta.url),
    'utf8'
  ),
  { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }
).outputText

function provisionWithDependencies(dependencies) {
  const modules = {
    '@/core/chains/near/mnemonic-create': { nearMnemonicWordCount },
    '@/core/chains/near/mnemonic-import': { shouldSyncImportedSoftwareWallet },
    '@/core/wallet/account-network-selection': { parseSelectedNetworkFamilies },
    '@/core/chains/feature-runtime-policy': { isNewWalletFamilyEnabled },
    '@/config/enabled-chain-feature-flags': {
      readEnabledChainFeatureFlags: () => ['chain.zcash', 'chain.evm', 'chain.bitcoin']
    },
    ...dependencies
  }
  const module = { exports: {} }
  new Function('require', 'module', 'exports', provisioningSource)(
    specifier => modules[specifier] ?? {},
    module,
    module.exports
  )
  return module.exports
}

test('additional software wallet provision succeeds after selecting a native account', async () => {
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
    '@/store/wallet-store': {
      rehydrateWalletStore: async () => {},
      useWalletStore: { getState: () => state }
    },
    '@/infrastructure/keyring/multichain/canonical-mnemonic-generator': {},
    '@/infrastructure/keyring/multichain/background-transport': {},
    './credential-session': {
      credentialSession: {
        hasUnlockSession: async () => true,
        getProvisioningPassword: async () => 'synthetic-password',
        holdDescriptorRemoval() {},
        releaseDescriptorRemoval() {},
        unlock: async () => ({ unlockedCredentials: [] }),
        bindZcashCredential: async () => true,
        lock: async () => {
          credentialLocked = true
        }
      }
    },
    '../sync/sync-scheduler': {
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
    '@/infrastructure/chains/near/account-choice-session': {
      takeNearMnemonicCreateKind: async () => null,
      takeNearMnemonicImportChoice: async () => null
    },
    '../chains/near/near-mnemonic-create': {
      prepareMnemonicNearAccount: async () => ({ finish: () => 'congratulations' })
    },
    '../chains/near/near-mnemonic-import': {
      prepareImportedMnemonicNearAccount: async () => 'congratulations'
    }
  }
  const { addSoftwareWallet } = provisionWithDependencies(dependencies)
  const result = await addSoftwareWallet(
    {
      mode: 'import',
      mnemonic: IMPORT_MNEMONIC,
      accountName: 'Imported'
    },
    runtime
  )

  assert.equal(result.walletId, 'imported-wallet')
  assert.equal(credentialLocked, false)

  const created = await addSoftwareWallet(
    {
      mode: 'create',
      mnemonic: IMPORT_MNEMONIC,
      accountName: 'Created',
      selectedNetworkFamilies: ['evm', 'bitcoin']
    },
    runtime
  )
  assert.equal(created.walletId, 'created-wallet')
  assert.deepEqual(createdFamilies, ['evm', 'bitcoin'])
  assert.equal(syncRequests, 1)
})

test('software account creation cannot commit after a lock and same-password unlock', async ({
  mock
}) => {
  const { credentialLifecycle } =
    await import('../../../src/background/wallet/credential-lifecycle.ts')
  const originalState = useWalletStore.getState()
  const runtime = new BackgroundZcashWalletRuntime()
  const walletId = 'software-wallet'
  const password = 'synthetic-password'
  const accounts = [{ id: 'existing', derivationIndex: 0 }]
  try {
    useWalletStore.setState({ wallets: [{ id: walletId, accounts }] })
    runtime.setSessionPassword(password)
    mock.method(credentialLifecycle, 'loadWalletSeedPhrase', async () => 'synthetic-seed')
    const provision = mock.method(credentialLifecycle, 'provisionSoftware', async () => {})
    runtime.withOccupiedDerivationIndexes = async (_walletId, _core, read) =>
      read({ liveIndexes: [0], reservedIndexes: [], wasmIndexes: [0] })
    runtime.getOrCreateWalletCore = () => ({
      getAddresses: async () => ({ transparent: 't-test', shielded: 'u-test' }),
      getLatestBlock: async () => 3_000_000,
      createAccount: async () => {
        runtime.beginLock()
        runtime.setSessionPassword(password)
      }
    })
    await assert.rejects(
      runtime.addNewAccountAuthoritatively(walletId, 'New account', { expectedDerivationIndex: 7 }),
      /Wallet changed or locked/
    )
    assert.equal(provision.mock.callCount(), 0)
    assert.deepEqual(useWalletStore.getState().getWallet(walletId).accounts, accounts)
  } finally {
    useWalletStore.setState(originalState, true)
  }
})

const COMMITTED_EPOCH = 'global-unlock:committed'

function loadSoftwareWalletProvisioning(options = {}) {
  const walletId = options.walletId ?? 'imported-wallet'
  const state = {
    wallets: options.primary ? [] : [{ id: 'retained-wallet' }],
    currentWalletId: options.primary ? null : 'retained-wallet',
    getWallet: id =>
      id === walletId
        ? { id, keySource: 'seed', accounts: [{ id: `${walletId}-account`, derivationIndex: 0 }] }
        : null
  }
  const observed = {
    credentialLocked: false,
    runtimeLockCount: 0,
    stagedWordCount: null,
    metadataAttempts: 0
  }
  const runtime = {
    initialize: async () => {},
    getSessionPassword: () => (options.primary ? null : 'synthetic-password'),
    unlock: async () => {
      state.currentWalletId = walletId
      return { success: true }
    },
    importWallet: async () => {
      state.wallets = [{ id: walletId }]
      state.currentWalletId = walletId
    },
    addImportedWallet: async () => {
      state.wallets = [...state.wallets, { id: walletId }]
      state.currentWalletId = walletId
      return { walletId }
    },
    lock: async () => {
      observed.runtimeLockCount++
    }
  }
  const dependencies = {
    '@/core/wallet/hardware-wallet-data': { isZcashHardwareKeySource: () => false },
    '@scure/bip39': { validateMnemonic: () => true },
    '@scure/bip39/wordlists/english': { wordlist: [] },
    '@/store/wallet-store': {
      rehydrateWalletStore: async () => {},
      useWalletStore: { getState: () => state }
    },
    '@/infrastructure/keyring/multichain/canonical-mnemonic-generator': {},
    '@/infrastructure/keyring/multichain/background-transport': {},
    './credential-lifecycle': {
      credentialLifecycle: { assertWalletSetupAvailable: async () => {} }
    },
    './credential-session': {
      credentialSession: {
        hasUnlockSession: async () => true,
        getProvisioningPassword: async () => 'synthetic-password',
        getUnlockEpoch: async () => options.unlockEpoch ?? COMMITTED_EPOCH,
        holdDescriptorRemoval() {},
        releaseDescriptorRemoval() {},
        unlock: async () => ({
          unlockedCredentials: [],
          globalUnlockEpoch: COMMITTED_EPOCH
        }),
        bindZcashCredential: async () => options.bindZcashCredential ?? true,
        lock: async () => {
          observed.credentialLocked = true
        }
      }
    },
    '../sync/sync-scheduler': {
      syncScheduler: {
        pauseForTx() {},
        abortSync() {},
        resumeAfterTx() {},
        onRequestSync() {}
      }
    },
    '@/core/wallet/account-name': { normalizeAccountName: name => name },
    '@/infrastructure/chains/near/account-choice-session': {
      takeNearMnemonicCreateKind: async () => null,
      takeNearMnemonicImportChoice: async () => ({
        kind: 'discovered',
        accountId: 'alice.near',
        mlDsaFullAccess: false
      }),
      stageNearImportAccountPage: async wordCount => {
        observed.stagedWordCount = wordCount
      }
    },
    '../chains/near/near-mnemonic-create': {
      prepareMnemonicNearAccount: async () => ({ finish: () => 'congratulations' })
    },
    '../chains/near/near-mnemonic-import': {
      prepareImportedMnemonicNearAccount:
        options.prepareImportedMnemonicNearAccount ?? (async () => 'congratulations')
    },
    './incognito-setup-retention': {
      restoreAccountIncognitoSetup: async () => {}
    },
    '@/lib/logger': { logger: { warn() {} } }
  }
  return { module: provisionWithDependencies(dependencies), runtime, observed, state, walletId }
}

test('imported wallet stays unlocked when network metadata sync fails after the session is committed', async () => {
  const loaded = loadSoftwareWalletProvisioning()
  const result = await loaded.module.addSoftwareWallet(
    {
      mode: 'import',
      mnemonic: IMPORT_MNEMONIC,
      accountName: 'Imported'
    },
    loaded.runtime,
    async () => {
      loaded.observed.metadataAttempts++
      throw new Error('metadata unavailable')
    }
  )

  assert.equal(result.walletId, 'imported-wallet')
  assert.equal(loaded.observed.credentialLocked, false)
  assert.equal(loaded.observed.runtimeLockCount, 1)
  assert.equal(loaded.observed.metadataAttempts, 2)
  assert.equal(loaded.state.currentWalletId, 'imported-wallet')
})

test('primary import stays unlocked when network metadata sync fails after the session is committed', async () => {
  const loaded = loadSoftwareWalletProvisioning({ primary: true, walletId: 'primary-wallet' })
  const result = await loaded.module.provisionPrimarySoftwareWallet(
    {
      mode: 'import',
      mnemonic: IMPORT_MNEMONIC,
      password: 'synthetic-password',
      accountName: 'Imported'
    },
    loaded.runtime,
    async () => {
      loaded.observed.metadataAttempts++
      throw new Error('metadata unavailable')
    }
  )

  assert.equal(result.walletId, 'primary-wallet')
  assert.equal(loaded.observed.credentialLocked, false)
  assert.equal(loaded.observed.runtimeLockCount, 0)
  assert.equal(loaded.observed.metadataAttempts, 2)
})

test('NEAR setup failure keeps the imported wallet unlocked and stages the account page', async () => {
  const loaded = loadSoftwareWalletProvisioning({
    prepareImportedMnemonicNearAccount: async () => {
      throw new Error('NEAR setup failed')
    }
  })
  const result = await loaded.module.addSoftwareWallet(
    {
      mode: 'import',
      mnemonic: IMPORT_MNEMONIC,
      accountName: 'Imported'
    },
    loaded.runtime
  )

  assert.equal(result.nearCreateRoute, 'named')
  assert.equal(loaded.observed.credentialLocked, false)
  assert.equal(loaded.observed.stagedWordCount, 12)
})

test('Zcash bind failure still locks the wallet after import', async () => {
  const loaded = loadSoftwareWalletProvisioning({ bindZcashCredential: false })
  await assert.rejects(
    loaded.module.addSoftwareWallet(
      {
        mode: 'import',
        mnemonic: IMPORT_MNEMONIC,
        accountName: 'Imported'
      },
      loaded.runtime
    ),
    /Unable to bind the Zcash credential session/
  )
  assert.equal(loaded.observed.credentialLocked, true)
})

test('a changed unlock epoch still locks the wallet when metadata sync fails', async () => {
  const loaded = loadSoftwareWalletProvisioning({ unlockEpoch: 'global-unlock:other' })
  await assert.rejects(
    loaded.module.addSoftwareWallet(
      {
        mode: 'import',
        mnemonic: IMPORT_MNEMONIC,
        accountName: 'Imported'
      },
      loaded.runtime,
      async () => {
        throw new Error('metadata unavailable')
      }
    ),
    /metadata unavailable/
  )
  assert.equal(loaded.observed.credentialLocked, true)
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
    import('../../../src/background/hardware/wallet-provisioning.ts'),
    import('../../../src/background/chains/zcash/zcash-wallet-runtime.ts'),
    import('../../../src/core/wallet/hardware-wallet-data.ts'),
    import('../../../src/background/wallet/credential-lifecycle.ts'),
    import('../../../src/background/sync/sync-scheduler.ts')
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
  const projected = { transparent: 't1test', shielded: 'u1test', fullUnified: 'u1full' }
  const credential = createLedgerHardwareCredential({
    ufvk: 'uview1ledgerfixture',
    accountHdIndex: 0,
    deviceModel: 'nanoX',
    deviceName: 'Ledger Nano X'
  })
  let walletId
  let imported

  try {
    globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = ['chain.zcash']
    useWalletStore.setState({ wallets: [retained], currentWalletId: null, currentAccountId: null })
    assert.equal(runtime.isLocked(), true)
    const writes = mock.method(storage, 'set', async () => {})
    mock.method(credentialLifecycle, 'getActiveWalletSetMode', async () => 'native-v2-mixed')
    mock.method(credentialLifecycle, 'inspectWalletCredential', async (id, hardware, supplied) => {
      assert.equal(supplied, password)
      if (!hardware && id === retained.id)
        return { status: 'valid', data: { seedPhrase: 'test-only' } }
      if (hardware && id === walletId && imported) return { status: 'valid', data: imported }
      return { status: 'missing' }
    })
    mock.method(credentialLifecycle, 'provisionLedgerHardware', async input => {
      assert.equal(useWalletStore.getState().getWallet(walletId), undefined)
      assert.equal(input.password, password)
      assert.equal(input.credential.schemaVersion, 3)
      assert.equal(input.credential.accountExport.accounts[0].ufvk, credential.accountExport.ufvk)
      assert.deepEqual(input.zcashProjection.addresses, projected)
      imported = input.credential
      return {
        status: 'committed',
        generationId: 'ledger-generation',
        transactionId: 'ledger-create',
        keyDomainId: walletId,
        accountIds: [input.zcashProjection.accountId]
      }
    })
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
    mock.method(runtime, 'getOrCreateWalletCore', id => {
      walletId = id
      return {
        async initialize() {},
        async createAccountFromUfvk({ birthdayHeight }) {
          assert.equal(runtime.isLocked(), false)
          assert.equal(useWalletStore.getState().currentWalletId, retained.id)
          assert.equal(birthdayHeight, 2_000_000)
          return 0
        },
        async getUnifiedAddresses() {
          return projected
        },
        async getAccountBirthday() {
          return 2_000_000
        }
      }
    })

    const result = await provisionHardwareWallet(
      { credential, displayName: 'Ledger', birthdayHeight: 2_000_000 },
      'ledger'
    )

    assert.match(result.keyDomainId, /^wallet:ledger-v3:/)
    assert.equal(useWalletStore.getState().currentWalletId, result.keyDomainId)
    assert.equal(useWalletStore.getState().currentAccountId, result.accountIds[0])
    assert.equal(
      writes.mock.calls.some(call =>
        Object.keys(call.arguments[0]).some(key => key.startsWith('hw_'))
      ),
      false
    )
    assert.equal(runtime.isLocked(), false)
    assert.equal(lockCredentialSession.mock.callCount(), 0)
  } finally {
    runtime.beginLock()
    useWalletStore.setState(originalState, true)
    if (originalChainFlags === undefined) delete globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__
    else globalThis.__ENABLED_CHAIN_FEATURE_FLAGS__ = originalChainFlags
  }
})

test('a bound software session derives public addresses for both the active and target networks', async context => {
  const { getWorkerClient, removeWorkerClient } =
    await import('../../../src/infrastructure/worker/client.ts')
  const runtime = new BackgroundZcashWalletRuntime()
  const originalState = useWalletStore.getState()
  const walletId = 'wallet-network-selection'
  context.after(() => {
    removeWorkerClient(walletId)
    useWalletStore.setState(originalState, true)
  })
  useWalletStore.setState({
    wallets: [
      { id: walletId, keySource: 'software', accounts: [{ id: 'child', derivationIndex: 3 }] }
    ]
  })
  context.mock.method(getWorkerClient(walletId), 'getSessionAddresses', async (index, network) => ({
    transparent: `${network}-${index}`,
    unified: 'shielded'
  }))
  for (const network of ['mainnet', 'testnet']) {
    const addresses = await runtime.deriveSoftwareWalletAddresses(walletId, network)
    assert.equal(addresses.child.transparent, `${network}-3`)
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
    const hardwareAccount = {
      id: 'hardware-account',
      derivationIndex: 0,
      addresses: { transparent: '', shielded: '' }
    }
    try {
      useWalletStore.setState({
        currentWalletId: 'hardware-wallet',
        currentAccountId: 'hardware-account',
        wallets: [
          {
            id: 'hardware-wallet',
            keySource: vendor,
            createdAt: 1,
            accounts: [hardwareAccount]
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
        false
      )
      assert.equal(restored, 0)
      hardwareAccount.addresses = { transparent: 't1-fixture', shielded: 'u1-fixture' }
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

      for (const interrupt of [
        () => runtime.beginLock(),
        () => useWalletStore.setState({ currentWalletId: null, currentAccountId: null })
      ]) {
        completeInspection = interrupt
        assert.equal(
          await runtime.restoreFromCredentialSession('hardware-wallet', 'hardware-account'),
          false
        )
        assert.equal(runtime.getSessionPassword(), null)
        assert.equal(restored, 1)
      }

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

const lockFunctionNames = [
  'performWalletLockState',
  'performKeyringRuntimesResetAfterCredentialChange'
]
const accountOperationsSource = ts.createSourceFile(
  'background/account/account-operations.ts',
  readFileSync(
    new URL('../../../src/background/account/account-operations.ts', import.meta.url),
    'utf8'
  ),
  ts.ScriptTarget.Latest,
  true
)
const sessionTransitionsSource = ts.createSourceFile(
  'background/wallet/session-transitions.ts',
  readFileSync(
    new URL('../../../src/background/wallet/session-transitions.ts', import.meta.url),
    'utf8'
  ),
  ts.ScriptTarget.Latest,
  true
)
const deviceInteractionsSource = ts.createSourceFile(
  'background/bootstrap/device-interactions.ts',
  readFileSync(
    new URL('../../../src/background/bootstrap/device-interactions.ts', import.meta.url),
    'utf8'
  ),
  ts.ScriptTarget.Latest,
  true
)

test('a switch cannot report success or schedule sync after reselecting its account', async () => {
  const switchFunctions = [
    'createZcashRecoveryScope',
    'captureAccountSwitchCompletion',
    'handleSwitchWalletAccount'
  ].map(name => {
    const declaration = accountOperationsSource.statements.find(
      statement => ts.isFunctionDeclaration(statement) && statement.name?.text === name
    )
    assert.ok(declaration)
    return declaration.getText(accountOperationsSource).replace(/^export\s+/, '')
  })
  const compiled = ts.transpileModule(switchFunctions.join('\n'), {
    compilerOptions: { module: ts.ModuleKind.None, target: ts.ScriptTarget.ES2022 }
  }).outputText
  const active = {
    currentNetwork: 'mainnet',
    currentWalletId: 'wallet',
    currentAccountId: 'account',
    getWallet: () => ({ id: 'wallet', accounts: [{ id: 'account' }] }),
    getAccount: () => undefined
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
  const dependencies = {
    withSyncPriority: operation => operation(),
    rehydrateWalletStore: async () => {},
    waitForAccountDataHydration: async () => {},
    useWalletStore: { getState: () => active },
    syncScheduler: {
      onAccountSwitched: walletId => effects.push(walletId)
    },
    credentialSession: { hasUnlockSession: async () => true },
    backgroundZcashWalletRuntime: {
      initialize: async () => {},
      canSwitchDuringSync: () => false,
      getNetwork: () => 'mainnet',
      isLocked: () => false
    },
    switchActiveAccountPersistently: async () => ({ status: 'selected' }),
    pendingRequestsManager: { cancelExceptContext() {} },
    buildAccountKey: (...parts) => parts.join(':'),
    handleAccountSwitched: async () => {
      markRestoring()
      await restored
    },
    walletStorageRepository: {
      getActivePointer: async () => null,
      getSnapshot: async () => null
    },
    retainedWalletSwitchRoute,
    isAccountNetworkEnabled: () => false,
    isZcashHardwareKeySource: () => false,
    backgroundState: {
      networkRestartRequired: false,
      walletLockCleanupPending: false,
      zcashRecoveryScopeVersion: 0
    }
  }
  const { switchAccount, select } = new Function(
    'active',
    ...Object.keys(dependencies),
    `
    ${compiled}
    return {
      switchAccount: handleSwitchWalletAccount,
      select(accountId) {
        active.currentAccountId = accountId;
        backgroundState.zcashRecoveryScopeVersion++;
      }
    };
    `
  )(active, ...Object.values(dependencies))

  const switched = assert.rejects(switchAccount('wallet', 'account'), /switch was superseded/i)
  await restoring
  select('other-account')
  select('account')
  finishRestore()
  await switched
  assert.deepEqual(effects, [])
})

const lockDeclarations = [
  ...sessionTransitionsSource.statements.filter(
    statement =>
      ts.isFunctionDeclaration(statement) && lockFunctionNames.includes(statement.name?.text)
  ),
  ...deviceInteractionsSource.statements.filter(
    statement =>
      ts.isFunctionDeclaration(statement) && statement.name?.text === 'cancelDeviceInteractions'
  )
]
assert.equal(lockDeclarations.length, lockFunctionNames.length + 1)
const compiledLockFunctions = lockDeclarations
  .map(declaration => {
    const source = lockFunctionNames.includes(declaration.name?.text)
      ? sessionTransitionsSource
      : deviceInteractionsSource
    return ts.transpileModule(declaration.getText(source).replace(/^export\s+/, ''), {
      compilerOptions: { module: ts.ModuleKind.None, target: ts.ScriptTarget.ES2022 }
    }).outputText
  })
  .join('\n')

function lockHarness({
  zcashFails = false,
  workerFails = false,
  sessionFails = false,
  drain
} = {}) {
  const state = {
    syncPaused: false,
    mempoolStopped: false,
    syncDrained: false,
    privateSetupCancelled: false,
    keystoneSigningCancelled: false,
    ledgerSigningCancelled: false,
    swapsInvalidated: false,
    notifiedListeners: new Set(),
    zcashLocked: false,
    sessionLocked: false,
    workerRecreateAttempted: false,
    workerRecreated: false,
    confidentialSessionsCleared: false
  }
  const zcashError = new Error('Zcash cleanup failed')
  const dependencies = {
    mempool: {
      stop() {
        state.mempoolStopped = true
      }
    },
    cancelIncognitoDeviceRequests() {
      state.privateSetupCancelled = true
    },
    cancelAllKeystoneEvmSigning() {
      state.keystoneSigningCancelled = true
    },
    async cancelAllLedgerSigning() {
      state.ledgerSigningCancelled = true
    },
    backgroundState: {
      swapActions: {
        async invalidate() {
          state.swapsInvalidated = true
        }
      },
      multichainSessionDAppHandler: {
        async notifyAllSessionsChanged() {
          state.sessionsNotified = true
        }
      }
    },
    async notifyEvmAccountsChanged() {
      state.evmNotified = true
    },
    accountNotifications: ['first', 'second'].map(listener => ({
      async notify() {
        state.notifiedListeners.add(listener)
      }
    })),
    pendingRequestsManager: {
      cancelAll() {
        state.approvalsCancelled = true
      }
    },
    syncScheduler: {
      abortSync() {},
      pauseForTx() {
        state.syncPaused = true
      },
      resumeAfterTx() {
        state.syncPaused = false
      },
      async waitForActiveSyncIdle() {
        await drain
        state.syncDrained = true
        return true
      }
    },
    backgroundZcashWalletRuntime: {
      async lock() {
        if (zcashFails) throw zcashError
        state.zcashLocked = true
      }
    },
    credentialSession: {
      async lock() {
        if (sessionFails) throw new Error('Session cleanup failed')
        state.sessionLocked = true
      }
    },
    async clearNoirAccountToken() {},
    confidentialFundingStore: {
      async clearAllSessions() {
        state.confidentialSessionsCleared = true
      }
    },
    async forwardKeyringRpcToOffscreen() {
      state.workerRecreateAttempted = true
      if (workerFails) throw new Error('Worker recreation failed')
      state.workerRecreated = true
    },
    chrome: {
      offscreen: {
        async hasDocument() {
          return true
        }
      }
    },
    dappHandler: {
      async notifyAccountsChanged(accounts) {
        state.zcashAccounts = accounts
      },
      clearPermissions() {
        state.permissionsCleared = true
      }
    }
  }
  const functions = new Function(
    ...Object.keys(dependencies),
    `${compiledLockFunctions}\nreturn { ${lockFunctionNames.join(', ')} }`
  )(...Object.values(dependencies))
  return { functions, state, zcashError }
}

test('wallet lock cancels pending approvals and notifies all registered account and session listeners', async () => {
  const { functions, state } = lockHarness()
  await functions.performWalletLockState()
  assert.equal(state.approvalsCancelled, true)
  assert.equal(state.permissionsCleared, true)
  assert.deepEqual(state.zcashAccounts, [])
  assert.equal(state.evmNotified, true)
  assert.deepEqual(state.notifiedListeners, new Set(['first', 'second']))
  assert.equal(state.sessionsNotified, true)
})

test('wallet lock drains active sync before recreating workers when Zcash cleanup fails', async () => {
  let releaseDrain
  const drain = new Promise(resolve => {
    releaseDrain = resolve
  })
  const { functions, state, zcashError } = lockHarness({ zcashFails: true, drain })
  const result = functions.performWalletLockState()
  assert.equal(state.mempoolStopped, true)
  const rejected = assert.rejects(result, error => error === zcashError)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(state.syncPaused, true)
  assert.equal(state.workerRecreateAttempted, false)
  releaseDrain()
  await rejected
  assert.equal(state.syncDrained, true)
  assert.equal(state.sessionLocked, true)
  assert.equal(state.workerRecreated, true)
  assert.equal(state.syncPaused, false)
})

for (const functionName of lockFunctionNames) {
  test(`${functionName} still locks the multichain session when Zcash cleanup fails`, async () => {
    const { functions, state, zcashError } = lockHarness({ zcashFails: true })
    await assert.rejects(functions[functionName](), error => error === zcashError)
    assert.equal(state.sessionLocked, true)
    assert.equal(state.workerRecreated, true)
    if (functionName === 'performWalletLockState') {
      assert.equal(state.swapsInvalidated, true)
      assert.equal(state.privateSetupCancelled, true)
      assert.equal(state.keystoneSigningCancelled, true)
      assert.equal(state.ledgerSigningCancelled, true)
      assert.equal(state.confidentialSessionsCleared, true)
    }
  })

  test(`${functionName} fails closed when the keyring Worker cannot be recreated`, async () => {
    const { functions, state } = lockHarness({ workerFails: true })
    await assert.rejects(functions[functionName](), /Unable to confirm/)
    assert.equal(state.zcashLocked, true)
    assert.equal(state.sessionLocked, true)
    assert.equal(state.workerRecreateAttempted, true)
    assert.equal(state.workerRecreated, false)
  })

  test(`${functionName} fails closed when session cleanup fails`, async () => {
    const { functions, state } = lockHarness({ sessionFails: true })
    await assert.rejects(functions[functionName](), /Unable to confirm/)
    assert.equal(state.zcashLocked, true)
    assert.equal(state.sessionLocked, false)
    assert.equal(state.workerRecreated, true)
  })
}

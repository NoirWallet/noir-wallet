import { getZcashChainId } from '@/core/chains/registry'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { dappHandler } from '../../dapp/dapp-handler'
import { dispatchDAppChainRequest } from '../../dapp/dapp-network'
import { createDAppSessionScope, ZCASH_SESSION_METHODS } from '../../dapp/dapp-session-capabilities'
import type { FamilyRuntime } from '../runtime-bindings'
import { ZCASH_TRANSACTION_MONITOR_ALARM, zcashTxMonitor } from './zcash-tx-monitor'
import { backgroundZcashWalletRuntime as wallet } from './zcash-wallet-runtime'

const walletCapabilities = {
  accounts: Object.freeze({
    addNewAccountAuthoritatively: wallet.addNewAccountAuthoritatively.bind(wallet),
    canSwitchDuringSync: wallet.canSwitchDuringSync.bind(wallet),
    getNetwork: wallet.getNetwork.bind(wallet),
    getReadyAccountCore: wallet.getReadyAccountCore.bind(wallet),
    getSessionPassword: wallet.getSessionPassword.bind(wallet),
    initialize: wallet.initialize.bind(wallet),
    isLocked: wallet.isLocked.bind(wallet),
    isWalletSyncing: wallet.isWalletSyncing.bind(wallet),
    lock: wallet.lock.bind(wallet),
    needsSyncCredential: wallet.needsSyncCredential.bind(wallet),
    previewNextSoftwareAccount: wallet.previewNextSoftwareAccount.bind(wallet),
    previewSoftwareAccountAtIndex: wallet.previewSoftwareAccountAtIndex.bind(wallet),
    previewZcashUnifiedAddresses: wallet.previewZcashUnifiedAddresses.bind(wallet),
    readSoftwareAccountDraft: wallet.readSoftwareAccountDraft.bind(wallet),
    restoreFromCredentialSession: wallet.restoreFromCredentialSession.bind(wallet),
    resyncZcashWallet: wallet.resyncZcashWallet.bind(wallet),
    switchAccountAuthoritatively: wallet.switchAccountAuthoritatively.bind(wallet),
    synchronizeActiveWalletFromStore: wallet.synchronizeActiveWalletFromStore.bind(wallet),
    unlock: wallet.unlock.bind(wallet)
  }),
  session: Object.freeze({
    beginLock: wallet.beginLock.bind(wallet),
    getCurrentAccount: wallet.getCurrentAccount.bind(wallet),
    isLocked: wallet.isLocked.bind(wallet),
    lock: wallet.lock.bind(wallet),
    unlock: wallet.unlock.bind(wallet),
    waitForAccountReady: wallet.waitForAccountReady.bind(wallet)
  }),
  provisioning: Object.freeze({
    addImportedWallet: wallet.addImportedWallet.bind(wallet),
    addNewWallet: wallet.addNewWallet.bind(wallet),
    establishProvisioningPasswordForEmptyRetainedInventory:
      wallet.establishProvisioningPasswordForEmptyRetainedInventory.bind(wallet),
    findMatchingUnlockedMnemonic: wallet.findMatchingUnlockedMnemonic.bind(wallet),
    getSessionPassword: wallet.getSessionPassword.bind(wallet),
    importWallet: wallet.importWallet.bind(wallet),
    initialize: wallet.initialize.bind(wallet),
    lock: wallet.lock.bind(wallet),
    unlock: wallet.unlock.bind(wallet)
  }),
  cleanup: Object.freeze({
    ensureWalletCoreAccount: wallet.ensureWalletCoreAccount.bind(wallet),
    finishAccountRemovalCleanup: wallet.finishAccountRemovalCleanup.bind(wallet),
    getNetwork: wallet.getNetwork.bind(wallet),
    getSessionPassword: wallet.getSessionPassword.bind(wallet),
    initialize: wallet.initialize.bind(wallet),
    isLocked: wallet.isLocked.bind(wallet),
    lock: wallet.lock.bind(wallet),
    removeAccountAuthoritatively: wallet.removeAccountAuthoritatively.bind(wallet),
    removeWalletAuthoritatively: wallet.removeWalletAuthoritatively.bind(wallet),
    resetWalletDataAuthoritatively: wallet.resetWalletDataAuthoritatively.bind(wallet),
    verifyWalletBackupForRemoval: wallet.verifyWalletBackupForRemoval.bind(wallet)
  }),
  networkMetadata: Object.freeze({
    deriveSoftwareWalletAddresses: wallet.deriveSoftwareWalletAddresses.bind(wallet)
  })
}

export const zcashRuntime: FamilyRuntime & typeof walletCapabilities = {
  ...walletCapabilities,
  enabled: true,
  monitor: {
    phase: 'startup',
    alarm: ZCASH_TRANSACTION_MONITOR_ALARM,
    current: () => zcashTxMonitor,
    onError: console.warn
  },
  mount: () => () => [
    createDAppSessionScope(
      {
        family: 'zcash',
        chainId: getZcashChainId(DEFAULT_NETWORK),
        chainName: DEFAULT_NETWORK === 'mainnet' ? 'Zcash' : 'Zcash Testnet',
        iconChain: 'zec',
        methods: ZCASH_SESSION_METHODS,
        invoke: dispatchDAppChainRequest.bind(null, 'zcash')
      },
      dappHandler,
      { revalidateAllSelections: true }
    )
  ]
}

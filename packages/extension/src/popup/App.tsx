import { lazy, Suspense, useEffect, useRef, type ReactNode } from 'react'
import { Navigate } from 'react-router-dom'
import { useTranslation } from '@/i18n'
import { defaultProvider } from '@/config/private-transport'
import { ToastContainer } from './components/common/ToastContainer'
import { TransportTunnelNotice } from './components/shell/TransportTunnelNotice'
import { TestnetModeBanner } from './components/shell/TestnetModeBanner'
import { RouterProvider, Routes, Route, useLocation, useNavigate } from './provider/Router'
import { SecretPhraseBackupBanner } from './components/shell/SecretPhraseBackupBanner'
import { ModalProvider } from './provider/ModalManager'
import { DialogProvider } from './hooks/useDialog'
import { RouteLoadingSkeleton } from './components/common/RouteLoadingSkeleton'
import { WalletInitializing, WalletStartupRetry } from './components/ui/wallet-initializing'
import { useAppRouting } from './hooks/useAppRouting'
import { useAccountSwitch } from './hooks/useAccountSwitch'
import { usePersistedExtensionContextSync } from './hooks/usePersistedExtensionContextSync'
import { useWalletSurfaceNavigation } from './hooks/useWalletSurfaceNavigation'
import { useBonsaiEnabled } from './hooks/usePortfolioSnapshot'
import { ZcashFundingLabelsContext } from './components/zcash/ZcashFundingBadge'
import { bonsaiFundingLabels, zcashFundingLabels } from './services/account-network-presentation'
import { useWalletStore } from '@/store/wallet-store'
import {
  connectExtensionPromptSurface,
  isExtensionPromptPath,
  reportExtensionPromptRoute
} from './services/extension-prompt-surface'
import { resolveLegacyShieldFundsPath } from './services/home-navigation'
import { LedgerSigningHost } from './components/hardware/LedgerSigningHost'

// Pages
import { Home } from './pages/Home'

// Onboarding Pages
import { Welcome } from './pages/onboarding/Welcome'
import { Password } from './pages/onboarding/Password'
import { SecureWallet } from './pages/onboarding/SecureWallet'
import { ViewPhrase } from './pages/onboarding/ViewPhrase'
import { ConfirmPhrase } from './pages/onboarding/ConfirmPhrase'
import { Congratulations } from './pages/onboarding/Congratulations'
import { NearNamedAccountPage } from './pages/near/NearNamedAccountPage'
import { ImportWordCount } from './pages/onboarding/ImportWordCount'
import { CreateWordCount } from './pages/onboarding/CreateWordCount'
import { ImportWallet } from './pages/onboarding/ImportWallet'
import { ImportAccounts } from './pages/onboarding/ImportAccounts'
import { ImportPassword } from './pages/onboarding/ImportPassword'
import { Unlock } from './pages/onboarding/Unlock'

// Account Pages
import { AccountList } from './pages/account/AccountList'
import { AccountDetail } from './pages/account/AccountDetail'
import { ManageAccountNetworks } from './pages/account/ManageAccountNetworks'
import { AddressesList } from './pages/account/AddressesList'
import { ZcashSettings } from './pages/account/ZcashSettings'
import { ImportPrivateKey } from './pages/account/ImportPrivateKey'
import { ExportPrivateKey } from './pages/account/ExportPrivateKey'
import { ExportViewingKey } from './pages/account/ExportViewingKey'
import { NearAccessKeysPage } from './pages/near/access-keys/NearAccessKeysPage'
import { NearAccessKeyAddPage } from './pages/near/access-keys/NearAccessKeyAddPage'
import { NearAccessKeyImportPage } from './pages/near/access-keys/NearAccessKeyImportPage'
import { NearAccessKeyExportPage } from './pages/near/access-keys/NearAccessKeyExportPage'

// Transaction Pages
import { Send } from './pages/transactions/Send'
import { DepositWithdraw } from './pages/transactions/DepositWithdraw'
import { ShieldFundsPage, UnshieldFundsPage } from './pages/transactions/ShieldFunds'
import { QuantumSafeMigrationPage } from './pages/transactions/QuantumSafeMigration'
import { TransactionOutcome } from './pages/transactions/TransactionOutcome'
import { AssetDetail } from './pages/portfolio/AssetDetail'
import { ShieldProviderDetail } from './pages/portfolio/ShieldProviderDetail'
import { Receive } from './pages/portfolio/Receive'

// Swap Page
import { Swap } from './pages/swap/Swap'
import { GasStation } from './pages/gas-station/page'

// Hardware Wallet Pages (full-tab flows)
import { KeystoneConnect } from './pages/hardware/KeystoneConnect'
import { HardwareConnect } from './pages/hardware/HardwareConnect'
import { INCOGNITO_DEVICE_ROUTE } from '@/lib/hardware-incognito-device'
import { KeystoneSign } from './pages/hardware/KeystoneSign'
import { KeystoneTransferSign } from './pages/hardware/KeystoneTransferSign'

// DApp Pages
import { Approval } from './pages/dapp/Approval'
import { EvmWalletChoice } from './pages/dapp/EvmWalletChoice'
import { DAppConnections } from './pages/dapp/DAppConnections'

// Settings Pages
import { Settings } from './pages/settings/Settings'
import { General } from './pages/settings/General'
import { Networks } from './pages/settings/Networks'
import { DefaultEvmWallet } from './pages/settings/DefaultEvmWallet'
import { ManageTokens } from './pages/settings/ManageTokens'
import { SecurityPrivacy } from './pages/settings/SecurityPrivacy'
import { ZeroIndexerNodes } from './pages/settings/ZeroIndexerNodes'
import { ChangePassword } from './pages/settings/ChangePassword'
import { About } from './pages/settings/About'
import { Help } from './pages/settings/Help'
import { DeveloperSettings } from './pages/settings/DeveloperSettings'
import { AddressBook } from './pages/settings/AddressBook'
import { TermsOfUse } from './pages/settings/TermsOfUse'
import { ViewSeedPhrase } from './pages/settings/ViewSeedPhrase'
import { TaskAuthorizations } from './pages/settings/TaskAuthorizations'
import { TaskFunding } from './pages/settings/TaskFunding'
import { TaskWallets } from './pages/TaskWallets'
import { taskWalletsEnabled } from './hooks/useTaskWallets'
import { taskFeaturesEnabled } from '@/core/services/task-funding/task-features'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { VotingRounds } from './pages/voting/VotingRounds'
import { VotingRound } from './pages/voting/VotingRound'
import { Update } from './pages/Update'

import { useOnboardingStore } from '@/store/onboarding-store'
import {
  resolveBitcoinFeatureRuntimePolicy,
  resolveEvmFeatureRuntimePolicy,
  resolveNearFeatureRuntimePolicy,
  resolveSolanaFeatureRuntimePolicy
} from '@/core/chains/feature-runtime-policy'

const HardwareIncognito = lazy(() => import('./pages/hardware/HardwareIncognito'))
const LedgerConnect = lazy(() =>
  import('./pages/hardware/LedgerConnect').then(module => ({
    default: module.LedgerConnect
  }))
)
const LedgerSign = lazy(() =>
  import('./pages/hardware/LedgerSign').then(module => ({ default: module.LedgerSign }))
)
const LedgerIncognito = lazy(() =>
  import('./pages/hardware/LedgerIncognito').then(module => ({ default: module.LedgerIncognito }))
)
const NearLedgerAccessKey = lazy(() =>
  import('./pages/hardware/NearLedgerAccessKey').then(module => ({
    default: module.NearLedgerAccessKey
  }))
)
import { useActiveAccountNetworks } from './hooks/useActiveAccountNetworks'

const multichainSendEnabled =
  resolveEvmFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled ||
  resolveBitcoinFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled ||
  resolveSolanaFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled ||
  resolveNearFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled
const evmNetworkSettingsEnabled = resolveEvmFeatureRuntimePolicy(
  __ENABLED_CHAIN_FEATURE_FLAGS__
).newOperationsEnabled

function LegacyShieldFundsRedirect() {
  const { search } = useLocation()
  return <Navigate replace to={resolveLegacyShieldFundsPath(search)} />
}

// Entry component for adding wallet (sets flowMode and redirects)
function AddWalletEntry() {
  const { replace } = useNavigate()
  const { setFlowMode, setMode, reset } = useOnboardingStore()

  useEffect(() => {
    reset()
    setFlowMode('addWallet')
    setMode('create')
    replace('/onboarding/create-word-count')
  }, [replace, reset, setFlowMode, setMode])

  return null
}

function ImportWalletEntry() {
  const { replace } = useNavigate()
  const { setFlowMode, setMode, reset } = useOnboardingStore()

  useEffect(() => {
    reset()
    setFlowMode('addWallet')
    setMode('import')
    replace('/onboarding/import-word-count')
  }, [replace, reset, setFlowMode, setMode])

  return null
}

function VotingCapabilityEntry({ children }: { children: ReactNode }) {
  const { t } = useTranslation()
  const { replace } = useNavigate()
  const { activeAccount, loading } = useActiveAccountNetworks()
  const supportsVoting =
    activeAccount?.walletSource.kind === 'software' &&
    activeAccount.networks.some(network => network.chain.family === 'zcash')

  useEffect(() => {
    if (!loading && !supportsVoting) replace('/')
  }, [loading, replace, supportsVoting])

  if (loading) return <RouteLoadingSkeleton title={t('settings.voting')} />
  if (!supportsVoting) return null
  return children
}

function AppRoutes({ location }: { location: ReturnType<typeof useLocation> }) {
  const { t } = useTranslation()
  const accountSwitch = useAccountSwitch()

  return (
    <Routes location={location}>
      <Route path="/" element={<Home {...accountSwitch} />} />

      {/* Onboarding Routes */}
      <Route path="/onboarding">
        <Route index element={<Welcome />} />
        <Route path="password" element={<Password />} />
        <Route path="secure-wallet" element={<SecureWallet />} />
        <Route path="create-word-count" element={<CreateWordCount />} />
        <Route path="view-phrase" element={<ViewPhrase />} />
        <Route path="confirm-phrase" element={<ConfirmPhrase />} />
        <Route path="near-named-account" element={<NearNamedAccountPage />} />
        <Route path="congratulations" element={<Congratulations />} />
        <Route path="import-word-count" element={<ImportWordCount />} />
        <Route path="import" element={<ImportWallet />} />
        <Route path="import-accounts" element={<ImportAccounts />} />
        <Route path="import-password" element={<ImportPassword />} />
      </Route>

      <Route path="/unlock" element={<Unlock />} />
      <Route path="/send" element={<Send multiChainEnabled={multichainSendEnabled} />} />
      <Route path="/transfer" element={<DepositWithdraw />} />
      <Route path="/shield" element={<ShieldFundsPage />} />
      <Route path="/unshield" element={<UnshieldFundsPage />} />
      <Route path="/transaction-result" element={<TransactionOutcome />} />
      <Route path="/asset-detail" element={<AssetDetail />} />
      <Route
        path="/account-list"
        element={<AccountList onSwitchAccount={accountSwitch.onSwitchAccount} />}
      />
      <Route path="/account-detail" element={<AccountDetail />} />
      <Route path="/near-access-keys" element={<NearAccessKeysPage />} />
      <Route path="/near-access-keys/add" element={<NearAccessKeyAddPage />} />
      <Route path="/near-access-keys/import" element={<NearAccessKeyImportPage />} />
      <Route path="/near-access-keys/export" element={<NearAccessKeyExportPage />} />
      <Route path="/account-networks" element={<ManageAccountNetworks />} />
      <Route path="/add-wallet" element={<AddWalletEntry />} />
      <Route path="/import-wallet" element={<ImportWalletEntry />} />
      <Route path="/import-private-key" element={<ImportPrivateKey />} />
      <Route path="/export-private-key" element={<ExportPrivateKey />} />
      <Route path="/export-viewing-key" element={<ExportViewingKey />} />
      <Route path="/addresses-list" element={<AddressesList />} />
      <Route path="/zcash-settings" element={<ZcashSettings />} />
      <Route
        path="/voting"
        element={
          <VotingCapabilityEntry>
            <VotingRounds />
          </VotingCapabilityEntry>
        }
      />
      <Route
        path="/voting/round"
        element={
          <VotingCapabilityEntry>
            <VotingRound />
          </VotingCapabilityEntry>
        }
      />

      {/* Hardware Wallet Routes (opened in a full browser tab) */}
      <Route path="/hardware/connect" element={<HardwareConnect />} />
      <Route
        path={INCOGNITO_DEVICE_ROUTE}
        element={
          <Suspense
            fallback={<RouteLoadingSkeleton title={t('account.enableIncognito')} variant="form" />}
          >
            <HardwareIncognito />
          </Suspense>
        }
      />
      <Route path="/hardware/keystone-connect" element={<KeystoneConnect />} />
      <Route
        path="/hardware/ledger-connect"
        element={
          <Suspense
            fallback={<RouteLoadingSkeleton title={t('hardware.connectLedger')} variant="form" />}
          >
            <LedgerConnect />
          </Suspense>
        }
      />
      <Route
        path="/hardware/ledger-sign"
        element={
          <Suspense
            fallback={<RouteLoadingSkeleton title={t('hardware.ledgerSigning')} variant="form" />}
          >
            <LedgerSign />
          </Suspense>
        }
      />
      <Route
        path="/hardware/ledger-incognito"
        element={
          <Suspense
            fallback={<RouteLoadingSkeleton title={t('account.enableIncognito')} variant="form" />}
          >
            <LedgerIncognito />
          </Suspense>
        }
      />
      <Route
        path="/hardware/near-ledger-key"
        element={
          <Suspense fallback={<RouteLoadingSkeleton title="Connect Ledger" variant="form" />}>
            <NearLedgerAccessKey />
          </Suspense>
        }
      />
      <Route path="/hardware/sign" element={<KeystoneSign />} />
      <Route path="/hardware/bitcoin-sign" element={<KeystoneTransferSign family="bitcoin" />} />
      <Route path="/hardware/evm-sign" element={<KeystoneTransferSign family="evm" />} />

      <Route path="/dapp-connections" element={<DAppConnections />} />
      <Route path="/shield-provider" element={<ShieldProviderDetail />} />
      <Route path="/shield-funds" element={<LegacyShieldFundsRedirect />} />
      <Route path="/receive" element={<Receive />} />
      <Route path="/shield-swap" element={<Swap />} />
      <Route path="/gas-station" element={<GasStation />} />
      <Route path="/settings" element={<Settings />} />
      <Route path="/default-evm-wallet" element={<DefaultEvmWallet />} />
      <Route path="/general" element={<General />} />
      <Route path="/networks" element={<Networks />} />
      <Route
        path="/manage-tokens"
        element={evmNetworkSettingsEnabled ? <ManageTokens /> : <Settings />}
      />
      <Route path="/security-privacy" element={<SecurityPrivacy />} />
      <Route
        path="/task-authorizations"
        element={taskFeaturesEnabled ? <TaskAuthorizations /> : <Settings />}
      />
      <Route
        path="/task-funding"
        element={
          taskFeaturesEnabled && DEFAULT_NETWORK === 'mainnet' ? <TaskFunding /> : <Settings />
        }
      />
      <Route
        path="/task-wallets"
        element={taskWalletsEnabled ? <TaskWallets /> : <Navigate replace to="/" />}
      />
      <Route path="/zero-indexer-nodes" element={<ZeroIndexerNodes />} />
      <Route path="/developer-settings" element={<DeveloperSettings />} />
      <Route path="/address-book" element={<AddressBook />} />
      <Route path="/change-password" element={<ChangePassword />} />
      <Route path="/about" element={<About />} />
      <Route path="/help" element={<Help />} />
      <Route path="/terms-of-use" element={<TermsOfUse />} />
      <Route path="/update" element={<Update />} />

      <Route path="/view-seed-phrase" element={<ViewSeedPhrase />} />
      <Route path="/swap" element={<Swap />} />
      <Route path="/approval" element={<Approval />} />
      <Route path="/evm-wallet-choice" element={<EvmWalletChoice />} />
    </Routes>
  )
}

function AppContent() {
  const routing = useAppRouting()
  const { isLoading, initializationFailure } = routing
  const location = useLocation()
  useWalletSurfaceNavigation(!isLoading && !initializationFailure)
  usePersistedExtensionContextSync()
  const { replace } = useNavigate()
  const promptPathRef = useRef('/')
  const replaceRef = useRef(replace)
  promptPathRef.current = `${location.pathname}${location.search}`
  replaceRef.current = replace

  // useNavigate() changes whenever the pathname changes. Reconnecting the prompt
  // port on that change drops the in-flight approval before the page can load it.
  useEffect(
    () =>
      connectExtensionPromptSurface(
        path => replaceRef.current(path),
        () => promptPathRef.current
      ),
    []
  )

  useEffect(() => {
    reportExtensionPromptRoute(`${location.pathname}${location.search}`)
  }, [location.pathname, location.search])

  if (initializationFailure) return <WalletStartupRetry />

  // A dApp prompt can arrive while startup is still resolving. Keep that route
  // visible instead of covering it with the initializing screen.
  if (isLoading && !isExtensionPromptPath(location.pathname)) {
    return <WalletInitializing />
  }

  const migration = location.pathname === '/quantum-safe'
  const content = (
    <div className="flex h-full min-h-full w-full flex-col bg-background">
      <TestnetModeBanner />
      {defaultProvider && <TransportTunnelNotice />}
      {!location.pathname.startsWith('/onboarding') &&
        location.pathname !== '/unlock' &&
        location.pathname !== '/approval' &&
        location.pathname !== '/evm-wallet-choice' &&
        location.pathname !== '/add-wallet' &&
        location.pathname !== '/import-wallet' &&
        !location.pathname.startsWith('/hardware/') &&
        !(
          location.pathname === '/view-seed-phrase' &&
          new URLSearchParams(location.search).get('backup') === '1'
        ) && <SecretPhraseBackupBanner />}
      <div className="flex min-h-0 flex-1 items-center justify-center">
        <AppRoutes location={migration ? (location.state?.backgroundLocation ?? '/') : location} />
        {migration && <QuantumSafeMigrationPage />}
      </div>
    </div>
  )

  return content
}

function App() {
  const network = useWalletStore(state => state.currentNetwork)
  const labels = useBonsaiEnabled(network) ? bonsaiFundingLabels : zcashFundingLabels
  // Extract initial path from URL hash for dApp windows
  const getInitialPath = () => {
    const hash = window.location.hash.slice(1) // Remove leading '#'

    if (hash) {
      // For paths that don't start with '/', add one
      if (!hash.startsWith('/')) {
        return `/${hash}` // Preserve full hash including query params
      }
      return hash
    }

    // Default for normal popup windows
    return '/onboarding'
  }

  const initialPath = getInitialPath()
  const isEvmWalletChoice = initialPath.split('?')[0] === '/evm-wallet-choice'

  return (
    <ZcashFundingLabelsContext.Provider value={labels}>
      <RouterProvider initialPath={initialPath}>
        <ModalProvider>
          <DialogProvider>
            {isEvmWalletChoice ? (
              <div className="flex h-full w-full items-center justify-center bg-background">
                <Routes>
                  <Route path="/evm-wallet-choice" element={<EvmWalletChoice />} />
                </Routes>
              </div>
            ) : (
              <>
                <AppContent />
                <LedgerSigningHost />
                <ToastContainer />
              </>
            )}
          </DialogProvider>
        </ModalProvider>
      </RouterProvider>
    </ZcashFundingLabelsContext.Provider>
  )
}

export default App

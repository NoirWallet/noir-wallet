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
import {
  bonsaiFundingLabels,
  zcashFundingLabels
} from '@/services/account/account-network-presentation'
import { useWalletStore } from '@/store/wallet-store'
import {
  connectExtensionPromptSurface,
  isExtensionPromptPath,
  reportExtensionPromptRoute
} from '@/services/dapp/extension-prompt-surface'
import { resolveLegacyShieldFundsPath } from './pages/home/utils/home-navigation'
import { LedgerSigningHost } from './components/hardware/LedgerSigningHost'

// Pages
import { Home } from './pages/home/page'

// Onboarding Pages
import { Welcome } from './pages/onboarding/welcome'
import { Password } from './pages/onboarding/password'
import { SecureWallet } from './pages/onboarding/secure-wallet'
import { ViewPhrase } from './pages/onboarding/view-phrase'
import { ConfirmPhrase } from './pages/onboarding/confirm-phrase'
import { Congratulations } from './pages/onboarding/congratulations'
import { NearNamedAccountPage } from './pages/near/near-named-account-page'
import { ImportWordCount } from './pages/onboarding/import-word-count'
import { CreateWordCount } from './pages/onboarding/create-word-count'
import { ImportWallet } from './pages/onboarding/import-wallet'
import { ImportAccounts } from './pages/onboarding/import-accounts'
import { ImportPassword } from './pages/onboarding/import-password'
import { Unlock } from './pages/onboarding/unlock'

// Account Pages
import { AccountList } from './pages/account/list/page'
import { AccountDetail } from './pages/account/detail/page'
import { ManageAccountNetworks } from './pages/account/networks/page'
import { AddressesList } from './pages/account/address-list/page'
import { ZcashSettings } from './pages/account/zcash-setting/page'
import { ImportPrivateKey } from './pages/account/import-private-key/page'
import { ExportPrivateKey } from './pages/account/export-private-key/page'
import { ExportViewingKey } from './pages/account/export-viewing-key/page'
import { NearAccessKeysPage } from './pages/near/access-keys/near-access-keys-page'
import { NearAccessKeyAddPage } from './pages/near/access-keys/near-access-key-add-page'
import { NearAccessKeyImportPage } from './pages/near/access-keys/near-access-key-import-page'
import { NearAccessKeyExportPage } from './pages/near/access-keys/near-access-key-export-page'

// Transaction Pages
import { Send } from './pages/send/send-page'
import { TransferPage } from './pages/transactions/deposit-withdraw/page'
import { ShieldFundsPage } from './pages/shield/shield/page'
import { UnshieldFundsPage } from './pages/shield/unshield/page'
import { QuantumSafeMigrationPage } from './pages/transactions/quantum-safe/page'
import { TransactionOutcome } from './pages/transactions/result/page'
import { AssetDetail } from './pages/asset-detail/page'
import { ShieldProviderDetail } from './pages/shield/provider/page'
import { acceptsShieldRoute } from '@/services/shield/provider-registry'
import { Receive } from './pages/receive/page'

// Swap Page
import { SwapRoute } from './pages/swap/page'
import { swapSearchWithDomain } from './pages/swap/swap-route'
import { GasStation } from './pages/gas-station/page'

// Hardware Wallet Pages (full-tab flows)
import { KeystoneConnect } from './pages/hardware/keystone-connect'
import { HardwareConnect } from './pages/hardware/hardware-connect'
import { INCOGNITO_DEVICE_ROUTE } from '@/lib/hardware-incognito-device'
import { KeystoneSign } from './pages/hardware/keystone-sign'
import { KeystoneTransferSign } from './pages/hardware/keystone-transfer-sign'

// DApp Pages
import { Approval } from './pages/dapp/approval/page'
import { EvmWalletChoice } from './pages/dapp/evm-wallet-choice'
import { DAppConnections } from './pages/dapp/dapp-connections'

// Settings Pages
import { Settings } from './pages/settings/settings'
import { General } from './pages/settings/general'
import { Networks } from './pages/settings/networks'
import { DefaultEvmWallet } from './pages/settings/default-evm-wallet'
import { ManageTokens } from './pages/settings/manage-tokens'
import { SecurityPrivacy } from './pages/settings/security-privacy'
import { ZeroIndexerNodes } from './pages/settings/zero-indexer-nodes'
import { ChangePassword } from './pages/settings/change-password'
import { About } from './pages/settings/about'
import { Help } from './pages/settings/help'
import { DeveloperSettings } from './pages/settings/developer-settings'
import { AddressBook } from './pages/settings/address-book'
import { TermsOfUse } from './pages/settings/terms-of-use'
import { ViewSeedPhrase } from './pages/settings/view-seed-phrase'
import { TaskAuthorizations } from './pages/settings/task-authorizations'
import { TaskFunding } from './pages/settings/task-funding'
import { TaskWallets } from './pages/task-wallets'
import { taskWalletsEnabled } from './hooks/useTaskWallets'
import { taskFeaturesEnabled } from '@/services/task/task-features'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { VotingRounds } from './pages/voting/voting-rounds'
import { VotingRound } from './pages/voting/voting-round'
import { Update } from './pages/update'

import { useOnboardingStore } from '@/store/onboarding-store'
import {
  resolveBitcoinFeatureRuntimePolicy,
  resolveEvmFeatureRuntimePolicy,
  resolveNearFeatureRuntimePolicy,
  resolveSolanaFeatureRuntimePolicy
} from '@/core/chains/feature-runtime-policy'

const HardwareIncognito = lazy(() => import('./pages/hardware/hardware-incognito'))
const LedgerConnect = lazy(() =>
  import('./pages/hardware/ledger-connect').then(module => ({
    default: module.LedgerConnect
  }))
)
const LedgerSign = lazy(() =>
  import('./pages/hardware/ledger-sign.tsx').then(module => ({ default: module.LedgerSign }))
)
const LedgerIncognito = lazy(() =>
  import('./pages/hardware/ledger-incognito').then(module => ({ default: module.LedgerIncognito }))
)
const NearLedgerAccessKey = lazy(() =>
  import('./pages/hardware/near-ledger-access-key').then(module => ({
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

function LegacyShieldSwapRedirect() {
  const { search, state } = useLocation()
  const params = swapSearchWithDomain(new URLSearchParams(search), 'shield')
  return <Navigate replace to={`/swap?${params}`} state={state} />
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
  if (!acceptsShieldRoute(location.pathname, location.search))
    return <Navigate replace to="/?domain=shield&tab=providers" />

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
      <Route path="/transfer" element={<TransferPage />} />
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
      <Route path="/shield-swap" element={<LegacyShieldSwapRedirect />} />
      <Route path="/receive" element={<Receive />} />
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
      <Route path="/swap" element={<SwapRoute />} />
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

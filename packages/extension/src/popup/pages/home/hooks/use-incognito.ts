import { useEffect } from 'react'
import { getFundingBalance } from '@/core/wallet/funding-balance'
import { useIncognitoSetup } from '@/popup/hooks/useIncognitoSetup'
import { useIncognitoSetupResume } from '@/popup/hooks/useIncognitoSetupResume'
import { useZcashBalances } from '@/popup/hooks/usePortfolioSnapshot'
import { incognitoPresentation } from '@/services/account/account-network-presentation'
import { getIncognito } from '@/services/account/account-networks-client'
import { migrationAddresses } from '@/popup/pages/transactions/quantum-safe/utils/quantum-safe-migration'
import { buildAccountKey } from '@/store/account-data-store'
import { useSettingsStore } from '@/store/settings-store'
import type { useAccountSwitch } from '../../../hooks/useAccountSwitch'
import { useLocation, useNavigate } from '../../../provider/Router'
import { homeAssetDomainPath, type HomeAssetDomain } from '../utils/home-navigation'
import { readHomeRoute } from '../route'
import type { useScope } from './use-scope'

export function useIncognito({
  scope,
  switchingTo,
  setFocusTransactionId
}: {
  readonly scope: ReturnType<typeof useScope>
  readonly switchingTo: ReturnType<typeof useAccountSwitch>['switchingTo']
  readonly setFocusTransactionId: (value: string | null) => void
}) {
  const navigate = useNavigate()
  const location = useLocation()
  const balances = useZcashBalances()
  const {
    currentNetwork,
    currentWalletId,
    currentAccountId,
    storageV2Account,
    currentWallet,
    currentAccount,
    effectiveWalletId,
    effectiveAccountId,
    accountContextChanging,
    contextChanging,
    interactionRequired,
    supportsZcash,
    modeScopeKey
  } = scope

  const incognito = getIncognito(storageV2Account, currentNetwork)
  const enabledIncognito = useSettingsStore(state => state.incognitoCardScopes[modeScopeKey])
  const enableIncognitoCard = useSettingsStore(state => state.enableIncognitoCard)
  const { addFamily } = incognito
  const incognitoSetup = useIncognitoSetup(
    currentNetwork,
    effectiveWalletId,
    effectiveAccountId,
    incognito.canSetup && !accountContextChanging
  )
  const existingIncognito = !incognito.requiresBinding && incognitoSetup.status === 'complete'
  const presentation = incognitoPresentation(incognito, incognitoSetup.status, enabledIncognito)
  const resumeIncognitoSetup = useIncognitoSetupResume(true)
  const incognitoEnabled =
    switchingTo && !storageV2Account
      ? Boolean(currentWallet && !interactionRequired && enabledIncognito)
      : (!contextChanging || Boolean(switchingTo)) && presentation.enabled
  const requestedAssetDomain = readHomeRoute(location.search).requestedAssetDomain
  const assetDomain =
    requestedAssetDomain === 'private' && !incognitoEnabled ? 'public' : requestedAssetDomain
  const walletMode: 'private' | 'public' = assetDomain === 'private' ? 'private' : 'public'
  const isShieldView = assetDomain === 'shield'
  const migrationSource: 'shielded' | 'transparent' = isShieldView ? 'shielded' : 'transparent'
  const currentZcashBalance =
    currentWalletId && currentAccountId
      ? balances.get(buildAccountKey(currentNetwork, currentWalletId, currentAccountId))
      : null
  const canMigrateZcash =
    assetDomain !== 'private' &&
    !accountContextChanging &&
    effectiveWalletId === currentWalletId &&
    effectiveAccountId === currentAccountId &&
    supportsZcash &&
    Boolean(migrationAddresses(currentNetwork, currentWallet, currentAccount, migrationSource)) &&
    Number(getFundingBalance(currentZcashBalance, migrationSource).available) > 0

  useEffect(() => {
    if (existingIncognito && effectiveWalletId && effectiveAccountId && !accountContextChanging) {
      enableIncognitoCard(modeScopeKey)
    }
  }, [
    existingIncognito,
    effectiveWalletId,
    effectiveAccountId,
    accountContextChanging,
    enableIncognitoCard,
    modeScopeKey
  ])

  const selectAssetDomain = (domain: HomeAssetDomain) => {
    if (domain === assetDomain) return
    setFocusTransactionId(null)
    navigate.replace(homeAssetDomainPath(location.search, domain))
  }

  return {
    incognito,
    addFamily,
    incognitoSetup,
    presentation,
    resumeIncognitoSetup,
    incognitoEnabled,
    assetDomain,
    walletMode,
    isShieldView,
    migrationSource,
    canMigrateZcash,
    selectAssetDomain,
    balances
  }
}

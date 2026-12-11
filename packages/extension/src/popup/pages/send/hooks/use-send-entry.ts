import { useMemo } from 'react'
import { useLocation, useSearchParams } from 'react-router-dom'
import { getChainEndpointRuntimeKey } from '@/core/chains/chain-endpoint-settings'
import {
  getFundingSourceOptions,
  getFundingSourceUnavailableReason
} from '@/core/wallet/funding-source'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useZcashBalance } from '@/popup/hooks/usePortfolioSnapshot'
import { useWalletAssets } from '@/popup/hooks/useWalletAssets'
import { resolveEffectiveActiveAccountIdentity } from '@/popup/lib/effective-active-account'
import { useNearMessageKeyFacts } from '@/popup/hooks/useNearMessageKeyFacts'
import { canAuthorizeNearConfidentialShield } from '@/popup/pages/shield/model/login'
import { useNavigate } from '@/popup/provider/Router'
import { useSettingsStore } from '@/store/settings-store'
import { useWalletStore } from '@/store/wallet-store'
import type { FundingSource, KeySource } from '@/types'
import {
  canReturnToSendOrigin,
  isSendEntryScopeValid,
  resolveSendOriginPath,
  resolveSendReturnTarget
} from '../utils/send-domain-session'

export function useSendEntry() {
  const [searchParams] = useSearchParams()
  const location = useLocation()
  const { goBack, navigate, replace } = useNavigate()
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const chainEndpointRuntimeKey = useSettingsStore(state =>
    getChainEndpointRuntimeKey(state.chainEndpointSettings)
  )
  const currentWallet = useWalletStore(state => state.getCurrentWallet())
  const currentAccount = useWalletStore(state => state.getCurrentAccount())
  const {
    activeAccount,
    catalog: accountCatalog,
    loading: accountCatalogLoading,
    error: accountCatalogError,
    refresh: refreshAccountCatalog,
    contextChanging
  } = useActiveAccountNetworks()
  const zcashKeySource: KeySource | undefined = activeAccount
    ? activeAccount.walletSource.kind === 'hardware'
      ? isZcashHardwareKeySource(activeAccount.walletSource.hardware.vendor)
        ? activeAccount.walletSource.hardware.vendor
        : undefined
      : activeAccount.walletSource.kind
    : currentWallet?.keySource
  const zcashEnabled =
    !contextChanging &&
    (activeAccount?.networks.some(network => network.chain.family === 'zcash') ??
      Boolean(currentAccount?.addresses.transparent || currentAccount?.addresses.shielded))
  const nearMessageKey = useNearMessageKeyFacts(activeAccount)
  const confidentialEnabled = canAuthorizeNearConfidentialShield(
    activeAccount,
    currentNetwork === 'mainnet',
    nearMessageKey
  )
  const effectiveAccount = contextChanging
    ? null
    : resolveEffectiveActiveAccountIdentity({
        currentWalletId,
        currentAccountId,
        nativeAccount: activeAccount
      })
  const effectiveWalletId = effectiveAccount?.walletId ?? null
  const effectiveAccountId = effectiveAccount?.accountId ?? null
  const {
    model,
    status: loadStatus,
    refresh,
    readLatest,
    prices: assetPrices
  } = useWalletAssets(effectiveWalletId, effectiveAccountId)
  const zcashBalance = useZcashBalance(currentNetwork, effectiveWalletId, effectiveAccountId)
  const zcashSources = useMemo(
    () => getFundingSourceOptions(zcashBalance, currentAccount?.addresses ?? {}, zcashKeySource),
    [zcashBalance, currentAccount?.addresses, zcashKeySource]
  )
  const defaultZcashFundingSource: FundingSource =
    zcashSources.find(source => source.type === 'transparent' && !source.disabledReason)?.type ??
    zcashSources.find(source => !source.disabledReason)?.type ??
    (getFundingSourceUnavailableReason(zcashKeySource, 'transparent') ? 'shielded' : 'transparent')
  const accountLoading =
    !activeAccount && !accountCatalogError && (accountCatalogLoading || contextChanging)
  const entryScopeValid = isSendEntryScopeValid({
    sourceWalletId: searchParams.get('sourceWalletId'),
    sourceAccountId: searchParams.get('sourceAccountId'),
    locationState: location.state,
    effectiveWalletId,
    effectiveAccountId
  })
  const requestedRecipient = entryScopeValid ? searchParams.get('recipient') : null
  const requestedAmount = entryScopeValid ? (searchParams.get('amount') ?? '') : ''
  const originPath = resolveSendOriginPath({
    requestedOriginPath: searchParams.get('originPath'),
    entryScopeValid
  })
  const canReturnToOriginHistory = canReturnToSendOrigin({
    originPath,
    locationState: location.state,
    currentNetwork,
    effectiveWalletId,
    effectiveAccountId
  })
  const scopeKey = JSON.stringify([
    effectiveWalletId,
    effectiveAccountId,
    currentNetwork,
    chainEndpointRuntimeKey
  ])
  const routeKey = location.key
  const sendEntryKey = `${routeKey}:${scopeKey}`
  const shieldedZcashAvailable =
    zcashEnabled &&
    zcashSources.some(source => source.type === 'shielded' && !source.disabledReason)
  const returnToEntry = (shieldActive: boolean) =>
    resolveSendReturnTarget({
      originPath,
      canReturnToOriginHistory,
      entryScopeValid,
      shieldActive,
      goBack,
      navigate
    })

  return {
    searchParams,
    goBack,
    navigate,
    replace,
    currentNetwork,
    chainEndpointRuntimeKey,
    activeAccount,
    accountCatalog,
    accountCatalogLoading,
    refreshAccountCatalog,
    contextChanging,
    zcashKeySource,
    zcashEnabled,
    confidentialEnabled,
    effectiveWalletId,
    effectiveAccountId,
    model,
    loadStatus,
    refresh,
    readLatest,
    assetPrices,
    zcashSources,
    defaultZcashFundingSource,
    accountLoading,
    entryScopeValid,
    requestedAssetId: searchParams.get('assetId'),
    requestedSourceMode: searchParams.get('sourceMode') ?? searchParams.get('mode'),
    requestedNetworkId: searchParams.get('networkId'),
    requestedRecipient,
    requestedAmount,
    originPath,
    canReturnToOriginHistory,
    scopeKey,
    routeKey,
    sendEntryKey,
    shieldedZcashAvailable,
    returnToEntry
  }
}

export type SendEntry = ReturnType<typeof useSendEntry>

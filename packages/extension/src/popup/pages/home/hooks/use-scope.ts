import { useEffect } from 'react'
import { resolveEvmFeatureRuntimePolicy } from '@/core/chains/feature-runtime-policy'
import { resolveShieldLoginKind } from '@/core/accounts/confidential-identity'
import { getAccountExecutionCapabilities } from '@/core/wallet/execution-capability'
import { useWalletStore } from '@/store/wallet-store'
import { useActiveAccountNetworks } from '../../../hooks/useActiveAccountNetworks'
import type { useAccountSwitch } from '../../../hooks/useAccountSwitch'
import { useHomeZcashTipProbe } from '../../../hooks/useHomeZcashTipProbe'
import { useNearMessageKeyFacts } from '@/popup/hooks/useNearMessageKeyFacts'
import { resolveHomeActionAvailability } from '../../../services/home-action-availability'
import { selectHomeActions } from '../../../services/shield-action-selection'
import {
  resolveHomeAccountDisplayName,
  resolveHomeEffectiveAccount,
  resolveHomeStorageV2Account,
  resolveHomeSupportsSwap,
  resolveHomeSupportsZcash,
  resolveShowGasStationEntry,
  resolveShowV1NetworkGuide
} from '../utils/scope'

const evmOperationsEnabled = resolveEvmFeatureRuntimePolicy(
  __ENABLED_CHAIN_FEATURE_FLAGS__
).newOperationsEnabled

export function useScope({
  switchingTo,
  onSwitchSettled
}: Pick<ReturnType<typeof useAccountSwitch>, 'switchingTo' | 'onSwitchSettled'>) {
  const {
    getAccount,
    getWallet,
    currentNetwork,
    currentWalletId,
    currentAccountId,
    accountDisplayNames
  } = useWalletStore()
  const {
    activeAccount,
    catalog: accountCatalog,
    publicCatalog: publicAccountCatalog,
    loading: accountNetworksLoading,
    error: accountNetworksError,
    contextChanging,
    refresh: refreshAccountNetworks
  } = useActiveAccountNetworks()

  useEffect(() => {
    if (switchingTo?.confirmed && !accountNetworksLoading && !contextChanging) onSwitchSettled()
  }, [switchingTo, accountNetworksLoading, contextChanging, onSwitchSettled])

  const accountContextChanging = contextChanging || Boolean(switchingTo)
  const effectiveAccount = resolveHomeEffectiveAccount(
    switchingTo,
    currentWalletId,
    currentAccountId,
    activeAccount
  )
  const effectiveWalletId = effectiveAccount?.walletId ?? null
  const effectiveAccountId = effectiveAccount?.accountId ?? null
  const storageV2Account = resolveHomeStorageV2Account(switchingTo, activeAccount)
  const currentAccount = effectiveAccount
    ? (getAccount(effectiveAccount.walletId, effectiveAccount.accountId) ?? null)
    : null
  const currentWallet = effectiveWalletId ? (getWallet(effectiveWalletId) ?? null) : null
  const showV1NetworkGuide = resolveShowV1NetworkGuide(
    currentWallet,
    currentAccount,
    currentNetwork
  )
  const modeScopeKey = JSON.stringify([currentNetwork, effectiveWalletId, effectiveAccountId])
  const accountDisplayName = resolveHomeAccountDisplayName({
    switchingToName: switchingTo?.name,
    storageDisplayName: storageV2Account?.accountDisplayName,
    currentAccount,
    currentWalletId,
    accountDisplayNames
  })
  const supportsZcash = resolveHomeSupportsZcash(storageV2Account, currentAccount, currentNetwork)
  useHomeZcashTipProbe(
    storageV2Account?.active &&
      supportsZcash &&
      effectiveWalletId &&
      effectiveAccountId &&
      !accountContextChanging
      ? modeScopeKey
      : null
  )
  const nearMessageKey = useNearMessageKeyFacts(storageV2Account)
  const nearKeyUnsupported =
    resolveShieldLoginKind(storageV2Account, nearMessageKey) === 'near-key-unsupported'
  const moveAndSwapActions = resolveHomeActionAvailability({
    account: storageV2Account ?? null,
    mainnet: currentNetwork === 'mainnet',
    evmOperationsEnabled,
    enabledFlags: __ENABLED_CHAIN_FEATURE_FLAGS__,
    nearMessageKey
  })
  const supportsSwap = resolveHomeSupportsSwap(
    storageV2Account,
    currentAccount,
    accountNetworksLoading
  )
  const { interactionRequired, zcash } = getAccountExecutionCapabilities(
    storageV2Account?.walletSource,
    currentWallet?.keySource
  )
  const showGasStationEntry = resolveShowGasStationEntry({
    accountCatalog,
    storageV2Account,
    currentWallet,
    currentAccount,
    currentNetwork,
    accountNetworksLoading,
    accountContextChanging
  })
  const homeActions = selectHomeActions(storageV2Account, currentNetwork, nearMessageKey)
  const accountResolving = !storageV2Account && (accountNetworksLoading || accountContextChanging)

  return {
    currentNetwork,
    currentWalletId,
    currentAccountId,
    accountCatalog,
    publicAccountCatalog,
    accountNetworksLoading,
    accountNetworksError,
    contextChanging,
    refreshAccountNetworks,
    accountContextChanging,
    effectiveAccount,
    effectiveWalletId,
    effectiveAccountId,
    storageV2Account,
    currentAccount,
    currentWallet,
    showV1NetworkGuide,
    modeScopeKey,
    accountDisplayName,
    supportsZcash,
    nearMessageKey,
    nearKeyUnsupported,
    moveAndSwapActions,
    supportsSwap,
    interactionRequired,
    zcash,
    showGasStationEntry,
    homeActions,
    accountResolving
  }
}

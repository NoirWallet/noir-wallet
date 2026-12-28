import {
  chainIdsForFamilies,
  familiesAfterSkippingNear
} from '@/core/chains/near/near-onboarding-skip'
import {
  clearNearAddAccountChoice,
  readNearAddAccountChoice
} from '@/core/chains/near/near-choice-entry'
import { clearNearImportAccountPage } from '@/core/chains/near/mnemonic-import'
import {
  accountNetworkFamiliesWithoutSelection,
  type AccountNetworkFamily
} from '@/core/wallet/account-network-selection'
import {
  createBuildFeatureGatedChainRegistry,
  createInitialProductChainRegistry
} from '@/core/chains/registry'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import {
  availableSoftwareAccountFamilies,
  setAccountNetworkSelection
} from '@/popup/services/account-network-selection-client'
import { zcashWalletRuntimeClient } from '@/popup/services/zcash-wallet-runtime-client'
import { useOnboardingStore } from '@/store/onboarding-store'
import { useSettingsStore } from '@/store/settings-store'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import {
  nearNamedAccountAbandonMessage,
  readRecoverableNamedAccount,
  requestNearChainOpenAbort,
  requestNearNamedAccount
} from './near-named-account-client'

export type NearOnboardingSkipPersist =
  | { readonly status: 'unwritten'; readonly mode: 'import' | 'create' }
  | {
      readonly status: 'written'
      readonly walletId?: string
      readonly accountId?: string
      readonly wordCount: 12 | 24 | null
    }
  | {
      readonly status: 'add-account'
      readonly walletId: string
      readonly derivationIndex: number
    }

export async function persistNearOnboardingSkip(
  persist: NearOnboardingSkipPersist
): Promise<{ readonly path: string | null }> {
  await requestNearChainOpenAbort().catch(() => undefined)
  if (persist.status === 'unwritten') {
    return persistUnwrittenSkip(persist.mode)
  }
  if (persist.status === 'add-account') {
    return persistAddAccountSkip(persist)
  }
  await persistWrittenSkip(persist)
  return { path: null }
}

async function persistUnwrittenSkip(mode: 'import' | 'create'): Promise<{ readonly path: string }> {
  const store = useOnboardingStore.getState()
  requireUnwrittenSecrets(mode, store)
  const previousFamilies = store.selectedNetworkFamilies
  const previousIntent = store.nearImportIntent
  const wordCount = mode === 'import' ? store.mnemonicWordCount : store.seedPhrase.length
  if (wordCount !== 12 && wordCount !== 24) {
    throw new Error('NEAR skip is missing the recovery phrase')
  }
  const families = familiesAfterSkippingNear(store.selectedNetworkFamilies)
  store.setSelectedNetworkFamilies(families)
  store.setNearImportIntent(null)
  try {
    const addWallet = store.flowMode === 'addWallet'
    const path =
      mode === 'import'
        ? addWallet
          ? await store.addImportedWallet()
          : await store.importWallet()
        : addWallet
          ? await store.addWallet()
          : await store.createWallet()
    if (!path) throw new Error('NEAR skip could not save the wallet')
    return { path: addWallet ? '/' : path }
  } catch (error) {
    const current = useOnboardingStore.getState()
    current.setSelectedNetworkFamilies(previousFamilies)
    current.setNearImportIntent(previousIntent)
    throw error
  }
}

async function persistAddAccountSkip(persist: {
  readonly walletId: string
  readonly derivationIndex: number
}): Promise<{ readonly path: string }> {
  const stored = await readNearAddAccountChoice()
  if (
    !stored ||
    stored.walletId !== persist.walletId ||
    stored.derivationIndex !== persist.derivationIndex
  ) {
    throw new Error('NEAR skip is missing the add-account choice')
  }
  const families = familiesAfterSkippingNear(stored.selectedNetworkFamilies)
  await rehydrateWalletStore()
  const record = useWalletStore.getState().getWallet(stored.walletId)
  const created = stored.createdAccountId
    ? record?.accounts.find(item => item.id === stored.createdAccountId)
    : undefined
  if (stored.createdAccountId && !created) {
    throw new Error('NEAR skip is missing the wallet account')
  }
  const existing =
    created ?? record?.accounts.find(item => item.derivationIndex === stored.derivationIndex)
  if (existing) {
    await zcashWalletRuntimeClient.switchAccount(stored.walletId, existing.id)
    await rehydrateWalletStore()
    await persistAccountFamiliesWithoutNear(stored.walletId, existing.id, families)
    await clearNearAddAccountChoice()
    return { path: '/' }
  }
  let accountId: string
  try {
    const added = await zcashWalletRuntimeClient.addAccount(stored.walletId, {
      expectedDerivationIndex: stored.derivationIndex,
      selectedNetworkFamilies: families,
      ...(stored.accountName ? { accountName: stored.accountName } : {}),
      ...(stored.birthdayHeight === undefined ? {} : { birthdayHeight: stored.birthdayHeight })
    })
    accountId = added.accountId
  } catch (error) {
    await rehydrateWalletStore()
    const raced = useWalletStore
      .getState()
      .getWallet(stored.walletId)
      ?.accounts.find(item => item.derivationIndex === stored.derivationIndex)
    if (!raced) throw error
    await zcashWalletRuntimeClient.switchAccount(stored.walletId, raced.id)
    await rehydrateWalletStore()
    await persistAccountFamiliesWithoutNear(stored.walletId, raced.id, families)
    accountId = raced.id
  }
  await zcashWalletRuntimeClient.switchAccount(stored.walletId, accountId)
  await rehydrateWalletStore()
  await clearNearAddAccountChoice()
  return { path: '/' }
}

async function persistWrittenSkip(persist: {
  readonly walletId?: string
  readonly accountId?: string
  readonly wordCount: 12 | 24 | null
}): Promise<void> {
  const recovery = await readRecoverableNamedAccount()
  if (recovery) {
    const abandoned = await requestNearNamedAccount(nearNamedAccountAbandonMessage(recovery))
    if (abandoned.status !== 'abandoned') {
      throw new Error('NEAR skip could not abandon named-account recovery')
    }
  }
  const scope = resolveWrittenSkipScope(persist, recovery)
  const wallet = useWalletStore.getState()
  if (wallet.currentWalletId !== scope.walletId || wallet.currentAccountId !== scope.accountId) {
    await zcashWalletRuntimeClient.switchAccount(scope.walletId, scope.accountId)
    await rehydrateWalletStore()
  }
  const current = useWalletStore.getState()
  const record = current.getWallet(scope.walletId)
  const account = record?.accounts.find(item => item.id === scope.accountId)
  if (!account) throw new Error('NEAR skip is missing the wallet account')
  const selected =
    account.networkSelections?.[current.currentNetwork] ?? accountNetworkFamiliesWithoutSelection()
  const families = familiesAfterSkippingNear(selected)
  await persistAccountFamiliesWithoutNear(scope.walletId, scope.accountId, families)
  await clearNearImportAccountPage()
  await rehydrateWalletStore()
}

async function persistAccountFamiliesWithoutNear(
  walletId: string,
  accountId: string,
  families: readonly AccountNetworkFamily[]
): Promise<void> {
  await useSettingsStore
    .getState()
    .loadSettings()
    .catch(() => undefined)
  const current = useWalletStore.getState()
  const account = current.getWallet(walletId)?.accounts.find(item => item.id === accountId)
  if (!account) throw new Error('NEAR skip is missing the wallet account')
  const available = availableSoftwareAccountFamilies()
  const chainIds = chainIdsForFamilies({
    families,
    chains: productChainsForSkip(available),
    currentChainIds: account.networkChainSelections?.[current.currentNetwork]
  })
  await setAccountNetworkSelection({
    walletId,
    accountId,
    families,
    chainIds
  })
}

function requireUnwrittenSecrets(
  mode: 'import' | 'create',
  store: ReturnType<typeof useOnboardingStore.getState>
): void {
  if (mode === 'import') {
    if (store.importedSeedPhrase.trim().length === 0) {
      throw new Error('NEAR skip is missing the recovery phrase')
    }
  } else if (
    store.seedPhrase.length === 0 ||
    !store.verificationPassed ||
    store.seedPhrase.length !== store.mnemonicWordCount
  ) {
    throw new Error('NEAR skip is missing the recovery phrase')
  }
  if (store.flowMode !== 'addWallet' && store.password.length === 0) {
    throw new Error('NEAR skip is missing the wallet password')
  }
}

function resolveWrittenSkipScope(
  persist: { readonly walletId?: string; readonly accountId?: string },
  recovery: { readonly walletId: string; readonly accountId: string } | null
): { readonly walletId: string; readonly accountId: string } {
  const wallet = useWalletStore.getState()
  const walletId = persist.walletId ?? recovery?.walletId ?? wallet.currentWalletId
  const record = walletId ? wallet.getWallet(walletId) : undefined
  const account =
    (persist.accountId
      ? record?.accounts.find(item => item.id === persist.accountId)
      : undefined) ??
    (recovery ? record?.accounts.find(item => item.id === recovery.accountId) : undefined) ??
    record?.accounts.find(item => item.derivationIndex === 0) ??
    record?.accounts[0]
  if (!walletId || !account) throw new Error('NEAR skip is missing the wallet account')
  return { walletId, accountId: account.id }
}

function productChainsForSkip(
  available: readonly AccountNetworkFamily[]
): readonly { readonly id: string; readonly family: AccountNetworkFamily }[] {
  const chainEndpointSettings = useSettingsStore.getState().chainEndpointSettings
  return createBuildFeatureGatedChainRegistry(
    createInitialProductChainRegistry(
      DEFAULT_NETWORK,
      resolveEvmNetworkCatalog(DEFAULT_NETWORK, chainEndpointSettings).filter(
        network => network.source === 'custom'
      )
    )
  )
    .list()
    .filter(chain => available.includes(chain.family))
    .map(chain => ({ id: chain.id, family: chain.family }))
}

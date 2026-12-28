import {
  chainIdsForFamilies,
  familiesAfterSkippingNear
} from '@/core/chains/near/near-onboarding-skip'
import {
  clearNearImportAccountPage,
  readNearImportAccountPage
} from '@/infrastructure/chains/near/account-choice-session'
import {
  accountNetworkFamiliesWithoutSelection,
  type AccountNetworkFamily
} from '@/core/wallet/account-network-selection'
import {
  createBuildFeatureGatedChainRegistry,
  createInitialProductChainRegistry
} from '@/core/chains/registry'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import {
  availableSoftwareAccountFamilies,
  setAccountNetworkSelection
} from '@/services/account/account-network-selection-client'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { createOnboardingWallet, importOnboardingWallet } from '@/services/wallet/onboarding'
import { useOnboardingStore } from '@/store/onboarding-store'
import { useSettingsStore } from '@/store/settings-store'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { requestNearAccountChoiceDiscover } from '@/services/chains/near/near-import-account-client'
import {
  readRecoverableNamedAccount,
  requestNearChainOpenAbort,
  requestNearNamedAccountAbandon
} from '@/services/chains/near/near-named-account-client'

export type NearOnboardingSkipPersist =
  | { readonly status: 'unwritten'; readonly mode: 'import' | 'create' }
  | {
      readonly status: 'written'
      readonly walletId?: string
      readonly accountId?: string
      readonly wordCount: 12 | 24 | null
    }

export async function persistNearOnboardingSkip(
  persist: NearOnboardingSkipPersist
): Promise<{ readonly path: string | null }> {
  await requestNearChainOpenAbort().catch(() => undefined)
  if (persist.status === 'unwritten') {
    return persistUnwrittenSkip(persist.mode)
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
  const families = familiesAfterSkippingNear({
    selected: store.selectedNetworkFamilies,
    available: availableSoftwareAccountFamilies(),
    wordCount
  })
  store.setSelectedNetworkFamilies(families)
  store.setNearImportIntent(null)
  try {
    const addWallet = store.flowMode === 'addWallet'
    const path =
      mode === 'import'
        ? await importOnboardingWallet(store.flowMode)
        : await createOnboardingWallet(store.flowMode)
    if (!path) throw new Error('NEAR skip could not save the wallet')
    return { path: addWallet ? '/' : path }
  } catch (error) {
    const current = useOnboardingStore.getState()
    current.setSelectedNetworkFamilies(previousFamilies)
    current.setNearImportIntent(previousIntent)
    throw error
  }
}

async function persistWrittenSkip(persist: {
  readonly walletId?: string
  readonly accountId?: string
  readonly wordCount: 12 | 24 | null
}): Promise<void> {
  const recovery = await readRecoverableNamedAccount()
  if (recovery) {
    const abandoned = await requestNearNamedAccountAbandon(recovery)
    if (abandoned.status !== 'abandoned') {
      throw new Error('NEAR skip could not abandon named-account recovery')
    }
  }
  const marker = await readNearImportAccountPage()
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
  const available = availableSoftwareAccountFamilies()
  const selected =
    account.networkSelections?.[current.currentNetwork] ?? accountNetworkFamiliesWithoutSelection()
  const remainingWithoutNear = selected.filter(family => family !== 'near')
  const knownWordCount =
    persist.wordCount === 12 || persist.wordCount === 24
      ? persist.wordCount
      : (marker?.wordCount ?? null)
  const wordCount =
    remainingWithoutNear.length > 0
      ? knownWordCount === 12 || knownWordCount === 24
        ? knownWordCount
        : 24
      : await resolveSkipWordCount(knownWordCount, scope)
  const families = familiesAfterSkippingNear({
    selected,
    available,
    wordCount
  })
  await useSettingsStore
    .getState()
    .loadSettings()
    .catch(() => undefined)
  const chains = productChainsForSkip(available)
  const chainIds = chainIdsForFamilies({
    families,
    chains,
    currentChainIds: account.networkChainSelections?.[current.currentNetwork]
  })
  await setAccountNetworkSelection({
    walletId: scope.walletId,
    accountId: scope.accountId,
    families,
    chainIds
  })
  await clearNearImportAccountPage()
  await rehydrateWalletStore()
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

async function resolveSkipWordCount(
  wordCount: 12 | 24 | null,
  scope: { readonly walletId: string; readonly accountId: string }
): Promise<12 | 24> {
  if (wordCount === 12 || wordCount === 24) return wordCount
  try {
    const discovered = await requestNearAccountChoiceDiscover({
      kind: 'enable',
      walletId: scope.walletId,
      accountId: scope.accountId
    })
    if (discovered?.wordCount === 12 || discovered?.wordCount === 24) return discovered.wordCount
  } catch {
    // Skip still has to finish when discovery is the thing that failed.
  }
  return 12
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

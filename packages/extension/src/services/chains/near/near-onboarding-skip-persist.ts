import type { NearAccountScope } from '@/core/chains/near/account-creation'
import {
  chainIdsForFamilies,
  familiesAfterSkippingNear
} from '@/core/chains/near/near-onboarding-skip'
import {
  clearNearAddAccountChoice,
  clearNearImportAccountPage,
  readNearAddAccountChoice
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
    }
  | {
      readonly status: 'add-account'
      readonly walletId: string
      readonly derivationIndex: number
    }

export async function persistNearOnboardingSkip(
  persist: NearOnboardingSkipPersist
): Promise<{ readonly path: string | null }> {
  if (persist.status === 'written') {
    await persistWrittenSkip(persist)
    return { path: null }
  }
  await requestNearChainOpenAbort().catch(() => undefined)
  if (persist.status === 'unwritten') {
    return persistUnwrittenSkip(persist.mode)
  }
  await persistAddAccountSkip(persist)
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

async function persistAddAccountSkip(persist: {
  readonly walletId: string
  readonly derivationIndex: number
}): Promise<void> {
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
  let existing = record?.accounts.find(item => item.derivationIndex === stored.derivationIndex)
  if (!record || (stored.createdAccountId && existing?.id !== stored.createdAccountId)) {
    throw new Error('NEAR skip is missing the wallet account')
  }
  let accountId: string
  if (existing) {
    accountId = existing.id
  } else {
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
      existing = useWalletStore
        .getState()
        .getWallet(stored.walletId)
        ?.accounts.find(item => item.derivationIndex === stored.derivationIndex)
      if (!existing) throw error
      accountId = existing.id
    }
  }
  await zcashWalletRuntimeClient.switchAccount(stored.walletId, accountId)
  await rehydrateWalletStore()
  if (existing) await persistAccountFamiliesWithoutNear(stored.walletId, accountId, families)
  await clearNearAddAccountChoice()
}

async function persistWrittenSkip({
  walletId,
  accountId
}: Partial<NearAccountScope>): Promise<void> {
  let requested: NearAccountScope | undefined
  if (walletId !== undefined || accountId !== undefined) {
    if (!walletId || !accountId || !useWalletStore.getState().getAccount(walletId, accountId)) {
      throw new Error('NEAR skip is missing the wallet account')
    }
    requested = { walletId, accountId }
  }
  const recovery = await readRecoverableNamedAccount(requested)
  const scope = requested ?? recovery
  const current = useWalletStore.getState()
  const account = scope && current.getAccount(scope.walletId, scope.accountId)
  if (!scope || !account) throw new Error('NEAR skip is missing the wallet account')
  const selected =
    account.networkSelections?.[current.currentNetwork] ?? accountNetworkFamiliesWithoutSelection()
  const families = familiesAfterSkippingNear(selected)
  await requestNearChainOpenAbort().catch(() => undefined)
  if (recovery) {
    const abandoned = await requestNearNamedAccountAbandon(scope)
    if (abandoned.status !== 'abandoned') {
      throw new Error('NEAR skip could not abandon named-account recovery')
    }
  }
  const wallet = useWalletStore.getState()
  if (wallet.currentWalletId !== scope.walletId || wallet.currentAccountId !== scope.accountId) {
    await zcashWalletRuntimeClient.switchAccount(scope.walletId, scope.accountId)
    await rehydrateWalletStore()
  }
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
  const account = current.getAccount(walletId, accountId)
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

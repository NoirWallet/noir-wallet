import {
  clearNearImportAccountPage,
  stageNearImportAccountPage,
  stageNearMnemonicCreateKind,
  stageNearMnemonicImportChoice
} from '@/infrastructure/chains/near/account-choice-session'
import {
  NEAR_NAMED_ACCOUNT_PATH,
  ONBOARDING_CONGRATULATIONS_PATH,
  type NearMnemonicCreateRouteName
} from '@/core/chains/near/mnemonic-create'
import { resolveNearMnemonicImportChoice } from '@/core/chains/near/mnemonic-import'
import { normalizeAccountName } from '@/core/wallet/account-name'
import {
  generateAddWalletMnemonic,
  provisionAdditionalSoftwareWallet
} from '@/services/wallet/software-wallet-provisioning-client'
import { presentError } from '@/lib/errors'
import { english, type Translator } from '@/i18n/translator'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import {
  onboardingGenerationAttempts,
  onboardingImportAttempts,
  useOnboardingStore,
  type FlowMode
} from '@/store/onboarding-store'
import { rehydrateWalletStore } from '@/store/wallet-store'

const { getState, setState } = useOnboardingStore

function finishProvisioning(route: NearMnemonicCreateRouteName): string {
  getState().clearSensitiveState()
  return route === 'named' ? NEAR_NAMED_ACCOUNT_PATH : ONBOARDING_CONGRATULATIONS_PATH
}

export async function generateSeedPhrase(t: Translator = english): Promise<void> {
  if (getState().isLoading) return
  const attempt = onboardingGenerationAttempts.begin()
  setState({ isLoading: true, error: null })
  try {
    const { flowMode, mnemonicWordCount, password } = getState()
    const words =
      flowMode === 'addWallet'
        ? await generateAddWalletMnemonic(mnemonicWordCount)
        : await zcashWalletRuntimeClient.generatePrimaryMnemonic(mnemonicWordCount, password)
    if (words.length !== mnemonicWordCount) {
      throw new Error('Secure module returned an unexpected recovery phrase length')
    }
    if (!onboardingGenerationAttempts.isCurrent(attempt)) return
    setState({
      seedPhrase: words,
      acknowledgedWarning: false,
      verificationIndices: [],
      selectedVerificationWords: [],
      verificationPassed: false,
      isLoading: false
    })
  } catch (err) {
    if (!onboardingGenerationAttempts.isCurrent(attempt)) return
    setState({
      isLoading: false,
      error: presentError(err, t, t('onboarding.generateFailed'))
    })
  }
}

export async function createOnboardingWallet(
  flowMode: FlowMode,
  t: Translator = english
): Promise<string | null> {
  setState({ isLoading: true, error: null })
  try {
    const {
      seedPhrase,
      password,
      accountName,
      verificationPassed,
      mnemonicWordCount,
      selectedNetworkFamilies
    } = getState()
    if (!verificationPassed || seedPhrase.length !== mnemonicWordCount) {
      throw new Error('Confirm your recovery phrase before creating the wallet')
    }
    if (!selectedNetworkFamilies?.length) throw new Error('Select at least one network')
    await clearNearImportAccountPage()
    await stageNearMnemonicCreateKind(getState().nearAccountKind)
    const input = {
      mode: 'create' as const,
      mnemonic: seedPhrase.join(' '),
      accountName: normalizeAccountName(accountName),
      selectedNetworkFamilies
    }
    const route =
      flowMode === 'addWallet'
        ? (await provisionAdditionalSoftwareWallet(input)).nearCreateRoute
        : await zcashWalletRuntimeClient.provisionPrimarySoftwareWallet({ ...input, password })
    await rehydrateWalletStore()
    return finishProvisioning(route)
  } catch (err) {
    setState({ isLoading: false, error: presentError(err, t) })
    return null
  }
}

export async function importOnboardingWallet(
  flowMode: FlowMode,
  t: Translator = english
): Promise<string | null> {
  const attempt = onboardingImportAttempts.begin()
  setState({ isLoading: true, error: null })
  try {
    const state = getState()
    const { importedSeedPhrase, password, accountName, selectedNetworkFamilies } = state
    const birthdayHeight = state.importZcashHistorySelection?.height
    await stageNearMnemonicImportChoice(
      resolveNearMnemonicImportChoice({
        nearSelected: selectedNetworkFamilies?.includes('near') ?? false,
        kind: state.nearAccountKind,
        intent: state.nearImportIntent
      })
    )
    const input = {
      mode: 'import' as const,
      mnemonic: importedSeedPhrase,
      accountName: normalizeAccountName(accountName),
      ...(birthdayHeight === undefined ? {} : { birthdayHeight }),
      ...(selectedNetworkFamilies === null ? {} : { selectedNetworkFamilies })
    }
    const route =
      flowMode === 'addWallet'
        ? (await provisionAdditionalSoftwareWallet(input)).nearCreateRoute
        : await zcashWalletRuntimeClient.provisionPrimarySoftwareWallet({ ...input, password })
    await rehydrateWalletStore()

    if (!onboardingImportAttempts.isCurrent(attempt)) return null
    if (state.nearImportIntent?.type === 'pending' && route === 'named') {
      await stageNearImportAccountPage(state.mnemonicWordCount)
    }
    return finishProvisioning(route)
  } catch (err) {
    if (!onboardingImportAttempts.isCurrent(attempt)) return null
    setState({ isLoading: false, error: presentError(err, t) })
    return null
  }
}

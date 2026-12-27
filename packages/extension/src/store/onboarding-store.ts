import { create } from 'zustand'
import { WALLET_CONFIG, type MnemonicWordCount } from '@/config/wallet'
import { getNewPasswordValidationError } from '@/core/wallet/password-policy'
import { LatestAttempt } from '@/lib/async-utils'
import type { SoftwareWalletAddressPreviewResult } from '@/core/wallet/software-wallet-preview'
import {
  selectDifferentVerificationIndices,
  type VerificationWordOption
} from '@/core/wallet/recovery-phrase-confirmation'
import { DEFAULT_ACCOUNT_NAME } from '@/core/wallet/account-name'
import type { NearMnemonicAccountKind } from '@/core/chains/near/mnemonic-create'
import type { NearImportIntent } from '@/core/chains/near/mnemonic-import'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import type { ImportZcashHistorySelection } from '@/types/wallet'

export type FlowMode = 'onboarding' | 'addWallet'

export interface OnboardingState {
  flowMode: FlowMode
  mode: 'create' | 'import'
  mnemonicWordCount: MnemonicWordCount
  nearAccountKind: NearMnemonicAccountKind
  nearImportIntent: NearImportIntent | null
  nearImportPreview: Extract<SoftwareWalletAddressPreviewResult, { status: 'ready' }> | null
  accountName: string
  password: string
  confirmPassword: string
  seedPhrase: string[]
  importedSeedPhrase: string
  selectedNetworkFamilies: readonly AccountNetworkFamily[] | null
  birthdayHeight?: number
  importZcashHistorySelection: ImportZcashHistorySelection | null
  agreedToTerms: boolean
  acknowledgedWarning: boolean
  selectedVerificationWords: VerificationWordOption[]
  verificationIndices: number[]
  verificationPassed: boolean
  isLoading: boolean
  error: string | null
  dappRequestId: string | null // Store dApp request ID if onboarding triggered by dApp

  // Actions
  setFlowMode: (mode: FlowMode) => void
  setMode: (mode: 'create' | 'import') => void
  setMnemonicWordCount: (wordCount: MnemonicWordCount) => void
  setNearAccountKind: (kind: NearMnemonicAccountKind) => void
  setNearImportIntent: (intent: NearImportIntent | null) => void
  setNearImportPreview: (
    preview: Extract<SoftwareWalletAddressPreviewResult, { status: 'ready' }> | null
  ) => void
  setAccountName: (accountName: string) => void
  setPassword: (password: string) => void
  setConfirmPassword: (password: string) => void
  setSeedPhrase: (phrase: string[]) => void
  setImportedSeedPhrase: (phrase: string) => void
  setSelectedNetworkFamilies: (families: readonly AccountNetworkFamily[] | null) => void
  setBirthdayHeight: (height?: number) => void
  setImportZcashHistorySelection: (selection: ImportZcashHistorySelection | null) => void
  setAgreedToTerms: (agreed: boolean) => void
  setAcknowledgedWarning: (acknowledged: boolean) => void
  setDappRequestId: (requestId: string | null) => void
  selectVerificationWord: (option: VerificationWordOption) => void
  refreshVerificationChallenge: () => void
  verifySeedPhrase: () => boolean
  clearError: () => void
  clearSensitiveState: () => void
  reset: () => void
  validatePassword: () => boolean
}

export const onboardingImportAttempts = new LatestAttempt()
export const onboardingGenerationAttempts = new LatestAttempt()

function clearedSensitiveOnboardingState(): Pick<
  OnboardingState,
  | 'password'
  | 'confirmPassword'
  | 'seedPhrase'
  | 'importedSeedPhrase'
  | 'selectedNetworkFamilies'
  | 'nearImportIntent'
  | 'nearImportPreview'
  | 'birthdayHeight'
  | 'importZcashHistorySelection'
  | 'acknowledgedWarning'
  | 'selectedVerificationWords'
  | 'verificationIndices'
  | 'verificationPassed'
  | 'isLoading'
  | 'error'
> {
  return {
    password: '',
    confirmPassword: '',
    seedPhrase: [],
    importedSeedPhrase: '',
    selectedNetworkFamilies: null,
    nearImportIntent: null,
    nearImportPreview: null,
    birthdayHeight: undefined,
    importZcashHistorySelection: null,
    acknowledgedWarning: false,
    selectedVerificationWords: [],
    verificationIndices: [],
    verificationPassed: false,
    isLoading: false,
    error: null
  }
}

export const useOnboardingStore = create<OnboardingState>((set, get) => ({
  flowMode: 'onboarding',
  mode: 'create',
  mnemonicWordCount: WALLET_CONFIG.MNEMONIC_LENGTH,
  nearAccountKind: 'named',
  nearImportIntent: null,
  nearImportPreview: null,
  accountName: DEFAULT_ACCOUNT_NAME,
  password: '',
  confirmPassword: '',
  seedPhrase: [],
  importedSeedPhrase: '',
  selectedNetworkFamilies: null,
  birthdayHeight: undefined,
  importZcashHistorySelection: null,
  agreedToTerms: false,
  acknowledgedWarning: false,
  selectedVerificationWords: [],
  verificationIndices: [],
  verificationPassed: false,
  isLoading: false,
  error: null,
  dappRequestId: null,

  setFlowMode: flowMode => {
    onboardingGenerationAttempts.invalidate()
    set({
      flowMode,
      seedPhrase: [],
      verificationPassed: false,
      selectedNetworkFamilies: null,
      nearImportIntent: null,
      nearImportPreview: null,
      importZcashHistorySelection: null
    })
  },
  setMode: mode => {
    onboardingGenerationAttempts.invalidate()
    set({
      mode,
      seedPhrase: [],
      verificationPassed: false,
      selectedNetworkFamilies: null,
      nearImportIntent: null,
      nearImportPreview: null
    })
  },
  setMnemonicWordCount: mnemonicWordCount => {
    onboardingImportAttempts.invalidate()
    onboardingGenerationAttempts.invalidate()
    set({
      mnemonicWordCount,
      seedPhrase: [],
      importedSeedPhrase: '',
      selectedNetworkFamilies: null,
      nearImportIntent: null,
      nearImportPreview: null,
      selectedVerificationWords: [],
      verificationIndices: [],
      verificationPassed: false,
      birthdayHeight: undefined,
      importZcashHistorySelection: null,
      isLoading: false,
      error: null
    })
  },
  setNearAccountKind: nearAccountKind => set({ nearAccountKind }),
  setNearImportIntent: nearImportIntent => set({ nearImportIntent }),
  setNearImportPreview: nearImportPreview => set({ nearImportPreview }),
  setAccountName: accountName => set({ accountName, error: null }),
  setPassword: password => set({ password, error: null }),
  setConfirmPassword: confirmPassword => set({ confirmPassword, error: null }),
  setSeedPhrase: seedPhrase => set({ seedPhrase, verificationPassed: false }),
  setImportedSeedPhrase: importedSeedPhrase => {
    onboardingImportAttempts.invalidate()
    const phraseChanged = importedSeedPhrase !== get().importedSeedPhrase
    set({
      importedSeedPhrase,
      ...(phraseChanged ? { nearImportIntent: null, nearImportPreview: null } : {}),
      error: null,
      isLoading: false
    })
  },
  setSelectedNetworkFamilies: selectedNetworkFamilies => set({ selectedNetworkFamilies }),
  setBirthdayHeight: birthdayHeight => set({ birthdayHeight }),
  setImportZcashHistorySelection: importZcashHistorySelection =>
    set({ importZcashHistorySelection }),
  setAgreedToTerms: agreedToTerms => set({ agreedToTerms, error: null }),
  setAcknowledgedWarning: acknowledgedWarning => set({ acknowledgedWarning }),
  setDappRequestId: dappRequestId => set({ dappRequestId }),

  selectVerificationWord: option =>
    set(state => {
      const isDistractor =
        option.optionId < 0 &&
        option.optionId >= 2 - state.seedPhrase.length &&
        typeof option.word === 'string' &&
        option.word.length > 0 &&
        !state.seedPhrase.includes(option.word)
      if (
        !Number.isSafeInteger(option.optionId) ||
        (!isDistractor && state.seedPhrase[option.optionId] !== option.word)
      ) {
        return state
      }

      const isSelected = state.selectedVerificationWords.some(
        selected => selected.optionId === option.optionId
      )
      const selectedVerificationWords = isSelected
        ? state.selectedVerificationWords.filter(selected => selected.optionId !== option.optionId)
        : [...state.selectedVerificationWords, option].slice(0, 2)
      return { selectedVerificationWords, verificationPassed: false, error: null }
    }),

  refreshVerificationChallenge: () =>
    set(state => ({
      verificationIndices: selectDifferentVerificationIndices(
        state.seedPhrase.length,
        state.verificationIndices
      ),
      selectedVerificationWords: [],
      verificationPassed: false,
      error: null
    })),

  clearError: () => set({ error: null }),
  clearSensitiveState: () => set(clearedSensitiveOnboardingState()),

  verifySeedPhrase: () => {
    const { verificationIndices, seedPhrase, selectedVerificationWords } = get()
    const isCorrect =
      verificationIndices.length === 2 &&
      verificationIndices[0] !== verificationIndices[1] &&
      selectedVerificationWords.length === 2 &&
      selectedVerificationWords.every(
        (option, index) =>
          option.optionId === verificationIndices[index] &&
          option.word === seedPhrase[verificationIndices[index]]
      )
    if (!isCorrect) {
      set({
        selectedVerificationWords: [],
        verificationPassed: false,
        error: null
      })
      return false
    }
    set({ verificationPassed: true, error: null })
    return true
  },

  validatePassword: () => {
    const { password, confirmPassword, agreedToTerms } = get()
    const passwordError = getNewPasswordValidationError(password)
    if (passwordError) {
      set({ error: passwordError })
      return false
    }
    if (password !== confirmPassword) {
      set({ error: 'Passwords do not match' })
      return false
    }
    if (!agreedToTerms) {
      set({ error: 'Please agree to the Terms of Use' })
      return false
    }
    return true
  },

  reset: () => {
    // Preserve dappRequestId when resetting - it's set before onboarding and needed after
    const currentDappRequestId = get().dappRequestId
    onboardingImportAttempts.invalidate()
    onboardingGenerationAttempts.invalidate()
    set({
      flowMode: 'onboarding',
      mode: 'create',
      mnemonicWordCount: WALLET_CONFIG.MNEMONIC_LENGTH,
      nearAccountKind: 'named',
      nearImportIntent: null,
      nearImportPreview: null,
      accountName: DEFAULT_ACCOUNT_NAME,
      password: '',
      confirmPassword: '',
      seedPhrase: [],
      importedSeedPhrase: '',
      selectedNetworkFamilies: null,
      birthdayHeight: undefined,
      importZcashHistorySelection: null,
      agreedToTerms: false,
      acknowledgedWarning: false,
      selectedVerificationWords: [],
      verificationIndices: [],
      verificationPassed: false,
      isLoading: false,
      error: null,
      dappRequestId: currentDappRequestId // Keep dappRequestId
    })
  }
}))

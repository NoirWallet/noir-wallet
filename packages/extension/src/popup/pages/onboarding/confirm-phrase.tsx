import { useMemo, useState } from 'react'
import { Button } from '../../components/ui/button'
import { PageHeader } from '../../components/common/PageHeader'
import { highlightPhraseOrdinals } from '../../components/seed-phrase/highlight-phrase-ordinals'
import { WordTag } from '../../components/seed-phrase/WordTag'
import { useNavigate } from '../../provider/Router'
import { useOnboardingStore } from '@/store/onboarding-store'
import { createOnboardingWallet } from '@/services/wallet/onboarding'
import {
  NEAR_NAMED_ACCOUNT_PATH,
  nearMnemonicCreateOpensAccountPage
} from '@/core/chains/near/mnemonic-create'
import { shuffleVerificationWordOptions } from '@/core/wallet/recovery-phrase-confirmation'
import { useTranslation } from '@/i18n'
import { useWalletStore } from '@/store/wallet-store'

const englishOrdinal = new Intl.PluralRules('en', { type: 'ordinal' })
const ordinalSuffix = { one: 'st', two: 'nd', few: 'rd', other: 'th', zero: 'th', many: 'th' }

export function ConfirmPhrase() {
  const { t, locale } = useTranslation()
  const { navigate, replace, goBack } = useNavigate()
  const [mismatchMessage, setMismatchMessage] = useState<string | null>(null)
  const {
    flowMode,
    seedPhrase,
    verificationIndices,
    selectedVerificationWords,
    error,
    isLoading,
    selectVerificationWord,
    verifySeedPhrase,
    clearError
  } = useOnboardingStore()

  const shuffledWordOptions = useMemo(() => {
    if (seedPhrase.length === 0 || verificationIndices.length !== 2) return []
    return shuffleVerificationWordOptions(seedPhrase, verificationIndices)
  }, [seedPhrase, verificationIndices])

  const formatPosition = (number: number) =>
    locale === 'en' ? `${number}${ordinalSuffix[englishOrdinal.select(number)]}` : number
  const firstPosition = formatPosition(verificationIndices[0] + 1)
  const secondPosition = formatPosition(verificationIndices[1] + 1)

  const handleBack = () => {
    clearError()
    goBack()
  }

  const handleNext = async () => {
    if (!verifySeedPhrase()) {
      setMismatchMessage(t('onboarding.phraseWordsMismatch'))
      return
    }
    setMismatchMessage(null)
    const state = useOnboardingStore.getState()
    const network = useWalletStore.getState().currentNetwork
    if (
      nearMnemonicCreateOpensAccountPage({
        network: network === 'mainnet' ? 'mainnet' : 'testnet',
        nearSelected: state.selectedNetworkFamilies?.includes('near') ?? false,
        wordCount: state.seedPhrase.length
      })
    ) {
      navigate(NEAR_NAMED_ACCOUNT_PATH)
      return
    }
    const destination = await createOnboardingWallet(flowMode, t)
    if (destination) replace(destination)
  }

  return (
    <div className="page-container">
      <PageHeader title={t('onboarding.confirmPhrase')} showBack onBack={handleBack} />

      <div className="flex-1 px-5 pt-3 overflow-y-auto">
        <p className="text-sm text-muted mb-4">
          {highlightPhraseOrdinals(
            t('onboarding.selectPhraseWords', {
              first: firstPosition,
              second: secondPosition
            }),
            [String(firstPosition), String(secondPosition)]
          )}
        </p>

        <div className="flex flex-wrap gap-2">
          {shuffledWordOptions.map(option => (
            <WordTag
              key={option.optionId}
              word={option.word}
              selected={selectedVerificationWords.some(
                selected => selected.optionId === option.optionId
              )}
              onClick={() => {
                if (isLoading) return
                setMismatchMessage(null)
                selectVerificationWord(option)
              }}
            />
          ))}
        </div>

        {selectedVerificationWords.length > 0 && (
          <div className="mt-4 p-3 bg-card rounded-lg">
            <p className="text-sm text-muted mb-2">{t('onboarding.selectedWords')}</p>
            <div className="flex gap-2">
              {selectedVerificationWords.map((option, index) => (
                <span key={option.optionId} className="text-foreground font-mono">
                  {t('onboarding.ordinal', {
                    number: formatPosition(verificationIndices[index] + 1)
                  })}
                  : {option.word}
                </span>
              ))}
            </div>
          </div>
        )}

        {(mismatchMessage ?? error) && (
          <p role="alert" className="mt-4 text-sm text-danger">
            {mismatchMessage ?? error}
          </p>
        )}

        {isLoading && (
          <div className="mt-4 flex items-center gap-2 text-muted">
            <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-primary"></div>
            <span className="text-sm" role="status">
              {t('onboarding.creatingWallet')}
            </span>
          </div>
        )}
      </div>

      <div className="px-5 pb-5">
        <Button
          onClick={handleNext}
          disabled={selectedVerificationWords.length !== 2 || isLoading}
          className="w-full h-[45px]"
        >
          {t(isLoading ? 'onboarding.creating' : 'onboarding.confirm')}
        </Button>
      </div>
    </div>
  )
}

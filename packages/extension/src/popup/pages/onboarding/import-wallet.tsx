import { useEffect, useMemo, useState, useRef, KeyboardEvent } from 'react'
import { Input } from '../../components/ui/input'
import { Button } from '../../components/ui/button'
import { PageHeader } from '../../components/common/PageHeader'
import { useNavigate } from '../../provider/Router'
import { useOnboardingStore } from '@/store/onboarding-store'
import { validateEnglishMnemonicWords } from '@/core/wallet/mnemonic-validation'
import { getDefaultImportNetworkFamilies } from '@/core/wallet/account-network-selection'
import { availableSoftwareAccountFamilies } from '@/services/account/account-network-selection-client'
import { zcashWalletRuntimeClient } from '@/services/chains/zcash/zcash-wallet-runtime-client'
import { LatestAttempt } from '@/lib/async-utils'
import { useTranslation } from '@/i18n'

type ValidationError = 'exactWordCount' | 'invalidEnglishWords' | 'invalidChecksum'

export function ImportWallet() {
  const { t } = useTranslation()
  const { navigate, goBack } = useNavigate()
  const {
    flowMode,
    mnemonicWordCount,
    importedSeedPhrase,
    setImportedSeedPhrase,
    setBirthdayHeight,
    setImportZcashHistorySelection,
    selectedNetworkFamilies,
    setSelectedNetworkFamilies,
    setNearImportPreview,
    error
  } = useOnboardingStore()
  const [checking, setChecking] = useState(false)
  const [blockedWalletName, setBlockedWalletName] = useState<string | null>(null)
  const [previewFailed, setPreviewFailed] = useState(false)
  const continueAttempts = useRef(new LatestAttempt())

  useEffect(() => {
    const attempts = continueAttempts.current
    return () => attempts.invalidate()
  }, [])

  const [words, setWords] = useState<string[]>(() => {
    const importedWords = importedSeedPhrase.trim().split(/\s+/).filter(Boolean)
    return importedWords.length === mnemonicWordCount
      ? importedWords
      : Array(mnemonicWordCount).fill('')
  })
  const inputRefs = useRef<(HTMLInputElement | null)[]>([])
  const [validationError, setValidationError] = useState<ValidationError | null>(null)
  const mnemonicValidation = useMemo(
    () => validateEnglishMnemonicWords(words, mnemonicWordCount),
    [mnemonicWordCount, words]
  )
  const invalidWordIndexes = useMemo(
    () => new Set(mnemonicValidation.invalidWordIndexes),
    [mnemonicValidation.invalidWordIndexes]
  )
  const handleWordChange = (index: number, value: string) => {
    setValidationError(null)
    setBlockedWalletName(null)
    setPreviewFailed(false)
    setImportedSeedPhrase('')

    if (value.includes(' ')) {
      const pastedWords = value.trim() ? value.trim().split(/\s+/) : []
      if (index + pastedWords.length > mnemonicWordCount) {
        setValidationError('exactWordCount')
        return
      }
      const newWordsFromPaste = [...words]
      pastedWords.forEach((word, i) => {
        newWordsFromPaste[index + i] = word.toLowerCase()
      })
      setWords(newWordsFromPaste)

      const nextIndex = Math.min(index + pastedWords.length, mnemonicWordCount - 1)
      inputRefs.current[nextIndex]?.focus()
      return
    }

    const newWords = [...words]
    newWords[index] = value.trim().toLowerCase()
    setWords(newWords)
  }

  const handleKeyDown = (index: number, e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Backspace' && !words[index] && index > 0) {
      inputRefs.current[index - 1]?.focus()
    }
    if (e.key === ' ' && words[index] && index < mnemonicWordCount - 1) {
      e.preventDefault()
      inputRefs.current[index + 1]?.focus()
    }
  }

  const handleContinue = async () => {
    if (mnemonicValidation.invalidWordIndexes.length > 0) {
      setValidationError('invalidEnglishWords')
      return
    }

    if (!mnemonicValidation.isValid) {
      setValidationError('invalidChecksum')
      return
    }

    const seedPhrase = mnemonicValidation.phrase
    if (!seedPhrase) return
    const availableFamilies = availableSoftwareAccountFamilies()
    const selected =
      selectedNetworkFamilies ??
      getDefaultImportNetworkFamilies(mnemonicWordCount, availableFamilies)
    const attempt = continueAttempts.current.begin()
    setSelectedNetworkFamilies(selected)
    setImportedSeedPhrase(seedPhrase)
    setBirthdayHeight(undefined)
    setImportZcashHistorySelection(null)
    setChecking(true)
    setBlockedWalletName(null)
    setPreviewFailed(false)
    try {
      const preview = await zcashWalletRuntimeClient.previewSoftwareWalletAddresses({
        mnemonic: seedPhrase,
        selectedNetworkFamilies: selected
      })
      if (!continueAttempts.current.isCurrent(attempt)) return
      if (preview.matchingWallet && flowMode !== 'addWallet') {
        setBlockedWalletName(preview.matchingWallet.walletName)
        return
      }
      setNearImportPreview(preview)
      navigate('/onboarding/import-accounts')
    } catch {
      if (!continueAttempts.current.isCurrent(attempt)) return
      setPreviewFailed(true)
    } finally {
      if (continueAttempts.current.isCurrent(attempt)) setChecking(false)
    }
  }

  const handleBack = () => {
    continueAttempts.current.invalidate()
    setImportedSeedPhrase('')
    goBack()
  }

  const isAllFilled = words.every(word => word.trim() !== '')
  const message = blockedWalletName
    ? t('onboarding.nearMnemonicAlreadyUsed', { wallet: blockedWalletName })
    : previewFailed
      ? t('onboarding.addressesFailed')
      : validationError
        ? t(`onboarding.${validationError}`, { count: mnemonicWordCount })
        : error

  return (
    <div className="page-container">
      <PageHeader title={t('onboarding.importPhrase')} showBack onBack={handleBack} />
      <div className="page-content px-5 py-6">
        <div className="mb-6">
          <div className="flex items-center gap-1.5 text-sm text-muted">
            <span>{t('onboarding.enterPhrase', { count: mnemonicWordCount })}</span>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3 mb-6">
          {words.map((word, index) => (
            <div key={index}>
              <Input
                ref={el => {
                  inputRefs.current[index] = el
                }}
                type="text"
                value={word}
                onChange={e => handleWordChange(index, e.target.value)}
                onKeyDown={e => handleKeyDown(index, e)}
                aria-label={t('onboarding.wordNumber', { number: index + 1 })}
                aria-invalid={invalidWordIndexes.has(index)}
                placeholder=""
                className="w-full h-[52px] text-sm rounded-xl px-3 pl-8"
                startContent={<span className="text-sm text-muted">{index + 1}.</span>}
                classNames={{
                  startContent: 'left-3'
                }}
              />
            </div>
          ))}
        </div>
        {message && (
          <p role="alert" className="text-sm text-destructive mb-4">
            {message}
          </p>
        )}
      </div>
      <div className="page-footer">
        <Button
          onClick={() => void handleContinue()}
          disabled={!isAllFilled || checking}
          isLoading={checking}
          className="w-full h-[45px]"
        >
          {t('onboarding.continue')}
        </Button>
      </div>
    </div>
  )
}

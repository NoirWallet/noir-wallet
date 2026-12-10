import { useCallback, useEffect, useRef, useState, type RefObject } from 'react'
import { shuffleVerificationWordOptions } from '@/core/wallet/recovery-phrase-confirmation'
import type { VerificationWordOption } from '@/core/wallet/recovery-phrase-confirmation'
import { readNearChainPublicKey } from '@/core/chains/near/access-keys'
import { formatHardwareSigningError } from '@/lib/hardware-signing-error'
import {
  clearNearLedgerKeySession,
  openNearLedgerKeyTab,
  subscribeNearLedgerKeyTab,
  type NearLedgerKeyRequestInput,
  type NearLedgerKeyTab
} from '@/lib/near-ledger-key-tab'
import { InlineError } from '@/popup/components/common/InlineError'
import { LabeledCheckbox } from '@/popup/components/common/LabeledCheckbox'
import { BackupWarningBox } from '@/popup/components/seed-phrase/BackupWarningBox'
import { SeedPhraseDisplay } from '@/popup/components/seed-phrase/SeedPhraseDisplay'
import { CopyToast, useCopyToClipboard } from '@/popup/components/common/CopyToast'
import { Button } from '@/popup/components/ui/button'
import { NearKeyTypeSelector } from '@/popup/components/near/access-keys/NearKeyTypeSelector'
import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import {
  pollNearAccessKeyOperation,
  requestNearAccessKeyAdd,
  requestNearAccessKeyDraft,
  requestNearAccessKeyDraftDiscard,
  requestNearAccessKeyImport,
  requestNearAccessKeyWalletPhrase,
  type NearAccessKeyCopyKey,
  type NearAccessKeySchemeName,
  type NearAccessKeyScope,
  type ParsedAddOption
} from './access-key-client'
import { NEAR_ACCESS_KEY_SECRET_CLEAR_MS } from './access-key-screen'

type Phrase = {
  readonly draftId: string | null
  readonly words: readonly string[]
  readonly indexes: readonly [number, number]
}

type AddMethod = 'generate' | 'hardware'

type AddStep =
  | { readonly kind: 'method'; readonly method: AddMethod }
  | {
      readonly kind: 'scheme'
      readonly method: AddMethod
      readonly options: readonly ParsedAddOption[]
      readonly scheme: NearAccessKeySchemeName
      readonly errorKey: NearAccessKeyCopyKey | null
    }
  | {
      readonly kind: 'backup'
      readonly option: ParsedAddOption
      readonly phrase: Phrase
      readonly revealed: boolean
      readonly saved: boolean
    }
  | {
      readonly kind: 'words'
      readonly option: ParsedAddOption
      readonly phrase: Phrase
      readonly choices: readonly VerificationWordOption[]
      readonly selected: readonly VerificationWordOption[]
      readonly errorKey: NearAccessKeyCopyKey | null
    }
  | { readonly kind: 'working'; readonly messageKey: NearAccessKeyCopyKey }

const englishOrdinal = new Intl.PluralRules('en', { type: 'ordinal' })
const ordinalSuffix = { one: 'st', two: 'nd', few: 'rd', other: 'th', zero: 'th', many: 'th' }

export function NearAccessKeyAddBody({
  scope,
  password,
  accountIndex,
  options,
  onDone,
  onBackChange
}: {
  readonly scope: NearAccessKeyScope
  readonly password: string
  readonly accountIndex: number
  readonly options: readonly ParsedAddOption[]
  readonly onDone: () => void
  readonly onBackChange?: (back: (() => void) | null) => void
}) {
  const { t, locale } = useTranslation(nearAccessKeyMessages)
  const { copyToClipboard, showToast, copyFailed } = useCopyToClipboard()
  const [step, setStep] = useState<AddStep>({ kind: 'method', method: 'generate' })
  const optionsRef = useRef(options)
  optionsRef.current = options
  const draftIdRef = useRef<string | null>(null)
  const alive = useRef(true)
  const { busy, setBusy, deviceError, setDeviceError, waiting, openLedgerTab } =
    useNearLedgerKeyTab(onDone, alive)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
      const draftId = draftIdRef.current
      draftIdRef.current = null
      if (draftId) void requestNearAccessKeyDraftDiscard({ scope, draftId })
    }
  }, [scope.walletId, scope.accountId])

  useEffect(() => {
    if (!onBackChange) return
    if (step.kind === 'method' || step.kind === 'working' || (busy && step.kind === 'words')) {
      onBackChange(null)
      return
    }
    const current = step
    onBackChange(() => {
      if (current.kind === 'scheme') {
        setBusy(false)
        setDeviceError(null)
        setStep({ kind: 'method', method: current.method })
        return
      }
      if (current.kind === 'backup') {
        setStep({
          kind: 'scheme',
          method: 'generate',
          options: optionsRef.current,
          scheme: current.option.scheme,
          errorKey: null
        })
        return
      }
      if (current.kind === 'words') {
        setStep({
          kind: 'backup',
          option: current.option,
          phrase: current.phrase,
          revealed: true,
          saved: false
        })
      }
    })
    return () => onBackChange(null)
  }, [busy, onBackChange, step])

  const formatPosition = (number: number) =>
    locale === 'en' ? `${number}${ordinalSuffix[englishOrdinal.select(number)]}` : number

  const continueFromMethod = () => {
    if (step.kind !== 'method' || busy) return
    const scheme: NearAccessKeySchemeName = step.method === 'hardware' ? 'ed25519' : 'ml-dsa-65'
    const selected = options.some(option => option.scheme === scheme) ? scheme : options[0]?.scheme
    if (!selected) return
    setStep({ kind: 'scheme', method: step.method, options, scheme: selected, errorKey: null })
  }

  const continueFromScheme = async () => {
    if (step.kind !== 'scheme' || busy) return
    if (step.method === 'hardware') {
      if (step.scheme !== 'ed25519') return
      await connectHardware()
      return
    }
    const option = step.options.find(item => item.scheme === step.scheme)
    if (!option) return
    setBusy(true)
    if (option.source === 'wallet-seed') {
      const preview = await requestNearAccessKeyWalletPhrase(scope)
      if (!alive.current) return
      setBusy(false)
      if (!preview.ok) {
        setStep({ ...step, errorKey: preview.messageKey })
        return
      }
      setStep({
        kind: 'backup',
        option,
        phrase: {
          draftId: null,
          words: preview.value.words,
          indexes: preview.value.confirmIndexes
        },
        revealed: false,
        saved: false
      })
      return
    }
    const created = await requestNearAccessKeyDraft({ scope, scheme: option.scheme })
    if (!alive.current) {
      if (created.ok)
        void requestNearAccessKeyDraftDiscard({ scope, draftId: created.value.draftId })
      return
    }
    setBusy(false)
    if (!created.ok) {
      setStep({ ...step, errorKey: created.messageKey })
      return
    }
    draftIdRef.current = created.value.draftId
    setStep({
      kind: 'backup',
      option,
      phrase: {
        draftId: created.value.draftId,
        words: created.value.words,
        indexes: created.value.confirmIndexes
      },
      revealed: false,
      saved: false
    })
  }

  const connectHardware = async () => {
    if (step.kind !== 'scheme' || busy) return
    setDeviceError(null)
    setStep({ ...step, errorKey: null })
    await openLedgerTab({
      purpose: 'add',
      walletId: scope.walletId,
      accountId: scope.accountId,
      accountIndex,
      password
    })
  }

  const submitGenerated = async (
    current: Extract<AddStep, { kind: 'words' }>,
    answers: readonly [string, string]
  ) => {
    setBusy(true)
    if (current.phrase.draftId) draftIdRef.current = null
    const started = current.phrase.draftId
      ? await requestNearAccessKeyAdd({
          scope,
          password,
          source: 'draft',
          draftId: current.phrase.draftId,
          answers: [answers[0].trim(), answers[1].trim()]
        })
      : await requestNearAccessKeyAdd({
          scope,
          password,
          source: 'wallet-seed',
          answers: [answers[0].trim(), answers[1].trim()],
          confirmIndexes: current.phrase.indexes
        })
    if (!alive.current) return
    if (!started.ok) {
      if (current.phrase.draftId) draftIdRef.current = current.phrase.draftId
      setBusy(false)
      setStep({ ...current, errorKey: started.messageKey })
      return
    }
    const polled = await pollNearAccessKeyOperation({
      scope,
      opId: started.value.opId,
      onPhase: () => undefined,
      shouldContinue: () => alive.current
    })
    if (!alive.current) return
    setBusy(false)
    if (!polled.ok) {
      if (current.phrase.draftId) draftIdRef.current = current.phrase.draftId
      setStep({
        ...current,
        errorKey: polled.status === 'stopped' ? null : polled.messageKey
      })
      return
    }
    onDone()
  }

  return (
    <div className="space-y-4">
      <CopyToast show={showToast} error={copyFailed} />
      {waiting ? <p className="text-xs text-muted">{t('continueInLedgerTab')}</p> : null}
      {deviceError ? <InlineError message={deviceError} /> : null}
      {step.kind === 'method' ? (
        <>
          <MethodChoices
            label={t('addKey')}
            method={step.method}
            choices={[
              { id: 'generate', title: t('generateNewKey'), body: t('generateNewKeyBody') },
              { id: 'hardware', title: t('hardwareKey'), body: t('hardwareKeyBody') }
            ]}
            onChange={method => setStep({ kind: 'method', method })}
          />
          <Button type="button" className="h-[45px] w-full" onClick={continueFromMethod}>
            {t('continue')}
          </Button>
        </>
      ) : null}
      {step.kind === 'scheme' ? (
        <>
          <NearKeyTypeSelector
            value={step.scheme}
            options={step.options}
            onChange={scheme => {
              setDeviceError(null)
              setStep({ ...step, scheme, errorKey: null })
            }}
          />
          {step.method === 'hardware' && step.scheme === 'ml-dsa-65' ? (
            <p className="text-sm text-muted">{t('ledgerReadOnly')}</p>
          ) : null}
          {step.errorKey ? <InlineError message={t(step.errorKey)} /> : null}
          <Button
            type="button"
            className="h-[45px] w-full"
            isLoading={busy || (waiting && step.method === 'hardware')}
            disabled={step.method === 'hardware' && step.scheme !== 'ed25519'}
            onClick={() => void continueFromScheme()}
          >
            {step.method === 'hardware' ? t('connectLedger') : t('continue')}
          </Button>
        </>
      ) : null}
      {step.kind === 'backup' ? (
        <>
          <BackupWarningBox title={t('backupWarningTitle')}>
            <p className="text-sm text-foreground/80">{t('phraseWarning')}</p>
          </BackupWarningBox>
          <SeedPhraseDisplay
            words={[...step.phrase.words]}
            blurred={!step.revealed}
            onReveal={() => setStep({ ...step, revealed: true })}
            onCopy={() =>
              void copyToClipboard(step.phrase.words.join(' '), 'near-access-key-seed', {
                toastOnSuccess: true,
                clearAfterMs: NEAR_ACCESS_KEY_SECRET_CLEAR_MS
              })
            }
          />
          <LabeledCheckbox
            checked={step.saved}
            onChange={saved => setStep({ ...step, saved })}
            label={t('savedIt')}
          />
          <Button
            type="button"
            className="h-[45px] w-full"
            disabled={!step.saved}
            onClick={() =>
              setStep({
                kind: 'words',
                option: step.option,
                phrase: step.phrase,
                choices: shuffleVerificationWordOptions(step.phrase.words, step.phrase.indexes),
                selected: [],
                errorKey: null
              })
            }
          >
            {t('next')}
          </Button>
        </>
      ) : null}
      {step.kind === 'words' ? (
        <>
          <p className="text-sm text-muted">
            {t('selectPhraseWords', {
              first: formatPosition(step.phrase.indexes[0] + 1),
              second: formatPosition(step.phrase.indexes[1] + 1)
            })}
          </p>
          <div className="flex flex-wrap gap-2">
            {step.choices.map(option => {
              const selectedIndex = step.selected.findIndex(
                item => item.optionId === option.optionId
              )
              const wordIndex = step.phrase.indexes[selectedIndex]
              const position =
                selectedIndex < 0 || wordIndex === undefined
                  ? null
                  : t('wordPosition', { position: formatPosition(wordIndex + 1) })
              return (
                <WordButton
                  key={option.optionId}
                  word={option.word}
                  position={position}
                  onClick={() =>
                    setStep({
                      ...step,
                      selected: toggleWord(step.selected, option),
                      errorKey: null
                    })
                  }
                />
              )
            })}
          </div>
          {step.selected.length > 0 ? (
            <div className="rounded-lg bg-card p-3">
              <p className="mb-2 text-sm text-muted">{t('selectedWords')}</p>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {step.selected.map((option, index) => {
                  const wordIndex = step.phrase.indexes[index]
                  if (wordIndex === undefined) return null
                  return (
                    <span key={option.optionId} className="font-mono text-sm text-foreground">
                      {t('wordPosition', { position: formatPosition(wordIndex + 1) })}:{' '}
                      {option.word}
                    </span>
                  )
                })}
              </div>
            </div>
          ) : null}
          {step.errorKey ? <InlineError message={t(step.errorKey)} /> : null}
          <Button
            type="button"
            className="h-[45px] w-full"
            disabled={step.selected.length !== 2}
            isLoading={busy}
            onClick={() => void submitGenerated(step, confirmationAnswers(step.selected))}
          >
            {t('confirm')}
          </Button>
        </>
      ) : null}
    </div>
  )
}

export function NearAccessKeyImportBody({
  scope,
  password,
  absentPublicKeys,
  onDone,
  onBackChange
}: {
  readonly scope: NearAccessKeyScope
  readonly password: string
  readonly absentPublicKeys: readonly string[]
  readonly onDone: () => void
  readonly onBackChange?: (back: (() => void) | null) => void
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  const [method, setMethod] = useState<'material' | 'hardware'>('material')
  const [stage, setStage] = useState<'choose' | 'material'>('choose')
  const [material, setMaterial] = useState('')
  const [errorKey, setErrorKey] = useState<NearAccessKeyCopyKey | null>(null)
  const alive = useRef(true)
  const { busy, setBusy, deviceError, setDeviceError, waiting, openLedgerTab } =
    useNearLedgerKeyTab(onDone, alive)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])

  useEffect(() => {
    if (!onBackChange) return
    if (stage === 'choose') {
      onBackChange(null)
      return
    }
    onBackChange(() => {
      setErrorKey(null)
      setDeviceError(null)
      setStage('choose')
    })
    return () => onBackChange(null)
  }, [onBackChange, stage])

  const submitMaterial = async () => {
    if (busy || material.trim().length === 0) return
    setBusy(true)
    setErrorKey(null)
    const result = await requestNearAccessKeyImport({
      scope,
      privateKey: material.trim(),
      password
    })
    if (!alive.current) return
    setBusy(false)
    if (!result.ok) {
      setErrorKey(result.messageKey)
      return
    }
    onDone()
  }

  const submitHardware = async () => {
    if (busy) return
    setErrorKey(null)
    setDeviceError(null)
    const ed25519Keys = absentPublicKeys.filter(isEd25519PublicKey)
    if (ed25519Keys.length === 0) {
      setErrorKey('keyNotForAccount')
      return
    }
    await openLedgerTab({
      purpose: 'import',
      walletId: scope.walletId,
      accountId: scope.accountId,
      password,
      absentPublicKeys: ed25519Keys
    })
  }

  return (
    <div className="space-y-4">
      {waiting ? <p className="text-xs text-muted">{t('continueInLedgerTab')}</p> : null}
      {deviceError ? <InlineError message={deviceError} /> : null}
      {stage === 'choose' ? (
        <>
          <MethodChoices
            label={t('importKey')}
            method={method}
            choices={[
              {
                id: 'material',
                title: t('privateKeyOrSeed'),
                body: t('privateKeyOrSeedBody')
              },
              { id: 'hardware', title: t('hardwareKey'), body: t('hardwareKeyBody') }
            ]}
            onChange={setMethod}
          />
          {errorKey ? <InlineError message={t(errorKey)} /> : null}
          <Button
            type="button"
            className="h-[45px] w-full"
            isLoading={busy || (waiting && method === 'hardware')}
            onClick={() => {
              if (method === 'hardware') {
                void submitHardware()
                return
              }
              setErrorKey(null)
              setStage('material')
            }}
          >
            {method === 'hardware' ? t('connectLedger') : t('continue')}
          </Button>
        </>
      ) : (
        <>
          <textarea
            className="min-h-28 w-full rounded-lg border border-white/10 bg-popover px-3 py-3 font-mono text-sm text-foreground"
            placeholder={t('importMaterialPlaceholder')}
            value={material}
            onChange={event => {
              setMaterial(event.target.value)
              setErrorKey(null)
            }}
          />
          {errorKey ? <InlineError message={t(errorKey)} /> : null}
          <Button
            type="button"
            className="h-[45px] w-full"
            disabled={material.trim().length === 0}
            isLoading={busy}
            onClick={() => void submitMaterial()}
          >
            {t('confirm')}
          </Button>
        </>
      )}
    </div>
  )
}

function MethodChoices<T extends string>({
  label,
  method,
  choices,
  onChange
}: {
  readonly label: string
  readonly method: T
  readonly choices: readonly { readonly id: T; readonly title: string; readonly body: string }[]
  readonly onChange: (method: T) => void
}) {
  return (
    <div role="radiogroup" aria-label={label} className="grid gap-3">
      {choices.map(choice => {
        const selected = method === choice.id
        return (
          <button
            key={choice.id}
            type="button"
            role="radio"
            aria-checked={selected}
            onClick={() => onChange(choice.id)}
            className={`flex min-h-12 items-center gap-3 rounded-lg border px-4 py-3 text-left ${
              selected
                ? 'border-primary bg-primary/10 text-foreground'
                : 'border-white/10 bg-card text-muted'
            }`}
          >
            <span className="min-w-0">
              <span className="block text-sm">{choice.title}</span>
              <span className="mt-0.5 block text-xs text-muted">{choice.body}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}

function WordButton({
  word,
  position,
  onClick
}: {
  readonly word: string
  readonly position: string | null
  readonly onClick: () => void
}) {
  const selected = position !== null
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-label={selected ? `${position} ${word}` : word}
      className={`inline-flex items-center rounded-lg border px-3 py-2 text-sm ${
        selected ? 'border-primary bg-primary/10' : 'border-white/10 bg-card'
      }`}
      onClick={onClick}
    >
      {selected ? <span className="mr-1.5 font-mono text-xs text-primary">{position}</span> : null}
      {word}
    </button>
  )
}

function toggleWord(
  selected: readonly VerificationWordOption[],
  option: VerificationWordOption
): readonly VerificationWordOption[] {
  const exists = selected.some(item => item.optionId === option.optionId)
  if (exists) return selected.filter(item => item.optionId !== option.optionId)
  return [...selected, option].slice(0, 2)
}

function confirmationAnswers(
  selected: readonly VerificationWordOption[]
): readonly [string, string] {
  return [selected[0]?.word ?? '', selected[1]?.word ?? '']
}

function isEd25519PublicKey(value: string): boolean {
  try {
    return readNearChainPublicKey(value).form === 'ed25519'
  } catch {
    return false
  }
}

function useNearLedgerKeyTab(onDone: () => void, alive: RefObject<boolean>) {
  const [tab, setTab] = useState<NearLedgerKeyTab | null>(null)
  const [busy, setBusy] = useState(false)
  const [deviceError, setDeviceError] = useState<string | null>(null)
  const tabRef = useRef<NearLedgerKeyTab | null>(null)
  const opening = useRef(false)
  const onDoneRef = useRef(onDone)
  onDoneRef.current = onDone

  const forgetTab = () => {
    tabRef.current = null
    setTab(null)
  }

  useEffect(() => {
    if (!tab) return
    return subscribeNearLedgerKeyTab(tab, {
      onDone: () => {
        if (alive.current) onDoneRef.current()
      },
      onError: message => {
        if (!alive.current) return
        setBusy(false)
        setDeviceError(message)
        forgetTab()
      },
      onClosed: () => {
        if (!alive.current) return
        setBusy(false)
        forgetTab()
      }
    })
  }, [alive, tab])

  const openLedgerTab = useCallback(
    async (input: NearLedgerKeyRequestInput) => {
      if (tabRef.current || opening.current) return
      opening.current = true
      setBusy(true)
      setDeviceError(null)
      try {
        const opened = await openNearLedgerKeyTab(input)
        if (!alive.current) {
          await clearNearLedgerKeySession(opened.sessionId).catch(() => {})
          return
        }
        tabRef.current = opened
        setTab(opened)
      } catch (error) {
        if (!alive.current) return
        setBusy(false)
        setDeviceError(formatHardwareSigningError(error))
      } finally {
        opening.current = false
      }
    },
    [alive]
  )

  return {
    busy,
    setBusy,
    deviceError,
    setDeviceError,
    waiting: tab !== null,
    openLedgerTab
  }
}

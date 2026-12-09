import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { CopyToast, useCopyToClipboard } from '@/popup/components/common/CopyToast'
import { InlineError } from '@/popup/components/common/InlineError'
import { LabeledCheckbox } from '@/popup/components/common/LabeledCheckbox'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { WalletPasswordField } from '@/popup/components/auth/WalletPasswordField'
import { BackupWarningBox } from '@/popup/components/seed-phrase/BackupWarningBox'
import { BackupWordInputs } from '@/popup/components/seed-phrase/BackupWordInputs'
import { SeedPhraseDisplay } from '@/popup/components/seed-phrase/SeedPhraseDisplay'
import { Button } from '@/popup/components/ui/button'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { NearKeyOpProgress } from '@/popup/components/near/access-keys/NearKeyOpProgress'
import { NearKeyTypeSelector } from '@/popup/components/near/access-keys/NearKeyTypeSelector'
import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import { useNavigate } from '@/popup/provider/Router'
import { toast } from '@/store/toast-store'
import type { useWalletBackupVerification } from '@/popup/hooks/useWalletBackupVerification'
import {
  pollNearAccessKeyOperation,
  requestNearAccessKeyAdd,
  requestNearAccessKeyDraft,
  requestNearAccessKeyDraftDiscard,
  requestNearAccessKeyList,
  submitNearAccessKeySetPrimary,
  type NearAccessKeyCopyKey,
  type NearAccessKeyOpPhaseName,
  type NearAccessKeySchemeName,
  type ParsedAddOption
} from './access-key-client'
import {
  addedNearAccessKey,
  blockReasonKey,
  NEAR_ACCESS_KEY_SECRET_CLEAR_MS,
  nearAccessKeysPath,
  nearAccessKeysScreen,
  nearAccessKeySnapshots,
  watchNearAccessKeySecrets,
  type NearAccessKeyCardModel,
  type NearAccessKeySnapshot
} from './access-key-screen'
import { NearSetPrimaryDialog } from './NearAccessKeyDialogs'
import { useNearAccessKeyRoute } from './use-near-access-key-route'

const ANSWER_LIMIT = 64

type Phrase = {
  readonly draftId: string
  readonly words: readonly string[]
  readonly indexes: readonly [number, number]
}

type AddStep =
  | { readonly kind: 'loading' }
  | { readonly kind: 'error'; readonly messageKey: NearAccessKeyCopyKey }
  | { readonly kind: 'expired' }
  | { readonly kind: 'blocked'; readonly messageKey: NearAccessKeyCopyKey }
  | {
      readonly kind: 'choose'
      readonly options: readonly ParsedAddOption[]
      readonly scheme: NearAccessKeySchemeName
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
      readonly answers: readonly [string, string]
      readonly errorKey: NearAccessKeyCopyKey | null
    }
  | {
      readonly kind: 'password'
      readonly option: ParsedAddOption
      readonly phrase: Phrase | null
      readonly answers: readonly [string, string] | null
      readonly errorKey: NearAccessKeyCopyKey | null
    }
  | { readonly kind: 'progress'; readonly phase: NearAccessKeyOpPhaseName }
  | { readonly kind: 'done'; readonly card: NearAccessKeyCardModel | null }

export function NearAccessKeyAddPage() {
  const route = useNearAccessKeyRoute()
  const { t } = useTranslation(nearAccessKeyMessages)
  if (!route.scope) {
    return (
      <div className="page-container">
        <PageHeader title={t('addKey')} showBack />
        <div className="page-content">
          <InlineError message={t('reopenToContinue')} />
        </div>
      </div>
    )
  }
  return (
    <NearAccessKeyAddFlow
      walletId={route.scope.walletId}
      accountId={route.scope.accountId}
      displayName={route.displayName}
      keySource={route.keySource}
      network={route.network}
    />
  )
}

function NearAccessKeyAddFlow({
  walletId,
  accountId,
  displayName,
  keySource,
  network
}: {
  readonly walletId: string
  readonly accountId: string
  readonly displayName: string
  readonly keySource: ReturnType<typeof useNearAccessKeyRoute>['keySource']
  readonly network: ReturnType<typeof useNearAccessKeyRoute>['network']
}) {
  const scope = { walletId, accountId }
  const { t } = useTranslation(nearAccessKeyMessages)
  const { navigate, goBack } = useNavigate()
  const { copyToClipboard, showToast, copyFailed } = useCopyToClipboard()
  const [step, setStep] = useState<AddStep>({ kind: 'loading' })
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [loadId, setLoadId] = useState(0)
  const [primaryOpen, setPrimaryOpen] = useState(false)
  const [primaryPassword, setPrimaryPassword] = useState('')
  const [primaryError, setPrimaryError] = useState<NearAccessKeyCopyKey | null>(null)
  const [primaryPhase, setPrimaryPhase] = useState<'form' | NearAccessKeyOpPhaseName>('form')
  const draftIdRef = useRef<string | null>(null)
  const optionsRef = useRef<readonly ParsedAddOption[]>([])
  const beforeRef = useRef<readonly NearAccessKeySnapshot[] | null>(null)
  const alive = useRef(true)
  const generation = useRef(0)
  const networkRef = useRef(network)
  const scopeKey = `${walletId}\n${accountId}`
  const pendingDiscard = useRef<{
    timer: ReturnType<typeof setTimeout>
    scopeKey: string
    draftId: string
  } | null>(null)

  const stillCurrent = (ticket: number) => alive.current && ticket === generation.current

  const discardDraft = (draftId: string | null) => {
    const pending = pendingDiscard.current
    if (pending && pending.draftId === draftId) {
      clearTimeout(pending.timer)
      pendingDiscard.current = null
    }
    if (!draftId) return
    void requestNearAccessKeyDraftDiscard({ scope, draftId })
  }

  const dropDraft = () => {
    const draftId = draftIdRef.current
    draftIdRef.current = null
    generation.current += 1
    discardDraft(draftId)
    setPassword('')
  }

  useEffect(() => {
    alive.current = true
    const pending = pendingDiscard.current
    if (pending?.scopeKey === scopeKey) {
      clearTimeout(pending.timer)
      pendingDiscard.current = null
    }
    return () => {
      alive.current = false
      const draftId = draftIdRef.current
      if (!draftId) return
      const timer = setTimeout(() => {
        if (pendingDiscard.current?.timer !== timer) return
        pendingDiscard.current = null
        draftIdRef.current = null
        void requestNearAccessKeyDraftDiscard({ scope, draftId })
      }, 0)
      pendingDiscard.current = { timer, scopeKey, draftId }
    }
  }, [scope.walletId, scope.accountId])

  useLayoutEffect(() => {
    if (networkRef.current !== network) {
      networkRef.current = network
      const draftId = draftIdRef.current
      draftIdRef.current = null
      generation.current += 1
      discardDraft(draftId)
      setPassword('')
      setStep({ kind: 'expired' })
    }
    return watchNearAccessKeySecrets({
      network,
      onClear: () => {
        const draftId = draftIdRef.current
        draftIdRef.current = null
        generation.current += 1
        discardDraft(draftId)
        setPassword('')
        setStep({ kind: 'expired' })
      }
    })
  }, [network, scope.walletId, scope.accountId])

  useEffect(() => {
    let alive = true
    const ticket = generation.current
    void requestNearAccessKeyList(scope).then(result => {
      if (!alive || !stillCurrent(ticket)) return
      if (!result.ok) {
        setStep({ kind: 'error', messageKey: result.messageKey })
        return
      }
      beforeRef.current = nearAccessKeySnapshots(result.value.views)
      if (!result.value.addOptions.available) {
        setStep({ kind: 'blocked', messageKey: blockReasonKey(result.value.addOptions.reason) })
        return
      }
      const options = result.value.addOptions.options
      optionsRef.current = options
      const scheme = options.some(option => option.scheme === 'ml-dsa-65')
        ? 'ml-dsa-65'
        : options[0]?.scheme
      if (!scheme) {
        setStep({ kind: 'error', messageKey: 'requestFailed' })
        return
      }
      setStep({ kind: 'choose', options, scheme })
    })
    return () => {
      alive = false
    }
  }, [scope.walletId, scope.accountId, loadId])

  const chooseBack = (scheme: NearAccessKeySchemeName) => {
    const options = optionsRef.current
    const fallback = options[0]?.scheme
    if (!fallback) {
      goBack()
      return
    }
    setStep({
      kind: 'choose',
      options,
      scheme: options.some(option => option.scheme === scheme) ? scheme : fallback
    })
  }

  const continueFromChoice = async () => {
    if (step.kind !== 'choose' || busy) return
    const option = step.options.find(item => item.scheme === step.scheme)
    if (!option) return
    if (option.source === 'wallet-seed') {
      setPassword('')
      setStep({ kind: 'password', option, phrase: null, answers: null, errorKey: null })
      return
    }
    setBusy(true)
    const ticket = generation.current
    const created = await requestNearAccessKeyDraft({ scope, scheme: option.scheme })
    if (!stillCurrent(ticket)) {
      if (created.ok) discardDraft(created.value.draftId)
      return
    }
    setBusy(false)
    if (!created.ok) {
      setStep({ kind: 'error', messageKey: created.messageKey })
      return
    }
    const phrase = {
      draftId: created.value.draftId,
      words: created.value.words,
      indexes: created.value.confirmIndexes
    }
    draftIdRef.current = phrase.draftId
    setStep({ kind: 'backup', option, phrase, revealed: false, saved: false })
  }

  const submitAdd = async () => {
    if (step.kind !== 'password' || password.length === 0 || busy) return
    const submitted = password
    const { option, phrase, answers } = step
    setPassword('')
    setBusy(true)
    const ticket = generation.current
    const prior = await requestNearAccessKeyList(scope)
    if (!stillCurrent(ticket)) return
    beforeRef.current = prior.ok ? nearAccessKeySnapshots(prior.value.views) : null
    if (phrase && !answers) {
      setBusy(false)
      setStep({ kind: 'password', option, phrase, answers, errorKey: 'requestFailed' })
      return
    }
    if (phrase) draftIdRef.current = null
    const started =
      phrase && answers
        ? await requestNearAccessKeyAdd({
            scope,
            password: submitted,
            source: 'draft',
            draftId: phrase.draftId,
            answers: [answers[0].trim(), answers[1].trim()]
          })
        : await requestNearAccessKeyAdd({ scope, password: submitted, source: 'wallet-seed' })
    if (!stillCurrent(ticket)) return
    if (!started.ok) {
      if (phrase) draftIdRef.current = phrase.draftId
      setBusy(false)
      if (started.messageKey === 'confirmationMismatch' && phrase && answers) {
        setStep({ kind: 'words', option, phrase, answers, errorKey: started.messageKey })
        return
      }
      setStep({ kind: 'password', option, phrase, answers, errorKey: started.messageKey })
      return
    }
    setStep({ kind: 'progress', phase: 'adding' })
    const polled = await pollNearAccessKeyOperation({
      scope,
      opId: started.value.opId,
      onPhase: phase => {
        if (stillCurrent(ticket)) setStep({ kind: 'progress', phase })
      },
      shouldContinue: () => stillCurrent(ticket)
    })
    if (!stillCurrent(ticket)) return
    setBusy(false)
    if (!polled.ok) {
      if (phrase) draftIdRef.current = phrase.draftId
      setStep({
        kind: 'password',
        option,
        phrase,
        answers,
        errorKey: polled.status === 'stopped' ? null : polled.messageKey
      })
      return
    }
    const listed = await requestNearAccessKeyList(scope)
    if (!stillCurrent(ticket)) return
    const publicKey = listed.ok
      ? addedNearAccessKey(beforeRef.current, nearAccessKeySnapshots(listed.value.views))
      : null
    const screen = listed.ok
      ? nearAccessKeysScreen({ list: listed.value, displayName, keySource })
      : null
    const card = publicKey
      ? (screen?.fullAccess.find(item => item.publicKey === publicKey) ?? null)
      : null
    setStep({ kind: 'done', card })
  }

  const confirmPrimary = async () => {
    if (step.kind !== 'done' || !step.card || primaryPassword.length === 0) return
    const card = step.card
    const submitted = primaryPassword
    setPrimaryPassword('')
    setPrimaryError(null)
    if (card.presence === 'not-added') setPrimaryPhase('adding')
    const result = await submitNearAccessKeySetPrimary({
      scope,
      publicKey: card.publicKey,
      password: submitted,
      onPhase: phase => {
        if (alive.current) setPrimaryPhase(phase)
      },
      shouldContinue: () => alive.current
    })
    if (!alive.current) return
    if (result.ok) {
      toast.success(t('primaryKeyUpdated'))
      navigate(nearAccessKeysPath(scope))
      return
    }
    if (result.status !== 'stopped') {
      setPrimaryPhase('form')
      setPrimaryError(result.messageKey)
    }
  }

  const onBack = () => {
    if (step.kind === 'backup') {
      dropDraft()
      chooseBack(step.option.scheme)
      return
    }
    if (step.kind === 'words') {
      setStep({
        kind: 'backup',
        option: step.option,
        phrase: step.phrase,
        revealed: false,
        saved: true
      })
      return
    }
    if (step.kind === 'password') {
      setPassword('')
      if (step.phrase && step.answers) {
        setStep({
          kind: 'words',
          option: step.option,
          phrase: step.phrase,
          answers: step.answers,
          errorKey: null
        })
        return
      }
      chooseBack(step.option.scheme)
      return
    }
    dropDraft()
    goBack()
  }

  const selected =
    step.kind === 'choose' ? step.options.find(item => item.scheme === step.scheme) : null
  const wordsReady =
    step.kind === 'words' &&
    step.answers.every(answer => answer.trim().length > 0 && answer.length <= ANSWER_LIMIT)

  return (
    <div className="page-container">
      <CopyToast show={showToast} error={copyFailed} />
      <PageHeader title={t('addKey')} showBack onBack={onBack} />
      {step.kind === 'loading' ? (
        <div className="page-content">
          <ListSkeleton rows={3} label={t('addKey')} />
        </div>
      ) : null}
      {step.kind === 'expired' || step.kind === 'error' ? (
        <div className="page-content">
          <InlineError
            message={t(step.kind === 'expired' ? 'reopenToContinue' : step.messageKey)}
            onRetry={
              step.kind === 'error'
                ? () => {
                    generation.current += 1
                    setStep({ kind: 'loading' })
                    setLoadId(value => value + 1)
                  }
                : undefined
            }
            retryLabel={t('retry')}
          />
        </div>
      ) : null}
      {step.kind === 'blocked' ? (
        <>
          <div className="page-content">
            <p className="text-xs text-muted">{t(step.messageKey)}</p>
          </div>
          <div className="page-footer">
            <Button type="button" className="h-[45px] w-full" disabled>
              {t('addKey')}
            </Button>
          </div>
        </>
      ) : null}
      {step.kind === 'choose' && selected ? (
        <>
          <div className="page-content space-y-4">
            <NearKeyTypeSelector
              value={step.scheme}
              options={step.options}
              onChange={scheme => setStep({ kind: 'choose', options: step.options, scheme })}
            />
            <p className="text-xs text-muted">{t('networkFee')}</p>
            <p className="text-xs text-muted">{t('storageDeposit')}</p>
          </div>
          <div className="page-footer">
            <Button
              type="button"
              className="h-[45px] w-full"
              isLoading={busy}
              onClick={() => void continueFromChoice()}
            >
              {t('continue')}
            </Button>
          </div>
        </>
      ) : null}
      {step.kind === 'backup' ? (
        <>
          <div className="page-content space-y-4">
            <BackupWarningBox title={t('backupWarningTitle')}>
              <p className="text-sm text-foreground/80">{t('backupWarningBody')}</p>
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
          </div>
          <div className="page-footer">
            <Button
              type="button"
              className="h-[45px] w-full"
              disabled={!step.saved}
              onClick={() =>
                setStep({
                  kind: 'words',
                  option: step.option,
                  phrase: step.phrase,
                  answers: ['', ''],
                  errorKey: null
                })
              }
            >
              {t('next')}
            </Button>
          </div>
        </>
      ) : null}
      {step.kind === 'words' ? (
        <>
          <div className="page-content space-y-4">
            <BackupWordInputs verification={wordVerification(step, setStep)} />
            {step.errorKey ? <InlineError message={t(step.errorKey)} /> : null}
          </div>
          <div className="page-footer">
            <Button
              type="button"
              className="h-[45px] w-full"
              disabled={!wordsReady}
              onClick={() => {
                setPassword('')
                setStep({
                  kind: 'password',
                  option: step.option,
                  phrase: step.phrase,
                  answers: step.answers,
                  errorKey: null
                })
              }}
            >
              {t('next')}
            </Button>
          </div>
        </>
      ) : null}
      {step.kind === 'password' ? (
        <>
          <form
            className="flex min-h-0 flex-1 flex-col"
            onSubmit={event => {
              event.preventDefault()
              void submitAdd()
            }}
          >
            <div className="page-content space-y-4">
              <p className="truncate text-sm">{displayName}</p>
              <p className="text-sm">
                {t(step.option.scheme === 'ed25519' ? 'schemeEd25519' : 'schemeMlDsa65')}
              </p>
              <p className="text-xs text-muted">
                {t(step.option.source === 'wallet-seed' ? 'sourceWalletPhrase' : 'sourceNewPhrase')}
              </p>
              {step.option.seedUsedElsewhere ? (
                <p className="text-xs text-muted">{t('seedUsedByAnotherAccount')}</p>
              ) : null}
              <p className="text-xs text-muted">{t('networkFee')}</p>
              <p className="text-xs text-muted">{t('storageDeposit')}</p>
              <WalletPasswordField
                id="near-add-key-password"
                label={t('walletPassword')}
                value={password}
                invalid={step.errorKey === 'incorrectPassword'}
                onChange={setPassword}
                onEnter={() => undefined}
              />
              {step.errorKey ? <InlineError message={t(step.errorKey)} /> : null}
            </div>
            <div className="page-footer">
              <Button
                type="submit"
                className="h-[45px] w-full"
                disabled={password.length === 0}
                isLoading={busy}
              >
                {t('addKey')}
              </Button>
            </div>
          </form>
        </>
      ) : null}
      {step.kind === 'progress' ? (
        <div className="page-footer mt-auto">
          <NearKeyOpProgress phase={step.phase} />
        </div>
      ) : null}
      {step.kind === 'done' ? (
        <>
          <div className="page-content">
            <p className="text-sm">{t('keyAdded')}</p>
          </div>
          <div className="page-footer space-y-2">
            <Button
              type="button"
              className="h-[45px] w-full"
              disabled={!step.card}
              onClick={() => {
                setPrimaryPassword('')
                setPrimaryError(null)
                setPrimaryPhase('form')
                setPrimaryOpen(true)
              }}
            >
              {t('setAsPrimary')}
            </Button>
            <Button
              type="button"
              variant="link"
              className="w-full"
              onClick={() => navigate(nearAccessKeysPath(scope))}
            >
              {t('done')}
            </Button>
          </div>
          <NearSetPrimaryDialog
            card={step.card}
            open={primaryOpen}
            onOpenChange={open => {
              if (!open && primaryPhase !== 'form') return
              setPrimaryOpen(open)
              if (!open) {
                setPrimaryPassword('')
                setPrimaryError(null)
                setPrimaryPhase('form')
              }
            }}
            phase={primaryPhase}
            password={primaryPassword}
            errorKey={primaryError}
            busy={primaryPhase !== 'form'}
            onPassword={setPrimaryPassword}
            onConfirm={() => void confirmPrimary()}
          />
        </>
      ) : null}
    </div>
  )
}

function wordVerification(
  step: Extract<AddStep, { readonly kind: 'words' }>,
  setStep: (step: AddStep) => void
): ReturnType<typeof useWalletBackupVerification> {
  return {
    wordIndices: [step.phrase.indexes[0], step.phrase.indexes[1]],
    words: [step.answers[0], step.answers[1]],
    error: '',
    isPreparing: false,
    isSubmitting: false,
    canSubmit: false,
    prepare: async () => false,
    reset: () => undefined,
    setWord: (position, value) => {
      if (position !== 0 && position !== 1) return
      const answers: [string, string] = [step.answers[0], step.answers[1]]
      answers[position] = value.slice(0, ANSWER_LIMIT)
      setStep({ ...step, answers, errorKey: null })
    },
    submit: async () => {
      await Promise.resolve()
    }
  }
}

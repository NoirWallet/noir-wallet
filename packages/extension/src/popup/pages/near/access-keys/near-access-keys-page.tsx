import {
  pruneStoredNearAccessKeyLabels,
  readNearAccessKeyLabels,
  saveNearAccessKeyLabel
} from '@/infrastructure/chains/near/access-keys/label-storage'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { NEAR_FULL_ACCESS_KEYS_STORAGE_KEY } from '@/core/chains/near/access-keys'
import { CopyToast, useCopyToClipboard } from '@/popup/components/common/CopyToast'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { SensitivePasswordSheet } from '@/popup/components/auth/SensitivePasswordSheet'
import { NearAccessKeyListSkeleton } from '@/popup/components/near/access-keys/NearAccessKeyCard'
import { NearKeyOpProgress } from '@/popup/components/near/access-keys/NearKeyOpProgress'
import { Button } from '@/popup/components/ui/button'
import { Input } from '@/popup/components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '@/popup/components/ui/dialog'
import { useNavigate } from '@/popup/provider/Router'
import { useTranslation, type Translator } from '@/i18n'
import { toast } from '@/store/toast-store'
import {
  pollNearAccessKeyOperation,
  requestNearAccessKeyExport,
  requestNearAccessKeyExportPhrase,
  requestNearAccessKeyList,
  requestNearAccessKeyRevoke,
  requestNearAccessKeyVerifyPassword,
  submitNearAccessKeySetPrimary,
  type NearAccessKeyCopyKey,
  type NearAccessKeyOpPhaseName,
  type ParsedAddOption,
  type ParsedNearAccessKeyList
} from '@/services/chains/near/near-access-key-client'
import {
  NEAR_ACCESS_KEY_SECRET_CLEAR_MS,
  nearAccessKeyAddAllowed,
  nearAccessKeyNeedsFunding,
  nearAccessKeysPath,
  nearAccessKeysScreen,
  revokeNoticeKeys,
  setPrimaryNoticeKeys,
  watchNearAccessKeySecrets,
  type NearAccessKeyCardModel
} from './access-key-screen'
import { NearAccessKeyAddBody, NearAccessKeyImportBody } from './near-access-key-flows'
import {
  NEAR_ACCESS_KEY_LABEL_MAX_LENGTH,
  NEAR_ACCESS_KEY_LABELS_STORAGE_KEY,
  rememberCreatedAccessKeyLabel,
  visibleNearAccessKeyLabel,
  type NearAccessKeyLabelEntry,
  type NearAccessKeyLabelScope
} from '@/core/chains/near/access-keys/labels'
import { RevokeConfirmBody } from './near-access-key-dialogs'
import { NearAccessKeysScreen } from './near-access-keys-screen'
import { SecretReveal } from './secret-reveal'
import { useNearAccessKeyRoute } from './use-near-access-key-route'

type LabelEdit = {
  readonly publicKey: string
  readonly draft: string
  readonly busy: boolean
  readonly error: boolean
}

type ListLoad =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly messageKey: NearAccessKeyCopyKey }
  | { readonly status: 'ready'; readonly list: ParsedNearAccessKeyList }

type Intent =
  | { readonly kind: 'private-key' | 'phrase'; readonly publicKey: string }
  | { readonly kind: 'primary' | 'revoke'; readonly card: NearAccessKeyCardModel }
  | { readonly kind: 'import' | 'add' }

type SheetState =
  | { readonly status: 'closed' }
  | {
      readonly status: 'password'
      readonly intent: Intent
      readonly password: string
      readonly errorKey: NearAccessKeyCopyKey | null
      readonly busy: boolean
      readonly phase: 'form' | NearAccessKeyOpPhaseName
    }
  | {
      readonly status: 'secret'
      readonly kind: 'private-key' | 'phrase'
      readonly privateKey: string | null
      readonly words: readonly string[] | null
      readonly visible: boolean
    }
  | { readonly status: 'import' | 'add'; readonly password: string }
  | { readonly status: 'revoke-confirm'; readonly card: NearAccessKeyCardModel }

export function NearAccessKeysPage() {
  const route = useNearAccessKeyRoute()
  const { t } = useTranslation()
  if (!route.scope) {
    return (
      <div className="page-container">
        <PageHeader title={t('nearAccessKey.privateKeyManagement')} showBack />
        <div className="page-content">
          <InlineError message={t('nearAccessKey.reopenToContinue')} />
        </div>
      </div>
    )
  }
  return (
    <NearAccessKeysLoaded
      walletId={route.scope.walletId}
      accountId={route.scope.accountId}
      displayName={route.displayName}
      keySource={route.keySource}
      network={route.network}
      accountIndex={route.accountIndex}
      requestedSheet={route.sheet}
    />
  )
}

function NearAccessKeysLoaded({
  walletId,
  accountId,
  displayName,
  keySource,
  network,
  accountIndex,
  requestedSheet
}: {
  readonly walletId: string
  readonly accountId: string
  readonly displayName: string
  readonly keySource: ReturnType<typeof useNearAccessKeyRoute>['keySource']
  readonly network: ReturnType<typeof useNearAccessKeyRoute>['network']
  readonly accountIndex: number
  readonly requestedSheet: 'add' | 'import' | null
}) {
  const scope = { walletId, accountId }
  const { t } = useTranslation()
  const { replace } = useNavigate()
  const { copyToClipboard, showToast, copyFailed } = useCopyToClipboard()
  const [load, setLoad] = useState<ListLoad>({ status: 'loading' })
  const [sheet, setSheet] = useState<SheetState>({ status: 'closed' })
  const [revokeAcknowledged, setRevokeAcknowledged] = useState(false)
  const labelScope = useMemo<NearAccessKeyLabelScope>(
    () => ({ network, walletId, accountId }),
    [network, walletId, accountId]
  )
  const [labelEntries, setLabelEntries] = useState<
    Readonly<Record<string, NearAccessKeyLabelEntry>>
  >({})
  const [labelEdit, setLabelEdit] = useState<LabelEdit | null>(null)
  const [flowBack, setFlowBack] = useState<(() => void) | null>(null)
  const [addFrame, setAddFrame] = useState<'compact' | 'mnemonic'>('compact')
  const [addTitleKey, setAddTitleKey] = useState<NearAccessKeyCopyKey | null>(null)
  const mounted = useRef(true)
  const busy = useRef(false)
  const refreshQueued = useRef(false)
  const pollAlive = useRef(true)
  const refreshId = useRef(0)
  const openedSheet = useRef(false)
  const sheetEpoch = useRef(0)
  const passwordLock = useRef(false)

  const refresh = useCallback(async () => {
    const id = ++refreshId.current
    const result = await requestNearAccessKeyList(scope)
    if (!mounted.current || id !== refreshId.current) return
    if (!result.ok) {
      setLoad(current =>
        current.status === 'ready' ? current : { status: 'error', messageKey: result.messageKey }
      )
      return
    }
    const labels = await readNearAccessKeyLabels(labelScope)
    if (!mounted.current || id !== refreshId.current) return
    setLabelEntries(labels)
    setLoad({ status: 'ready', list: result.value })
  }, [labelScope, scope.walletId, scope.accountId])

  const refreshAfterBusy = useCallback(async () => {
    busy.current = false
    refreshQueued.current = false
    await refresh()
  }, [refresh])

  const closeSheet = useCallback(() => {
    passwordLock.current = false
    sheetEpoch.current += 1
    pollAlive.current = false
    setFlowBack(null)
    setAddFrame('compact')
    setAddTitleKey(null)
    setSheet({ status: 'closed' })
  }, [])

  const rememberBack = useCallback((action: (() => void) | null) => {
    setFlowBack(() => action)
  }, [])

  useEffect(() => {
    mounted.current = true
    void refresh()
    const onChanged = (changes: Readonly<Record<string, unknown>>, areaName: string) => {
      if (areaName !== 'local' || !(NEAR_FULL_ACCESS_KEYS_STORAGE_KEY in changes)) return
      if (busy.current) {
        refreshQueued.current = true
        return
      }
      void refresh()
    }
    chrome.storage.onChanged.addListener(onChanged)
    const stopSecrets = watchNearAccessKeySecrets({ network, onClear: closeSheet })
    return () => {
      mounted.current = false
      chrome.storage.onChanged.removeListener(onChanged)
      stopSecrets()
      closeSheet()
    }
  }, [refresh, network, closeSheet])

  useEffect(() => {
    let alive = true
    const refreshLabels = () => {
      void readNearAccessKeyLabels(labelScope).then(
        next => {
          if (alive) setLabelEntries(next)
        },
        () => undefined
      )
    }
    refreshLabels()
    const onChanged = (changes: Readonly<Record<string, unknown>>, areaName: string) => {
      if (areaName !== 'local' || !(NEAR_ACCESS_KEY_LABELS_STORAGE_KEY in changes)) return
      refreshLabels()
    }
    chrome.storage.onChanged.addListener(onChanged)
    return () => {
      alive = false
      chrome.storage.onChanged.removeListener(onChanged)
    }
  }, [labelScope])

  const livePublicKeys = useMemo(() => {
    if (load.status !== 'ready') return null
    return load.list.views
      .filter(view => view.permission === 'full-access')
      .map(view => view.publicKey)
  }, [load])

  useEffect(() => {
    // A failed list must not drop labels for keys the request never returned.
    if (!livePublicKeys) return
    void pruneStoredNearAccessKeyLabels(labelScope, livePublicKeys).catch(() => undefined)
  }, [labelScope, livePublicKeys])

  const screen =
    load.status === 'ready'
      ? nearAccessKeysScreen({
          list: load.list,
          displayName,
          keySource,
          ordinals: storedAccessKeyOrdinals(labelEntries)
        })
      : null

  const needsFunding =
    load.status === 'ready' &&
    nearAccessKeyNeedsFunding({
      accountOnChain: load.list.accountOnChain,
      balanceCoversAdd: load.list.balanceCoversAdd
    })

  const openPassword = (intent: Intent) => {
    setSheet({
      status: 'password',
      intent,
      password: '',
      errorKey: null,
      busy: false,
      phase: 'form'
    })
  }

  const startAdd = () => {
    if (load.status !== 'ready') return
    if (!nearAccessKeyAddAllowed(load.list.views)) {
      toast.error(t('nearAccessKey.primaryUnavailable'))
      return
    }
    if (needsFunding) {
      toast.error(t('nearAccessKey.insufficientNearAdd'))
      return
    }
    openPassword({ kind: 'add' })
  }

  useEffect(() => {
    if (!screen || openedSheet.current || !requestedSheet) return
    openedSheet.current = true
    replace(nearAccessKeysPath(scope))
    if (requestedSheet === 'import') {
      if (screen.importVisible) openPassword({ kind: 'import' })
      return
    }
    startAdd()
  }, [screen, requestedSheet, needsFunding, replace, scope.walletId, scope.accountId, t])

  const confirmPassword = async () => {
    if (
      sheet.status !== 'password' ||
      sheet.busy ||
      passwordLock.current ||
      sheet.password.length === 0
    )
      return
    passwordLock.current = true
    const epoch = sheetEpoch.current
    const password = sheet.password
    const intent = sheet.intent
    try {
      if (intent.kind === 'private-key' || intent.kind === 'phrase') {
        setSheet({ ...sheet, busy: true, errorKey: null })
        const result =
          intent.kind === 'private-key'
            ? await requestNearAccessKeyExport({ scope, publicKey: intent.publicKey, password })
            : await requestNearAccessKeyExportPhrase({
                scope,
                publicKey: intent.publicKey,
                password
              })
        if (!mounted.current || sheetEpoch.current !== epoch) return
        if (!result.ok) {
          setSheet({ ...sheet, busy: false, errorKey: result.messageKey })
          return
        }
        setSheet({
          status: 'secret',
          kind: intent.kind,
          privateKey: 'privateKey' in result.value ? result.value.privateKey : null,
          words: 'words' in result.value ? result.value.words : null,
          visible: false
        })
        return
      }
      if (intent.kind === 'import' || intent.kind === 'add') {
        setSheet({ ...sheet, busy: true, errorKey: null })
        const verified = await requestNearAccessKeyVerifyPassword({ scope, password })
        if (!mounted.current || sheetEpoch.current !== epoch) return
        if (!verified.ok) {
          setSheet({ ...sheet, busy: false, errorKey: verified.messageKey })
          return
        }
        setSheet({ status: intent.kind, password })
        return
      }
      if (intent.kind === 'primary') {
        setSheet({
          ...sheet,
          busy: true,
          errorKey: null,
          phase: intent.card.presence === 'not-added' ? 'adding' : 'form'
        })
        busy.current = true
        pollAlive.current = true
        const result = await submitNearAccessKeySetPrimary({
          scope,
          publicKey: intent.card.publicKey,
          password,
          onPhase: phase => {
            if (!pollAlive.current) return
            setSheet(current =>
              current.status === 'password' && current.intent.kind === 'primary'
                ? { ...current, phase }
                : current
            )
          },
          shouldContinue: () => pollAlive.current && mounted.current
        })
        if (!mounted.current || sheetEpoch.current !== epoch) return
        if (result.ok) {
          toast.success(t('nearAccessKey.primaryKeyUpdated'))
          closeSheet()
        } else if (result.status !== 'stopped' && pollAlive.current) {
          setSheet({
            status: 'password',
            intent,
            password,
            errorKey: result.messageKey,
            busy: false,
            phase: 'form'
          })
        }
        await refreshAfterBusy()
        return
      }
      if (intent.kind !== 'revoke') return
      setSheet({ ...sheet, busy: true, errorKey: null })
      busy.current = true
      pollAlive.current = true
      const started = await requestNearAccessKeyRevoke({
        scope,
        publicKey: intent.card.publicKey,
        password
      })
      if (!mounted.current || sheetEpoch.current !== epoch) return
      if (!started.ok) {
        setSheet({
          status: 'password',
          intent,
          password,
          errorKey: started.messageKey,
          busy: false,
          phase: 'form'
        })
        await refreshAfterBusy()
        return
      }
      const polled = await pollNearAccessKeyOperation({
        scope,
        opId: started.value.opId,
        operation: 'revoke',
        onPhase: () => undefined,
        shouldContinue: () => pollAlive.current && mounted.current
      })
      if (!mounted.current || sheetEpoch.current !== epoch) return
      if (polled.ok) closeSheet()
      else if (polled.status !== 'stopped' && pollAlive.current) {
        setSheet({
          status: 'password',
          intent,
          password,
          errorKey: polled.messageKey,
          busy: false,
          phase: 'form'
        })
      }
      await refreshAfterBusy()
    } finally {
      passwordLock.current = false
    }
  }

  const finishFlow = (created?: { readonly publicKey: string; readonly label: string }) => {
    closeSheet()
    const pending = created
    void (async () => {
      if (mounted.current) await refresh()
      if (!pending || !mounted.current) return
      try {
        await rememberCreatedAccessKeyLabel(pending.label, async label => {
          const next = await saveNearAccessKeyLabel(labelScope, pending.publicKey, label)
          if (mounted.current) setLabelEntries(next)
        })
      } catch {
        if (mounted.current) toast.error(t('nearAccessKey.addedWithoutName'))
      }
    })()
  }

  const openCard = (publicKey: string) =>
    screen?.fullAccess.find(card => card.publicKey === publicKey) ?? null

  const title =
    sheet.status === 'secret'
      ? t(
          sheet.kind === 'private-key'
            ? 'nearAccessKey.privateKeyDrawerTitle'
            : 'nearAccessKey.secretPhrase'
        )
      : sheet.status === 'revoke-confirm'
        ? t('nearAccessKey.revoke')
        : sheet.status === 'import'
          ? t('nearAccessKey.importKey')
          : sheet.status === 'add'
            ? t(`nearAccessKey.${addTitleKey ?? 'addNewAccessKey'}`)
            : sheet.status === 'password'
              ? t(`nearAccessKey.${titleKey(sheet.intent)}`)
              : ''

  const notices =
    sheet.status === 'password' && sheet.intent.kind === 'primary'
      ? setPrimaryNoticeKeys(sheet.intent.card).map(key => t(`nearAccessKey.${key}`))
      : sheet.status === 'password' && sheet.intent.kind === 'revoke'
        ? revokeNoticeKeys(sheet.intent.card).map(key => t(`nearAccessKey.${key}`))
        : []

  const body = sheetBody(sheet, {
    scope,
    accountIndex,
    options:
      load.status === 'ready' && load.list.addOptions.available ? load.list.addOptions.options : [],
    absentPublicKeys:
      screen?.fullAccess
        .filter(card => card.presence === 'not-on-device')
        .map(card => card.publicKey) ?? [],
    onDone: finishFlow,
    onFrameChange: setAddFrame,
    onTitleChange: setAddTitleKey,
    onBackChange: rememberBack,
    onClose: closeSheet,
    revokeAcknowledged,
    onRevokeAcknowledged: setRevokeAcknowledged,
    onRevokeConfirmed: () => {
      if (sheet.status !== 'revoke-confirm') return
      setSheet({
        status: 'password',
        intent: { kind: 'revoke', card: sheet.card },
        password: '',
        errorKey: null,
        busy: false,
        phase: 'form'
      })
    },
    onVisible: visible =>
      setSheet(current => (current.status === 'secret' ? { ...current, visible } : current)),
    onCopy: () => {
      if (sheet.status !== 'secret') return
      const value = sheet.privateKey ?? sheet.words?.join(' ')
      if (!value) return
      void copyToClipboard(value, 'near-access-key-secret', {
        toastOnSuccess: true,
        clearAfterMs: NEAR_ACCESS_KEY_SECRET_CLEAR_MS
      })
    }
  })

  return (
    <div className="page-container">
      <CopyToast show={showToast} error={copyFailed} />
      <PageHeader title={t('nearAccessKey.privateKeyManagement')} showBack />
      {load.status === 'loading' ? (
        <div className="page-content">
          <NearAccessKeyListSkeleton label={t('nearAccessKey.privateKeyManagement')} />
        </div>
      ) : null}
      {load.status === 'error' ? (
        <div className="page-content">
          <InlineError
            message={t(`nearAccessKey.${load.messageKey}`)}
            onRetry={() => {
              setLoad({ status: 'loading' })
              void refresh()
            }}
            retryLabel={t('nearAccessKey.retry')}
          />
        </div>
      ) : null}
      {screen ? (
        <NearAccessKeysScreen
          screen={screen}
          labels={resolvedAccessKeyLabels(screen, labelEntries, t)}
          onEditLabel={publicKey => {
            if (!screen.fullAccess.some(card => card.publicKey === publicKey)) return
            setLabelEdit({
              publicKey,
              draft: visibleNearAccessKeyLabel(labelEntries[publicKey], ordinal =>
                t('nearAccessKey.keyNumber', { n: ordinal })
              ),
              busy: false,
              error: false
            })
          }}
          onRevealPrivateKey={publicKey => {
            if (openCard(publicKey)?.revealPrivateKey) {
              openPassword({ kind: 'private-key', publicKey })
            }
          }}
          onRevealPhrase={publicKey => {
            if (openCard(publicKey)?.revealPhrase) openPassword({ kind: 'phrase', publicKey })
          }}
          onRevoke={publicKey => {
            const card = openCard(publicKey)
            if (!card || !card.showRevoke || card.revokeDisabled) return
            setRevokeAcknowledged(false)
            setSheet({ status: 'revoke-confirm', card })
          }}
          onSetPrimary={publicKey => {
            const card = openCard(publicKey)
            if (!card || !card.showSetPrimary || card.setPrimaryDisabled) return
            if (card.presence === 'not-added' && needsFunding) {
              toast.error(t('nearAccessKey.insufficientNearSetPrimary'))
              return
            }
            openPassword({ kind: 'primary', card })
          }}
          onImport={() => {
            if (screen.importVisible) openPassword({ kind: 'import' })
          }}
          onAdd={startAdd}
        />
      ) : null}
      <SensitivePasswordSheet
        open={sheet.status !== 'closed'}
        appearance={sheet.status === 'secret' ? 'secret' : 'default'}
        layout={sheet.status === 'add' || sheet.status === 'import' ? 'choices' : 'default'}
        frame={sheet.status === 'add' && addFrame === 'mnemonic' ? 'mnemonic' : 'default'}
        title={title}
        notices={notices}
        password={sheet.status === 'password' ? sheet.password : ''}
        passwordInvalid={sheet.status === 'password' && sheet.errorKey === 'incorrectPassword'}
        errorMessage={
          sheet.status === 'password' && sheet.errorKey
            ? t(`nearAccessKey.${sheet.errorKey}`)
            : null
        }
        busy={sheet.status === 'password' && sheet.busy}
        confirmVariant={
          sheet.status === 'password' && sheet.intent.kind === 'revoke' ? 'destructive' : 'default'
        }
        onPassword={password => {
          if (passwordLock.current) return
          setSheet(current =>
            current.status === 'password' && !current.busy
              ? { ...current, password, errorKey: null }
              : current
          )
        }}
        onConfirm={() => void confirmPassword()}
        onClose={() => {
          if (passwordLock.current) return
          if (sheet.status === 'password' && sheet.busy) return
          closeSheet()
        }}
        onBack={
          (sheet.status === 'add' || sheet.status === 'import') && flowBack ? flowBack : undefined
        }
        body={body}
      />
      <KeyLabelSheet
        edit={labelEdit}
        placeholder={labelPlaceholder(labelEntries, labelEdit, t)}
        onDraft={draft =>
          setLabelEdit(current => (current ? { ...current, draft, error: false } : current))
        }
        onClose={() => {
          if (labelEdit?.busy) return
          setLabelEdit(null)
        }}
        onSave={() => {
          if (!labelEdit || labelEdit.busy) return
          const saving = labelEdit
          setLabelEdit({ ...saving, busy: true, error: false })
          void saveNearAccessKeyLabel(labelScope, saving.publicKey, saving.draft)
            .then(next => {
              setLabelEntries(next)
              setLabelEdit(current => (current?.publicKey === saving.publicKey ? null : current))
            })
            .catch(() => {
              setLabelEdit(current =>
                current?.publicKey === saving.publicKey
                  ? { ...current, busy: false, error: true }
                  : current
              )
            })
        }}
      />
    </div>
  )
}

function storedAccessKeyOrdinals(
  entries: Readonly<Record<string, NearAccessKeyLabelEntry>>
): Readonly<Record<string, number>> {
  const ordinals: Record<string, number> = {}
  for (const [publicKey, entry] of Object.entries(entries)) {
    if (entry.ordinal !== undefined) ordinals[publicKey] = entry.ordinal
  }
  return ordinals
}

function resolvedAccessKeyLabels(
  screen: ReturnType<typeof nearAccessKeysScreen>,
  entries: Readonly<Record<string, NearAccessKeyLabelEntry>>,
  t: Translator
): Readonly<Record<string, string>> {
  const labels: Record<string, string> = {}
  for (const card of screen.fullAccess) {
    const label = visibleNearAccessKeyLabel(entries[card.publicKey], ordinal =>
      t('nearAccessKey.keyNumber', { n: ordinal })
    )
    if (label.length > 0) labels[card.publicKey] = label
  }
  return labels
}

function labelPlaceholder(
  entries: Readonly<Record<string, NearAccessKeyLabelEntry>>,
  edit: LabelEdit | null,
  t: Translator
): string {
  const ordinal = edit ? entries[edit.publicKey]?.ordinal : undefined
  if (ordinal === undefined) return ''
  return t('nearAccessKey.keyNumber', { n: ordinal })
}

function KeyLabelSheet({
  edit,
  placeholder,
  onDraft,
  onClose,
  onSave
}: {
  readonly edit: LabelEdit | null
  readonly placeholder: string
  readonly onDraft: (draft: string) => void
  readonly onClose: () => void
  readonly onSave: () => void
}) {
  const { t } = useTranslation()
  return (
    <Dialog
      open={edit !== null}
      onOpenChange={open => {
        if (!open) onClose()
      }}
    >
      <DialogContent position="bottom" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>{t('nearAccessKey.keyLabel')}</DialogTitle>
          <DialogDescription className="sr-only">{t('nearAccessKey.keyLabel')}</DialogDescription>
        </DialogHeader>
        <form
          className="space-y-4"
          onSubmit={event => {
            event.preventDefault()
            onSave()
          }}
        >
          <Input
            id="near-access-key-label"
            value={edit?.draft ?? ''}
            maxLength={NEAR_ACCESS_KEY_LABEL_MAX_LENGTH}
            placeholder={placeholder}
            disabled={edit?.busy === true}
            aria-label={t('nearAccessKey.keyLabel')}
            onChange={event =>
              onDraft(
                event.target.value.replace(/[\r\n]/g, '').slice(0, NEAR_ACCESS_KEY_LABEL_MAX_LENGTH)
              )
            }
          />
          {edit?.error ? <InlineError message={t('nearAccessKey.renameFailed')} /> : null}
          <div className="grid grid-cols-2 gap-2">
            <Button
              type="button"
              variant="outline"
              className="h-[45px]"
              disabled={edit?.busy === true}
              onClick={onClose}
            >
              {t('nearAccessKey.cancel')}
            </Button>
            <Button
              type="submit"
              className="h-[45px]"
              disabled={edit?.busy === true}
              isLoading={edit?.busy === true}
            >
              {t('nearAccessKey.saveLabel')}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function titleKey(intent: Intent): NearAccessKeyCopyKey {
  switch (intent.kind) {
    case 'private-key':
      return 'privateKey'
    case 'phrase':
      return 'secretPhrase'
    case 'primary':
      return 'setAsPrimary'
    case 'revoke':
      return 'revoke'
    case 'import':
      return 'importKey'
    case 'add':
      return 'addKey'
  }
}

function sheetBody(
  sheet: SheetState,
  input: {
    readonly scope: { readonly walletId: string; readonly accountId: string }
    readonly accountIndex: number
    readonly options: readonly ParsedAddOption[]
    readonly absentPublicKeys: readonly string[]
    readonly onDone: (created?: { readonly publicKey: string; readonly label: string }) => void
    readonly onFrameChange: (frame: 'compact' | 'mnemonic') => void
    readonly onTitleChange: (key: NearAccessKeyCopyKey | null) => void
    readonly onVisible: (visible: boolean) => void
    readonly onCopy: () => void
    readonly onBackChange: (back: (() => void) | null) => void
    readonly onClose: () => void
    readonly onRevokeConfirmed: () => void
    readonly revokeAcknowledged: boolean
    readonly onRevokeAcknowledged: (value: boolean) => void
  }
): ReactNode {
  if (sheet.status === 'revoke-confirm') {
    return (
      <RevokeConfirmBody
        card={sheet.card}
        acknowledged={input.revokeAcknowledged}
        onAcknowledged={input.onRevokeAcknowledged}
        onCancel={input.onClose}
        onConfirm={input.onRevokeConfirmed}
      />
    )
  }
  if (sheet.status === 'password' && (sheet.phase === 'adding' || sheet.phase === 'confirming')) {
    return <NearKeyOpProgress phase={sheet.phase} />
  }
  if (sheet.status === 'secret') {
    return (
      <SecretReveal
        kind={sheet.kind}
        privateKey={sheet.privateKey}
        words={sheet.words}
        visible={sheet.visible}
        onVisible={input.onVisible}
        onCopy={input.onCopy}
      />
    )
  }
  if (sheet.status === 'import') {
    return (
      <NearAccessKeyImportBody
        scope={input.scope}
        password={sheet.password}
        absentPublicKeys={input.absentPublicKeys}
        onDone={input.onDone}
        onBackChange={input.onBackChange}
      />
    )
  }
  if (sheet.status === 'add') {
    return (
      <NearAccessKeyAddBody
        scope={input.scope}
        password={sheet.password}
        accountIndex={input.accountIndex}
        options={input.options}
        onDone={input.onDone}
        onBackChange={input.onBackChange}
        onFrameChange={input.onFrameChange}
        onTitleChange={input.onTitleChange}
      />
    )
  }
  return undefined
}

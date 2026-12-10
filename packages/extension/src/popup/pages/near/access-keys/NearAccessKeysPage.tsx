import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { NEAR_FULL_ACCESS_KEYS_STORAGE_KEY } from '@/core/chains/near/access-keys'
import { CopyToast, useCopyToClipboard } from '@/popup/components/common/CopyToast'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { SensitivePasswordSheet } from '@/popup/components/auth/SensitivePasswordSheet'
import { SeedPhraseDisplay } from '@/popup/components/seed-phrase/SeedPhraseDisplay'
import { SecretTextBlock } from '@/popup/components/secret/SecretTextBlock'
import { NearAccessKeyListSkeleton } from '@/popup/components/near/access-keys/NearAccessKeyCard'
import { NearKeyOpProgress } from '@/popup/components/near/access-keys/NearKeyOpProgress'
import { WarningBox } from '@/popup/components/ui/WarningBox'
import { Button } from '@/popup/components/ui/button'
import { useNavigate } from '@/popup/provider/Router'
import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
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
} from './access-key-client'
import {
  NEAR_ACCESS_KEY_SECRET_CLEAR_MS,
  nearAccessKeyNeedsFunding,
  nearAccessKeysPath,
  nearAccessKeysScreen,
  revokeNoticeKeys,
  setPrimaryNoticeKeys,
  watchNearAccessKeySecrets,
  type NearAccessKeyCardModel
} from './access-key-screen'
import { NearAccessKeyAddBody, NearAccessKeyImportBody } from './NearAccessKeyFlows'
import { NearAccessKeysScreen } from './NearAccessKeysScreen'
import { useNearAccessKeyRoute } from './use-near-access-key-route'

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
  const { t } = useTranslation(nearAccessKeyMessages)
  if (!route.scope) {
    return (
      <div className="page-container">
        <PageHeader title={t('accessKeys')} showBack />
        <div className="page-content">
          <InlineError message={t('reopenToContinue')} />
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
  const { t } = useTranslation(nearAccessKeyMessages)
  const { replace } = useNavigate()
  const { copyToClipboard, showToast, copyFailed } = useCopyToClipboard()
  const [load, setLoad] = useState<ListLoad>({ status: 'loading' })
  const [sheet, setSheet] = useState<SheetState>({ status: 'closed' })
  const [flowBack, setFlowBack] = useState<(() => void) | null>(null)
  const mounted = useRef(true)
  const busy = useRef(false)
  const refreshQueued = useRef(false)
  const pollAlive = useRef(true)
  const refreshId = useRef(0)
  const openedSheet = useRef(false)
  const sheetEpoch = useRef(0)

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
    setLoad({ status: 'ready', list: result.value })
  }, [scope.walletId, scope.accountId])

  const refreshAfterBusy = useCallback(async () => {
    busy.current = false
    refreshQueued.current = false
    await refresh()
  }, [refresh])

  const closeSheet = useCallback(() => {
    sheetEpoch.current += 1
    pollAlive.current = false
    setFlowBack(null)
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

  const screen =
    load.status === 'ready'
      ? nearAccessKeysScreen({ list: load.list, displayName, keySource })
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

  useEffect(() => {
    if (!screen || openedSheet.current || !requestedSheet) return
    openedSheet.current = true
    replace(nearAccessKeysPath(scope))
    if (requestedSheet === 'import') {
      if (screen.importVisible) openPassword({ kind: 'import' })
      return
    }
    if (needsFunding) {
      toast.error(t('addNearToAddKey'))
      return
    }
    openPassword({ kind: 'add' })
  }, [screen, requestedSheet, needsFunding, replace, scope.walletId, scope.accountId, t])

  const confirmPassword = async () => {
    if (sheet.status !== 'password' || sheet.busy || sheet.password.length === 0) return
    const epoch = sheetEpoch.current
    const password = sheet.password
    const intent = sheet.intent
    if (intent.kind === 'private-key' || intent.kind === 'phrase') {
      setSheet({ ...sheet, busy: true, errorKey: null })
      const result =
        intent.kind === 'private-key'
          ? await requestNearAccessKeyExport({ scope, publicKey: intent.publicKey, password })
          : await requestNearAccessKeyExportPhrase({ scope, publicKey: intent.publicKey, password })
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
        password: '',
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
        toast.success(t('primaryKeyUpdated'))
        closeSheet()
      } else if (result.status !== 'stopped' && pollAlive.current) {
        setSheet({
          status: 'password',
          intent,
          password: '',
          errorKey: result.messageKey,
          busy: false,
          phase: 'form'
        })
      }
      await refreshAfterBusy()
      return
    }
    if (intent.kind !== 'revoke') return
    setSheet({ ...sheet, password: '', busy: true, errorKey: null })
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
        password: '',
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
      onPhase: () => undefined,
      shouldContinue: () => pollAlive.current && mounted.current
    })
    if (!mounted.current || sheetEpoch.current !== epoch) return
    if (polled.ok) closeSheet()
    else if (polled.status !== 'stopped' && pollAlive.current) {
      setSheet({
        status: 'password',
        intent,
        password: '',
        errorKey: polled.messageKey,
        busy: false,
        phase: 'form'
      })
    }
    await refreshAfterBusy()
  }

  const finishFlow = () => {
    closeSheet()
    void refresh()
  }

  const openCard = (publicKey: string) =>
    screen?.fullAccess.find(card => card.publicKey === publicKey) ?? null

  const title =
    sheet.status === 'secret'
      ? t(sheet.kind === 'private-key' ? 'privateKey' : 'secretPhrase')
      : sheet.status === 'revoke-confirm'
        ? t('revoke')
        : sheet.status === 'import'
          ? t('importKey')
          : sheet.status === 'add'
            ? t('addKey')
            : sheet.status === 'password'
              ? t(titleKey(sheet.intent))
              : ''

  const notices =
    sheet.status === 'password' && sheet.intent.kind === 'primary'
      ? setPrimaryNoticeKeys(sheet.intent.card).map(key => t(key))
      : sheet.status === 'password' && sheet.intent.kind === 'revoke'
        ? revokeNoticeKeys(sheet.intent.card).map(key => t(key))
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
    onBackChange: rememberBack,
    onClose: closeSheet,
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
      <PageHeader title={t('accessKeys')} showBack />
      {load.status === 'loading' ? (
        <div className="page-content">
          <NearAccessKeyListSkeleton label={t('accessKeys')} />
        </div>
      ) : null}
      {load.status === 'error' ? (
        <div className="page-content">
          <InlineError
            message={t(load.messageKey)}
            onRetry={() => {
              setLoad({ status: 'loading' })
              void refresh()
            }}
            retryLabel={t('retry')}
          />
        </div>
      ) : null}
      {screen ? (
        <NearAccessKeysScreen
          screen={screen}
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
            setSheet({ status: 'revoke-confirm', card })
          }}
          onSetPrimary={publicKey => {
            const card = openCard(publicKey)
            if (!card || !card.showSetPrimary || card.setPrimaryDisabled) return
            if (card.presence === 'not-added' && needsFunding) {
              toast.error(t('addNearToAddKey'))
              return
            }
            openPassword({ kind: 'primary', card })
          }}
          onImport={() => {
            if (screen.importVisible) openPassword({ kind: 'import' })
          }}
          onAdd={() => {
            if (needsFunding) {
              toast.error(t('addNearToAddKey'))
              return
            }
            openPassword({ kind: 'add' })
          }}
        />
      ) : null}
      <SensitivePasswordSheet
        open={sheet.status !== 'closed'}
        title={title}
        notices={notices}
        password={sheet.status === 'password' ? sheet.password : ''}
        errorMessage={sheet.status === 'password' && sheet.errorKey ? t(sheet.errorKey) : null}
        busy={sheet.status === 'password' && sheet.busy}
        confirmVariant={
          sheet.status === 'password' && sheet.intent.kind === 'revoke' ? 'destructive' : 'default'
        }
        onPassword={password =>
          setSheet(current =>
            current.status === 'password' ? { ...current, password, errorKey: null } : current
          )
        }
        onConfirm={() => void confirmPassword()}
        onClose={() => {
          if (sheet.status === 'password' && sheet.busy) return
          closeSheet()
        }}
        onBack={
          (sheet.status === 'add' || sheet.status === 'import') && flowBack ? flowBack : undefined
        }
        body={body}
      />
    </div>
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
    readonly onDone: () => void
    readonly onVisible: (visible: boolean) => void
    readonly onCopy: () => void
    readonly onBackChange: (back: (() => void) | null) => void
    readonly onClose: () => void
    readonly onRevokeConfirmed: () => void
  }
): ReactNode {
  if (sheet.status === 'revoke-confirm') {
    return (
      <RevokeConfirm
        card={sheet.card}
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
      />
    )
  }
  return undefined
}

function RevokeConfirm({
  card,
  onCancel,
  onConfirm
}: {
  readonly card: NearAccessKeyCardModel
  readonly onCancel: () => void
  readonly onConfirm: () => void
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  return (
    <div className="space-y-4">
      <p className="text-sm text-foreground">{t('revokeConfirmBody')}</p>
      <p className="text-sm text-danger">{t('revokeConfirmWarning')}</p>
      {card.otherWalletPrimary ? (
        <p className="text-sm text-muted">{t('otherWalletPrimaryWarning')}</p>
      ) : null}
      <div className="grid grid-cols-2 gap-2">
        <Button type="button" variant="outline" className="h-[45px]" onClick={onCancel}>
          {t('cancel')}
        </Button>
        <Button type="button" variant="destructive" className="h-[45px]" onClick={onConfirm}>
          {t('removeKey')}
        </Button>
      </div>
    </div>
  )
}

function SecretReveal({
  kind,
  privateKey,
  words,
  visible,
  onVisible,
  onCopy
}: {
  readonly kind: 'private-key' | 'phrase'
  readonly privateKey: string | null
  readonly words: readonly string[] | null
  readonly visible: boolean
  readonly onVisible: (visible: boolean) => void
  readonly onCopy: () => void
}) {
  const { t } = useTranslation(nearAccessKeyMessages)
  return (
    <div className="space-y-3">
      <WarningBox>{t(kind === 'private-key' ? 'privateKeyWarning' : 'phraseWarning')}</WarningBox>
      {privateKey ? (
        <SecretTextBlock value={privateKey} visible={visible} onVisibleChange={onVisible} />
      ) : (
        <SeedPhraseDisplay
          words={[...(words ?? [])]}
          blurred={!visible}
          onReveal={() => onVisible(true)}
        />
      )}
      <Button type="button" variant="ghost" className="h-9 px-0" onClick={onCopy}>
        <Icon icon="lucide:copy" className="mr-1.5 h-4 w-4" />
        {t('copy')}
      </Button>
    </div>
  )
}

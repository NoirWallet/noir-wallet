import { useCallback, useEffect, useRef, useState } from 'react'
import { NEAR_FULL_ACCESS_KEYS_STORAGE_KEY } from '@/core/chains/near/access-keys'
import { useNavigate } from '@/popup/provider/Router'
import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { NearKeyActionSheet } from '@/popup/components/near/access-keys/NearKeyActionSheet'
import { toast } from '@/store/toast-store'
import {
  pollNearAccessKeyOperation,
  requestNearAccessKeyList,
  requestNearAccessKeyRevoke,
  submitNearAccessKeySetPrimary,
  type NearAccessKeyCopyKey,
  type NearAccessKeyOpPhaseName,
  type ParsedNearAccessKeyList
} from './access-key-client'
import {
  nearAccessKeyExportPath,
  nearAccessKeysScreen,
  type NearAccessKeyCardModel
} from './access-key-screen'
import { NearRevokeDialog, NearSetPrimaryDialog } from './NearAccessKeyDialogs'
import { NearAccessKeysScreen } from './NearAccessKeysScreen'
import { useNearAccessKeyRoute } from './use-near-access-key-route'

type ListLoad =
  | { readonly status: 'loading' }
  | { readonly status: 'error'; readonly messageKey: NearAccessKeyCopyKey }
  | { readonly status: 'ready'; readonly list: ParsedNearAccessKeyList }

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
    />
  )
}

function NearAccessKeysLoaded({
  walletId,
  accountId,
  displayName,
  keySource
}: {
  readonly walletId: string
  readonly accountId: string
  readonly displayName: string
  readonly keySource: ReturnType<typeof useNearAccessKeyRoute>['keySource']
}) {
  const scope = { walletId, accountId }
  const { t } = useTranslation(nearAccessKeyMessages)
  const { navigate } = useNavigate()
  const [load, setLoad] = useState<ListLoad>({ status: 'loading' })
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [dialogCard, setDialogCard] = useState<NearAccessKeyCardModel | null>(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [primaryOpen, setPrimaryOpen] = useState(false)
  const [primaryPassword, setPrimaryPassword] = useState('')
  const [primaryError, setPrimaryError] = useState<NearAccessKeyCopyKey | null>(null)
  const [primaryPhase, setPrimaryPhase] = useState<'form' | NearAccessKeyOpPhaseName>('form')
  const [primaryBusy, setPrimaryBusy] = useState(false)
  const [revokeOpen, setRevokeOpen] = useState(false)
  const [revokePassword, setRevokePassword] = useState('')
  const [revokeError, setRevokeError] = useState<NearAccessKeyCopyKey | null>(null)
  const [revokeBusy, setRevokeBusy] = useState(false)
  const mounted = useRef(true)
  const busy = useRef(false)
  const refreshQueued = useRef(false)
  const pollAlive = useRef(true)
  const refreshId = useRef(0)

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
    return () => {
      mounted.current = false
      chrome.storage.onChanged.removeListener(onChanged)
    }
  }, [refresh])

  const screen =
    load.status === 'ready'
      ? nearAccessKeysScreen({ list: load.list, displayName, keySource })
      : null
  const selected =
    screen?.fullAccess.find(card => card.publicKey === selectedKey && card.selectable) ?? null

  const closePrimary = () => {
    pollAlive.current = false
    setPrimaryOpen(false)
    setPrimaryPassword('')
    setPrimaryError(null)
    setPrimaryPhase('form')
  }

  const confirmPrimary = async () => {
    if (!dialogCard || primaryBusy || primaryPassword.length === 0) return
    const password = primaryPassword
    setPrimaryPassword('')
    setPrimaryError(null)
    setPrimaryBusy(true)
    busy.current = true
    pollAlive.current = true
    if (dialogCard.presence === 'not-added') setPrimaryPhase('adding')
    const result = await submitNearAccessKeySetPrimary({
      scope,
      publicKey: dialogCard.publicKey,
      password,
      onPhase: phase => {
        if (pollAlive.current) setPrimaryPhase(phase)
      },
      shouldContinue: () => pollAlive.current && mounted.current
    })
    if (!mounted.current) return
    setPrimaryBusy(false)
    if (result.ok) {
      toast.success(t('primaryKeyUpdated'))
      closePrimary()
    } else if (result.status !== 'stopped' && pollAlive.current) {
      setPrimaryPhase('form')
      setPrimaryError(result.messageKey)
    }
    await refreshAfterBusy()
  }

  const confirmRevoke = async () => {
    if (!dialogCard || revokeBusy || revokePassword.length === 0) return
    const password = revokePassword
    setRevokePassword('')
    setRevokeError(null)
    setRevokeBusy(true)
    busy.current = true
    pollAlive.current = true
    const started = await requestNearAccessKeyRevoke({
      scope,
      publicKey: dialogCard.publicKey,
      password
    })
    if (!mounted.current) return
    if (!started.ok) {
      setRevokeBusy(false)
      setRevokeError(started.messageKey)
      await refreshAfterBusy()
      return
    }
    const polled = await pollNearAccessKeyOperation({
      scope,
      opId: started.value.opId,
      onPhase: () => undefined,
      shouldContinue: () => pollAlive.current && mounted.current
    })
    if (!mounted.current) return
    setRevokeBusy(false)
    if (polled.ok) {
      setRevokeOpen(false)
      setRevokePassword('')
    } else if (polled.status !== 'stopped' && pollAlive.current) {
      setRevokeError(polled.messageKey)
    }
    await refreshAfterBusy()
  }

  return (
    <div className="page-container">
      <PageHeader title={t('accessKeys')} showBack />
      {load.status === 'loading' ? (
        <div className="page-content">
          <ListSkeleton rows={4} label={t('accessKeys')} />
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
          onSelect={publicKey => {
            setSelectedKey(publicKey)
            setSheetOpen(true)
          }}
          onImport={() => navigate(`/near-access-keys/import?${scopeQuery(scope)}`)}
          onAdd={() => navigate(`/near-access-keys/add?${scopeQuery(scope)}`)}
        />
      ) : null}
      <NearKeyActionSheet
        open={sheetOpen && selected !== null}
        onOpenChange={setSheetOpen}
        reason={selected?.reasonKey ? t(selected.reasonKey) : undefined}
        actions={(selected?.actions ?? []).map(action => ({
          id: action.id,
          disabled: action.disabled,
          onSelect: () => selectAction(action, selected)
        }))}
      />
      <NearSetPrimaryDialog
        card={dialogCard}
        open={primaryOpen}
        onOpenChange={open => {
          if (open) setPrimaryOpen(true)
          else if (primaryPhase === 'form' && !primaryBusy) closePrimary()
        }}
        phase={primaryPhase}
        password={primaryPassword}
        errorKey={primaryError}
        busy={primaryBusy}
        onPassword={setPrimaryPassword}
        onConfirm={() => void confirmPrimary()}
      />
      <NearRevokeDialog
        card={dialogCard}
        open={revokeOpen}
        onOpenChange={open => {
          if (revokeBusy) return
          setRevokeOpen(open)
          if (!open) {
            pollAlive.current = false
            setRevokePassword('')
            setRevokeError(null)
          }
        }}
        password={revokePassword}
        errorKey={revokeError}
        busy={revokeBusy}
        onPassword={setRevokePassword}
        onConfirm={() => void confirmRevoke()}
      />
    </div>
  )

  function selectAction(
    action: NearAccessKeyCardModel['actions'][number],
    card: NearAccessKeyCardModel | null
  ) {
    if (!card || action.disabled) return
    setSheetOpen(false)
    if (action.id === 'export') {
      navigate(nearAccessKeyExportPath(scope, card.publicKey))
      return
    }
    if (action.id === 'set-primary') {
      setDialogCard(card)
      setPrimaryPassword('')
      setPrimaryError(null)
      setPrimaryPhase('form')
      setPrimaryOpen(true)
      return
    }
    setDialogCard(card)
    setRevokePassword('')
    setRevokeError(null)
    setRevokeOpen(true)
  }
}

function scopeQuery(scope: { readonly walletId: string; readonly accountId: string }): string {
  return new URLSearchParams({ walletId: scope.walletId, accountId: scope.accountId }).toString()
}

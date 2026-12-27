import { useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { useLocation } from 'react-router-dom'
import { CopyToast, useCopyToClipboard } from '@/popup/components/common/CopyToast'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { WalletPasswordField } from '@/popup/components/auth/WalletPasswordField'
import { Button } from '@/popup/components/ui/button'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { useTranslation } from '@/i18n'
import { useNavigate } from '@/popup/provider/Router'
import {
  requestNearAccessKeyExport,
  requestNearAccessKeyList,
  type NearAccessKeyCopyKey
} from '@/services/chains/near/near-access-key-client'
import {
  NEAR_ACCESS_KEY_SECRET_CLEAR_MS,
  nearAccessKeysScreen,
  watchNearAccessKeySecrets
} from './access-key-screen'
import { ExportKeySecret } from './export-key-secret'
import { useNearAccessKeyRoute } from './use-near-access-key-route'

export function NearAccessKeyExportPage() {
  const route = useNearAccessKeyRoute()
  const { key: locationKey } = useLocation()
  const { t } = useTranslation()
  if (!route.scope || !route.publicKey) {
    return (
      <div className="page-container">
        <PageHeader title={t('nearAccessKey.exportPrivateKey')} showBack />
        <div className="page-content">
          <InlineError message={t('nearAccessKey.reopenToContinue')} />
        </div>
      </div>
    )
  }
  return (
    <NearAccessKeyExportSession
      key={JSON.stringify([
        locationKey,
        route.network,
        route.scope.walletId,
        route.scope.accountId,
        route.publicKey
      ])}
      walletId={route.scope.walletId}
      accountId={route.scope.accountId}
      publicKey={route.publicKey}
      displayName={route.displayName}
      keySource={route.keySource}
      network={route.network}
    />
  )
}

function NearAccessKeyExportSession({
  walletId,
  accountId,
  publicKey,
  displayName,
  keySource,
  network
}: {
  readonly walletId: string
  readonly accountId: string
  readonly publicKey: string
  readonly displayName: string
  readonly keySource: ReturnType<typeof useNearAccessKeyRoute>['keySource']
  readonly network: ReturnType<typeof useNearAccessKeyRoute>['network']
}) {
  const scope = { walletId, accountId }
  const { t } = useTranslation()
  const { goBack } = useNavigate()
  const [gate, setGate] = useState<'loading' | 'ready' | 'read-only'>('loading')
  const [readOnlyNotice, setReadOnlyNotice] = useState<NearAccessKeyCopyKey | null>(null)
  const [password, setPassword] = useState('')
  const [privateKey, setPrivateKey] = useState('')
  const [visible, setVisible] = useState(false)
  const [errorKey, setErrorKey] = useState<NearAccessKeyCopyKey | null>(null)
  const [busy, setBusy] = useState(false)
  const [expired, setExpired] = useState(false)
  const active = useRef(true)
  const { copyToClipboard, showToast, copyFailed } = useCopyToClipboard()

  const clearSecret = () => {
    active.current = false
    setPassword('')
    setPrivateKey('')
    setVisible(false)
    setExpired(true)
  }
  const clearRef = useRef(clearSecret)
  clearRef.current = clearSecret

  useLayoutEffect(() => {
    active.current = true
    if (keySource === 'hardware') {
      setReadOnlyNotice('hardwareReadOnly')
      setGate('read-only')
    }
    let alive = true
    void requestNearAccessKeyList(scope).then(result => {
      if (keySource === 'hardware') return
      if (!alive || !active.current) return
      if (!result.ok) {
        setErrorKey(result.messageKey)
        setGate('ready')
        return
      }
      const screen = nearAccessKeysScreen({ list: result.value, displayName, keySource })
      setReadOnlyNotice(screen.readOnlyNotice)
      setGate(screen.readOnly ? 'read-only' : 'ready')
    })
    const stop = watchNearAccessKeySecrets({
      network,
      onClear: () => clearRef.current()
    })
    return () => {
      alive = false
      active.current = false
      stop()
    }
  }, [network, scope.walletId, scope.accountId, displayName, keySource])

  const reveal = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (password.length === 0 || busy || !active.current) return
    const submitted = password
    setPassword('')
    setErrorKey(null)
    setBusy(true)
    const result = await requestNearAccessKeyExport({ scope, publicKey, password: submitted })
    if (!active.current) return
    setBusy(false)
    if (!result.ok) {
      setErrorKey(result.messageKey)
      return
    }
    setPrivateKey(result.value.privateKey)
    setVisible(false)
  }

  return (
    <div className="page-container">
      <CopyToast show={showToast} error={copyFailed} />
      <PageHeader
        title={t('nearAccessKey.exportPrivateKey')}
        showBack
        onBack={() => {
          clearRef.current()
          goBack()
        }}
      />
      {expired ? (
        <div className="page-content">
          <InlineError message={t('nearAccessKey.reopenToContinue')} />
        </div>
      ) : null}
      {!expired && gate === 'loading' ? (
        <div className="page-content">
          <ListSkeleton rows={3} label={t('nearAccessKey.exportPrivateKey')} />
        </div>
      ) : null}
      {!expired && gate === 'read-only' && readOnlyNotice ? (
        <div className="page-content">
          <InlineError tone="muted" message={t(`nearAccessKey.${readOnlyNotice}`)} />
        </div>
      ) : null}
      {!expired && gate === 'ready' && privateKey ? (
        <ExportKeySecret
          privateKey={privateKey}
          publicKey={publicKey}
          visible={visible}
          onVisibleChange={setVisible}
          onCopy={() =>
            void copyToClipboard(privateKey, 'near-access-key-export', {
              toastOnSuccess: true,
              clearAfterMs: NEAR_ACCESS_KEY_SECRET_CLEAR_MS
            })
          }
        />
      ) : null}
      {!expired && gate === 'ready' && !privateKey ? (
        <form className="flex min-h-0 flex-1 flex-col" onSubmit={event => void reveal(event)}>
          <div className="page-content space-y-4">
            <WalletPasswordField
              id="near-export-key-password"
              label={t('nearAccessKey.walletPassword')}
              value={password}
              invalid={errorKey === 'incorrectPassword'}
              onChange={setPassword}
              onEnter={() => undefined}
            />
            {errorKey ? <InlineError message={t(`nearAccessKey.${errorKey}`)} /> : null}
          </div>
          <div className="page-footer">
            <Button
              type="submit"
              className="h-[45px] w-full"
              disabled={password.length === 0}
              isLoading={busy}
            >
              {t('nearAccessKey.revealPrivateKey')}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  )
}

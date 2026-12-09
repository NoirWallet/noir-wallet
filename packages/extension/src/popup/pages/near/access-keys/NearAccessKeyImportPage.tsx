import { useEffect, useLayoutEffect, useState } from 'react'
import { Icon } from '@iconify/react'
import { PRIVATE_KEY_IMPORT_MAX_CHARACTERS } from '@/core/keyring/application/private-key-import-detection'
import { cn } from '@/lib/utils'
import { InlineError } from '@/popup/components/common/InlineError'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { WalletPasswordField } from '@/popup/components/auth/WalletPasswordField'
import { Button } from '@/popup/components/ui/button'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { WarningBox } from '@/popup/components/ui/WarningBox'
import { useTranslation } from '@/popup/i18n'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'
import { useNavigate } from '@/popup/provider/Router'
import {
  requestNearAccessKeyImport,
  requestNearAccessKeyList,
  type NearAccessKeyCopyKey
} from './access-key-client'
import {
  detectedNearPrivateKeyFormat,
  nearAccessKeysPath,
  nearAccessKeysScreen,
  watchNearAccessKeySecrets
} from './access-key-screen'
import { useNearAccessKeyRoute } from './use-near-access-key-route'

export function NearAccessKeyImportPage() {
  const route = useNearAccessKeyRoute()
  const { t } = useTranslation(nearAccessKeyMessages)
  if (!route.scope) {
    return (
      <div className="page-container">
        <PageHeader title={t('importKey')} showBack />
        <div className="page-content">
          <InlineError message={t('reopenToContinue')} />
        </div>
      </div>
    )
  }
  return (
    <NearAccessKeyImportFlow
      walletId={route.scope.walletId}
      accountId={route.scope.accountId}
      displayName={route.displayName}
      keySource={route.keySource}
      network={route.network}
    />
  )
}

function NearAccessKeyImportFlow({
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
  const { navigate } = useNavigate()
  const [gate, setGate] = useState<'loading' | 'ready' | 'read-only'>('loading')
  const [notice, setNotice] = useState<NearAccessKeyCopyKey | null>(null)
  const [privateKey, setPrivateKey] = useState('')
  const [visible, setVisible] = useState(false)
  const [password, setPassword] = useState('')
  const [errorKey, setErrorKey] = useState<NearAccessKeyCopyKey | null>(null)
  const [busy, setBusy] = useState(false)
  const format = detectedNearPrivateKeyFormat(privateKey)

  useEffect(() => {
    if (keySource === 'ledger') {
      setNotice('ledgerReadOnly')
      setGate('read-only')
      return
    }
    let alive = true
    void requestNearAccessKeyList(scope).then(result => {
      if (!alive) return
      if (!result.ok) {
        setNotice(result.messageKey)
        setGate('ready')
        return
      }
      const screen = nearAccessKeysScreen({ list: result.value, displayName, keySource })
      setNotice(screen.readOnlyNotice)
      setGate(screen.readOnly ? 'read-only' : 'ready')
    })
    return () => {
      alive = false
    }
  }, [scope.walletId, scope.accountId, displayName, keySource])

  useLayoutEffect(() => {
    return watchNearAccessKeySecrets({
      network,
      onClear: () => {
        setPrivateKey('')
        setPassword('')
        setVisible(false)
      }
    })
  }, [network])

  const submit = async () => {
    if (privateKey.trim().length === 0 || password.length === 0 || busy) return
    const key = privateKey
    setPrivateKey('')
    setVisible(false)
    setErrorKey(null)
    setBusy(true)
    const result = await requestNearAccessKeyImport({ scope, privateKey: key, password })
    setBusy(false)
    if (!result.ok) {
      setErrorKey(result.messageKey)
      return
    }
    setPassword('')
    navigate(nearAccessKeysPath(scope))
  }

  return (
    <div className="page-container">
      <PageHeader title={t('importKey')} showBack />
      {gate === 'loading' ? (
        <div className="page-content">
          <ListSkeleton rows={3} label={t('importKey')} />
        </div>
      ) : null}
      {gate === 'read-only' && notice ? (
        <div className="page-content">
          <InlineError tone="muted" message={t(notice)} />
        </div>
      ) : null}
      {gate === 'ready' ? (
        <form
          className="flex min-h-0 flex-1 flex-col"
          onSubmit={event => {
            event.preventDefault()
            void submit()
          }}
        >
          <div className="page-content flex min-h-0 flex-1 flex-col gap-4">
            <WarningBox>{t('importWarning')}</WarningBox>
            <div className="relative min-h-0 flex-1">
              <label
                htmlFor="near-access-key-private-key"
                className="mb-2 block text-sm text-muted"
              >
                {t('privateKey')}
              </label>
              <textarea
                id="near-access-key-private-key"
                value={privateKey}
                maxLength={PRIVATE_KEY_IMPORT_MAX_CHARACTERS}
                spellCheck={false}
                autoComplete="off"
                autoCorrect="off"
                autoCapitalize="none"
                disabled={busy}
                onChange={event => {
                  setPrivateKey(event.target.value)
                  setErrorKey(null)
                }}
                className={cn(
                  'block h-[calc(100%-1.75rem)] min-h-24 w-full resize-none overflow-y-auto rounded-lg border-0 bg-popover px-3 py-3 pr-10 text-sm leading-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60',
                  !visible && privateKey && '[-webkit-text-security:disc]'
                )}
              />
              {privateKey ? (
                <button
                  type="button"
                  aria-label={visible ? 'Hide private key' : 'Show private key'}
                  onClick={() => setVisible(value => !value)}
                  className="absolute right-2 top-9 flex size-7 items-center justify-center rounded text-muted hover:text-foreground"
                >
                  <Icon icon={visible ? 'lucide:eye-off' : 'lucide:eye'} width={18} height={18} />
                </button>
              ) : null}
            </div>
            {format ? <p className="text-xs text-muted">{t(format)}</p> : null}
            <WalletPasswordField
              id="near-import-key-password"
              label={t('walletPassword')}
              value={password}
              invalid={errorKey === 'incorrectPassword'}
              onChange={setPassword}
              onEnter={() => undefined}
            />
            {errorKey ? <InlineError message={t(errorKey)} /> : null}
            {notice && !errorKey ? <InlineError message={t(notice)} /> : null}
          </div>
          <div className="page-footer">
            <Button
              type="submit"
              className="h-[45px] w-full"
              disabled={privateKey.trim().length === 0 || password.length === 0}
              isLoading={busy}
            >
              {t('importKey')}
            </Button>
          </div>
        </form>
      ) : null}
    </div>
  )
}

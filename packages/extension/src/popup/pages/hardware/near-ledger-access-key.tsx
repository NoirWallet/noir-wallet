import { useEffect, useRef, useState } from 'react'
import {
  composeLedgerNearDerivationPath,
  DEFAULT_LEDGER_NEAR_PATH_PREFIX
} from '@/core/wallet/ledger-derivation-path'
import { readNearChainPublicKey } from '@/core/chains/near/access-keys'
import { discoverLedger } from '@/lib/ledger/device'
import { exportLedgerNearAccount, exportLedgerNearAccounts } from '@/lib/ledger/near'
import { isHardwareDeviceSelectionCancelled } from '@/lib/hardware-signing-error'
import { hardwareErrorNotice } from '@/services/hardware/signing-error'
import type { MessageKey } from '@/i18n/translator'
import {
  NEAR_LEDGER_KEY_SESSION_TTL_MS,
  clearNearLedgerKeyRequest,
  closeNearLedgerKeyTab,
  isNearLedgerKeyRequestFresh,
  nearLedgerKeyErrorMessage,
  readNearLedgerKeyRequest,
  readNearLedgerKeySessionId,
  writeNearLedgerKeyResult,
  type NearLedgerKeyRequest,
  type NearLedgerKeyResult
} from '@/lib/near-ledger-key-tab'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { CenteredNotice } from '@/popup/components/hardware/CenteredNotice'
import { Button } from '@/popup/components/ui/button'
import { Input } from '@/popup/components/ui/input'
import { useTranslation } from '@/i18n'
import { useLocation } from '@/popup/provider/Router'
import { parseLedgerAccountIndex } from '@/services/hardware/ledger-connect-model'
import {
  pollNearAccessKeyOperation,
  requestNearAccessKeyAddHardware,
  requestNearAccessKeyImportHardware,
  type NearAccessKeyCopyKey
} from '@/services/chains/near/near-access-key-client'

type Phase = 'loading' | 'ready' | 'connecting' | 'done' | 'error' | 'unavailable'

export function NearLedgerAccessKey() {
  const { search } = useLocation()
  const { t } = useTranslation()
  const [phase, setPhase] = useState<Phase>('loading')
  const [purpose, setPurpose] = useState<NearLedgerKeyRequest['purpose']>('add')
  const [error, setError] = useState('')
  const [statusKey, setStatusKey] = useState<NearAccessKeyCopyKey>('connectingLedger')
  const [pathPrefix, setPathPrefix] = useState(DEFAULT_LEDGER_NEAR_PATH_PREFIX)
  const [pathIndex, setPathIndex] = useState('0')
  const requestRef = useRef<NearLedgerKeyRequest | null>(null)
  const sessionIdRef = useRef<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  const connecting = useRef(false)
  const mounted = useRef(true)

  useEffect(() => {
    mounted.current = true
    const sessionId = readNearLedgerKeySessionId(search)
    sessionIdRef.current = sessionId
    if (!sessionId) {
      setPhase('unavailable')
      return
    }
    let cancelled = false
    void readNearLedgerKeyRequest(sessionId).then(request => {
      if (cancelled || !mounted.current) return
      if (!request) {
        setPhase('unavailable')
        return
      }
      requestRef.current = request
      setPurpose(request.purpose)
      setPhase('ready')
    })
    return () => {
      cancelled = true
    }
  }, [search])

  useEffect(() => {
    const request = requestRef.current
    const sessionId = sessionIdRef.current
    if (phase !== 'ready' || !request || !sessionId) return
    const timer = setTimeout(
      () => {
        requestRef.current = null
        void clearNearLedgerKeyRequest(sessionId).catch(() => {})
        if (mounted.current) setPhase('unavailable')
      },
      Math.max(0, request.createdAt + NEAR_LEDGER_KEY_SESSION_TTL_MS - Date.now())
    )
    return () => clearTimeout(timer)
  }, [phase])

  useEffect(() => {
    const clearPassword = () => {
      const sessionId = sessionIdRef.current
      if (sessionId) void clearNearLedgerKeyRequest(sessionId).catch(() => {})
    }
    window.addEventListener('pagehide', clearPassword)
    return () => {
      mounted.current = false
      window.removeEventListener('pagehide', clearPassword)
    }
  }, [])

  const publish = async (result: NearLedgerKeyResult) => {
    const sessionId = sessionIdRef.current
    if (!sessionId) return
    const secret = requestRef.current?.password ?? ''
    const safe =
      result.status === 'error'
        ? { status: 'error' as const, message: nearLedgerKeyErrorMessage(result.message, secret) }
        : { status: 'done' as const }
    try {
      await writeNearLedgerKeyResult(sessionId, safe)
    } finally {
      requestRef.current = null
      await clearNearLedgerKeyRequest(sessionId).catch(() => {})
    }
  }

  const fail = async (key: MessageKey) => {
    if (mounted.current) {
      setError(t(key, { app: 'NEAR' }))
      setPhase('error')
    }
    try {
      await publish({ status: 'error', message: key })
    } catch {
      requestRef.current = null
    }
  }

  const connect = async (path: string) => {
    const request = requestRef.current
    const sessionId = sessionIdRef.current
    if (!request || !sessionId || connecting.current || path.length === 0) return
    connecting.current = true
    if (!isNearLedgerKeyRequestFresh(request)) {
      connecting.current = false
      requestRef.current = null
      await clearNearLedgerKeyRequest(sessionId).catch(() => {})
      if (mounted.current) setPhase('unavailable')
      return
    }
    setError('')
    setStatusKey('connectingLedger')
    setPhase('connecting')
    const controller = new AbortController()
    abortRef.current = controller
    const scope = { walletId: request.walletId, accountId: request.accountId }
    try {
      const device = await discoverLedger('usb', controller.signal)
      if (request.purpose === 'add') {
        const exported = await exportLedgerNearAccount(path, {
          transport: 'usb',
          device,
          signal: controller.signal
        })
        const started = await requestNearAccessKeyAddHardware({
          scope,
          publicKey: exported.publicKey,
          derivationPath: exported.path,
          password: request.password
        })
        if (!started.ok) {
          if (started.messageKey !== 'keyAlreadyAdded') {
            await fail(`nearAccessKey.${started.messageKey}`)
            return
          }
          const imported = await requestNearAccessKeyImportHardware({
            scope,
            publicKey: exported.publicKey,
            derivationPath: exported.path,
            password: request.password
          })
          if (!imported.ok) {
            const messageKey =
              imported.messageKey === 'keyNotForAccount' ? 'keyAlreadyAdded' : imported.messageKey
            await fail(`nearAccessKey.${messageKey}`)
            return
          }
          await publish({ status: 'done' })
          if (mounted.current) setPhase('done')
          await closeNearLedgerKeyTab().catch(() => {})
          return
        }
        const polled = await pollNearAccessKeyOperation({
          scope,
          opId: started.value.opId,
          operation: 'add',
          onPhase: next => {
            if (mounted.current)
              setStatusKey(next === 'confirming' ? 'confirmingOnNear' : 'addingKey')
          },
          shouldContinue: () => mounted.current && !controller.signal.aborted
        })
        if (!polled.ok) {
          if (polled.status === 'stopped' || controller.signal.aborted) return
          await fail(`nearAccessKey.${polled.messageKey}`)
          return
        }
      } else {
        const exported = await exportLedgerNearAccounts([path], {
          transport: 'usb',
          device,
          signal: controller.signal
        })
        const match = exported.find(item =>
          request.absentPublicKeys.some(key => samePublicKey(key, item.publicKey))
        )
        if (!match) {
          await fail('nearAccessKey.keyNotForAccount')
          return
        }
        const confirmed = await exportLedgerNearAccount(match.path, {
          transport: 'usb',
          device,
          signal: controller.signal
        })
        const imported = await requestNearAccessKeyImportHardware({
          scope,
          publicKey: confirmed.publicKey,
          derivationPath: confirmed.path,
          password: request.password
        })
        if (!imported.ok) {
          await fail(`nearAccessKey.${imported.messageKey}`)
          return
        }
      }
      await publish({ status: 'done' })
      if (mounted.current) setPhase('done')
      await closeNearLedgerKeyTab().catch(() => {})
    } catch (cause) {
      if (controller.signal.aborted || !mounted.current) return
      if (isHardwareDeviceSelectionCancelled(cause)) {
        setPhase('ready')
        setError('')
        return
      }
      await fail(hardwareErrorNotice(cause)?.messageKey ?? 'nearAccessKey.signingFailed')
    } finally {
      connecting.current = false
      if (abortRef.current === controller) abortRef.current = null
    }
  }

  const close = () => {
    abortRef.current?.abort()
    void closeNearLedgerKeyTab()
  }

  const title = purpose === 'import' ? t('nearAccessKey.importKey') : t('nearAccessKey.addKey')
  const accountIndex = parseLedgerAccountIndex(pathIndex)
  const derivationPath =
    accountIndex === null ? null : composeLedgerNearDerivationPath(pathPrefix, accountIndex)
  const pathReady = phase === 'ready' || phase === 'connecting'

  return (
    <div className="page-container page-container--tab">
      <PageHeader title={phase === 'unavailable' ? t('nearAccessKey.connectLedger') : title} />
      {phase === 'unavailable' ? (
        <CenteredNotice
          icon="lucide:alert-triangle"
          iconClass="text-warning"
          title={t('nearAccessKey.connectLedger')}
          description={t('nearAccessKey.ledgerRequestExpired')}
          actionText={t('nearAccessKey.done')}
          onAction={close}
        />
      ) : phase === 'loading' ? (
        <div
          className="page-content"
          role="status"
          aria-label={t('nearAccessKey.connectingLedger')}
        />
      ) : (
        <>
          <div className="page-content flex flex-col gap-4">
            {pathReady ? (
              <div className="w-full space-y-3 text-left">
                <label htmlFor="near-ledger-hd-path" className="block text-sm text-muted">
                  {t('nearAccessKey.hdPath')}
                </label>
                <Input
                  id="near-ledger-hd-path"
                  className="h-[45px] font-mono"
                  value={pathPrefix}
                  spellCheck={false}
                  autoCapitalize="off"
                  autoCorrect="off"
                  disabled={phase === 'connecting'}
                  aria-invalid={derivationPath === null}
                  onChange={event => setPathPrefix(event.target.value)}
                />
                <label htmlFor="near-ledger-index" className="block text-sm text-muted">
                  {t('nearAccessKey.derivationIndex')}
                </label>
                <Input
                  id="near-ledger-index"
                  type="number"
                  className="h-[45px]"
                  min={0}
                  step={1}
                  inputMode="numeric"
                  value={pathIndex}
                  disabled={phase === 'connecting'}
                  aria-invalid={derivationPath === null}
                  onChange={event => setPathIndex(event.target.value)}
                />
                {derivationPath === null ? (
                  <p role="alert" className="text-xs text-danger">
                    {t('nearAccessKey.invalidDerivationPath')}
                  </p>
                ) : null}
              </div>
            ) : null}
            <p className="text-center text-sm text-foreground">
              {phase === 'connecting'
                ? t(`nearAccessKey.${statusKey}`)
                : phase === 'done'
                  ? t('nearAccessKey.keyAdded')
                  : t('nearAccessKey.hardwareKeyBody')}
            </p>
            {phase === 'error' ? (
              <p role="alert" className="max-w-full break-words text-center text-sm text-danger">
                {error}
              </p>
            ) : null}
          </div>
          <div className="page-footer space-y-3">
            {pathReady ? (
              <Button
                type="button"
                className="h-[45px] w-full"
                isLoading={phase === 'connecting'}
                disabled={derivationPath === null}
                onClick={() => {
                  if (derivationPath) void connect(derivationPath)
                }}
              >
                {t('nearAccessKey.connectLedger')}
              </Button>
            ) : null}
            <Button type="button" variant="outline" className="h-[45px] w-full" onClick={close}>
              {phase === 'done' ? t('nearAccessKey.done') : t('nearAccessKey.cancel')}
            </Button>
          </div>
        </>
      )}
    </div>
  )
}

function samePublicKey(left: string, right: string): boolean {
  try {
    const listed = readNearChainPublicKey(left)
    const target = readNearChainPublicKey(right)
    return (
      listed.form === 'ed25519' &&
      target.form === 'ed25519' &&
      listed.publicKey === target.publicKey
    )
  } catch {
    return false
  }
}

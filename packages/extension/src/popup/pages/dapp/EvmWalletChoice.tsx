import { useEffect, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import { useTranslation, type MessageKey } from '@/i18n'
import type { EvmWalletChoiceRequest, EvmWalletOption } from '@/lib/evm-wallet-preference'
import { PageHeader } from '../../components/common/PageHeader'
import { Button } from '../../components/ui/button'
import { finishExtensionPrompt } from '@/popup/services/extension-prompt-surface'
import { presentDAppSite, type DAppSite } from '@/popup/services/dapp-site'

type WalletChoice = Omit<EvmWalletChoiceRequest, 'origin'> & { readonly site: DAppSite }

function parseChoice(value: unknown, requestId: string): WalletChoice | null {
  if (!value || typeof value !== 'object' || !('result' in value)) return null
  const request = value.result
  if (!request || typeof request !== 'object') return null
  if (!('requestId' in request) || request.requestId !== requestId) return null
  if (!('origin' in request)) return null
  const site = presentDAppSite(request.origin)
  if (!site) return null
  if (!('wallets' in request) || !Array.isArray(request.wallets)) return null
  if (
    request.wallets.length === 0 ||
    !request.wallets.every(
      (wallet: unknown) =>
        wallet !== null &&
        typeof wallet === 'object' &&
        'id' in wallet &&
        typeof wallet.id === 'string' &&
        wallet.id.length > 0 &&
        'name' in wallet &&
        typeof wallet.name === 'string' &&
        wallet.name.length > 0 &&
        (!('icon' in wallet) || wallet.icon === undefined || typeof wallet.icon === 'string')
    )
  )
    return null
  return { requestId, wallets: request.wallets, site }
}

function WalletIcon({ wallet }: { wallet: EvmWalletOption }) {
  const [failed, setFailed] = useState(false)
  const imageIcon =
    wallet.icon &&
    (wallet.icon.startsWith('chrome-extension://') ||
      /^data:image\/(png|jpeg|webp|svg\+xml)[;,]/i.test(wallet.icon))
      ? wallet.icon
      : null

  return (
    <span className="flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-lg bg-background">
      {imageIcon && !failed ? (
        <img
          src={imageIcon}
          alt=""
          className="size-7 object-contain"
          onError={() => setFailed(true)}
        />
      ) : (
        <span aria-hidden="true" className="text-sm font-semibold text-muted">
          {wallet.name.charAt(0).toUpperCase()}
        </span>
      )}
    </span>
  )
}

export function EvmWalletChoice() {
  const { t } = useTranslation()
  const [searchParams] = useSearchParams()
  const requestId = searchParams.get('requestId') ?? ''
  const [loadedRequest, setRequest] = useState<WalletChoice | null>(null)
  const request = loadedRequest?.requestId === requestId ? loadedRequest : null
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [completed, setCompleted] = useState(false)
  const [error, setError] = useState<MessageKey | null>(null)
  const [loadVersion, setLoadVersion] = useState(0)

  useEffect(() => {
    let active = true
    if (!requestId) {
      setError('dapp.walletRequestUnavailable')
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    void chrome.runtime
      .sendMessage({ type: 'GET_EVM_WALLET_CHOICE', requestId })
      .then((response: unknown) => {
        if (!active) return
        const choice = parseChoice(response, requestId)
        setRequest(choice)
        setError(choice ? null : 'dapp.walletRequestUnavailable')
      })
      .catch(() => {
        if (active) setError('dapp.loadWalletsFailed')
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [loadVersion, requestId])

  const resolve = async (walletId: string | null) => {
    if (!request || busy || completed) return
    setBusy(true)
    setError(null)
    try {
      const response: unknown = await chrome.runtime.sendMessage({
        type: 'RESOLVE_EVM_WALLET_CHOICE',
        requestId,
        walletId
      })
      if (
        !response ||
        typeof response !== 'object' ||
        !('result' in response) ||
        response.result !== true
      )
        throw new Error('Choice was not accepted')
      setCompleted(true)
      finishExtensionPrompt()
    } catch {
      setError('dapp.walletChoiceFailed')
    } finally {
      setBusy(false)
    }
  }

  const site = request?.site

  return (
    <div className="page-container">
      <PageHeader title={t('dapp.chooseWallet')} />
      <div className="page-content min-h-0 space-y-3">
        {site && (
          <div className="wrap-anywhere text-sm text-muted">
            <p>{site.domain}</p>
            {site.embeddingHost && (
              <p className="text-xs">{t('dapp.embeddedBy', { host: site.embeddingHost })}</p>
            )}
          </div>
        )}
        {loading && (
          <p role="status" className="text-sm text-muted">
            {t('dapp.loadingWallets')}
          </p>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {t(error)}
          </p>
        )}
        {!loading && !request && error === 'dapp.loadWalletsFailed' && (
          <Button variant="outline" size="sm" onClick={() => setLoadVersion(value => value + 1)}>
            {t('common.retry')}
          </Button>
        )}
        {!completed &&
          request?.wallets.map(wallet => (
            <button
              key={wallet.id}
              type="button"
              disabled={busy}
              onClick={() => void resolve(wallet.id)}
              className="flex w-full min-w-0 items-center gap-3 rounded-xl border border-border/60 bg-card px-3 py-2.5 text-left transition-colors hover:border-primary/30 disabled:cursor-wait disabled:opacity-50"
            >
              <WalletIcon wallet={wallet} />
              <span className="min-w-0 flex-1 truncate text-sm font-medium" title={wallet.name}>
                {wallet.name}
              </span>
            </button>
          ))}
        {completed && (
          <p role="status" className="text-sm text-muted">
            {t('dapp.walletChoiceSent')}
          </p>
        )}
      </div>
    </div>
  )
}

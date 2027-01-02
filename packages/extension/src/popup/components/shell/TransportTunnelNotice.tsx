import { Icon } from '@iconify/react'
import { useEffect, useState } from 'react'
import { transportProviders } from '@/config/private-transport'
import {
  IDLE_TRANSPORT_TUNNEL_STATUS,
  TRANSPORT_TUNNEL_STATUS_STORAGE_KEY,
  parseTransportTunnelStatus,
  transportTunnelNotice
} from '@/core/transport/tunnel-status'
import { useTranslation } from '@/i18n'
import { useSettingsStore } from '@/store/settings-store'
import { useLocation, useNavigate } from '../../provider/Router'
import { buildNetworkSettingsOptions } from '@/services/account/chain-settings-options'
import { NETWORK_SETTINGS_PATH, networkDetailsRouteState } from '../../pages/settings/network-route'
import {
  isExtensionPromptOpen,
  isExtensionPromptPath
} from '@/popup/surface/extension-prompt-surface'

const SETTINGS_PATH = '/security-privacy'

export function TransportTunnelNotice() {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const { pathname } = useLocation()
  const [status, setStatus] = useState(IDLE_TRANSPORT_TUNNEL_STATUS)
  const [now, setNow] = useState(() => Date.now())
  const [dismissedFailedAt, setDismissedFailedAt] = useState<number | null>(null)
  const chainEndpointSettings = useSettingsStore(state => state.chainEndpointSettings)

  useEffect(() => {
    let active = true
    let changed = false
    const apply = (value: unknown) => {
      setStatus(parseTransportTunnelStatus(value))
      setNow(Date.now())
    }
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      const change = changes[TRANSPORT_TUNNEL_STATUS_STORAGE_KEY]
      if (area !== 'session' || !change) return
      changed = true
      apply(change.newValue)
    }
    chrome.storage.onChanged.addListener(onChanged)
    void chrome.storage.session.get(TRANSPORT_TUNNEL_STATUS_STORAGE_KEY).then(
      stored => {
        if (active && !changed) apply(stored[TRANSPORT_TUNNEL_STATUS_STORAGE_KEY])
      },
      () => undefined
    )
    return () => {
      active = false
      chrome.storage.onChanged.removeListener(onChanged)
    }
  }, [])

  const { kind, destination, nextChangeAt } = transportTunnelNotice(status, now, dismissedFailedAt)

  useEffect(() => {
    if (nextChangeAt === null) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, nextChangeAt - now) + 50)
    return () => window.clearTimeout(timer)
  }, [nextChangeAt, now])

  const inPrompt = isExtensionPromptPath(pathname) || isExtensionPromptOpen()
  if (!kind || pathname.startsWith('/onboarding') || (inPrompt && pathname !== '/approval'))
    return null

  const values = {
    provider: transportProviders.length === 1 ? transportProviders[0].name : t('transport.network')
  }

  if (kind === 'connecting') {
    return (
      <div
        role="status"
        className="flex shrink-0 items-center justify-center gap-2 bg-wallet-surface px-3 py-1.5 text-xs leading-4 text-wallet-secondary"
      >
        <Icon icon="lucide:loader-2" width={14} height={14} className="shrink-0 animate-spin" />
        <span className="min-w-0 break-words">{t('transport.connecting', values)}</span>
      </div>
    )
  }

  const dismiss = () => setDismissedFailedAt(status.failedAt)
  // The node of a chain the settings list can be switched there; any other destination cannot.
  const network =
    kind === 'unreachable' && destination?.chainId
      ? buildNetworkSettingsOptions(chainEndpointSettings).find(
          option => option.chainId === destination.chainId
        )
      : undefined
  const message = network
    ? t('transport.nodeUnreachable', { ...values, network: network.label })
    : t(kind === 'unreachable' ? 'transport.serviceUnreachable' : 'transport.failed', values)
  const action = network
    ? { label: t('transport.switchNode'), path: NETWORK_SETTINGS_PATH }
    : { label: t('settings.settings'), path: SETTINGS_PATH }
  const showAction = !inPrompt && pathname !== action.path

  return (
    <aside
      role="alert"
      aria-label={t('transport.notice', values)}
      className="flex shrink-0 items-center gap-3 border-b border-warning/25 bg-warning-surface px-3 py-2"
    >
      <Icon icon="lucide:triangle-alert" width={18} height={18} className="shrink-0 text-warning" />
      <p className="min-w-0 flex-1 break-words text-xs leading-4 text-warning">{message}</p>
      {showAction && (
        <button
          type="button"
          className="shrink-0 rounded bg-warning px-2 py-1.5 text-xs font-medium text-warning-foreground"
          onClick={() => {
            if (isExtensionPromptOpen()) return
            dismiss()
            navigate(
              action.path,
              network ? { state: networkDetailsRouteState(network.chainId) } : undefined
            )
          }}
        >
          {action.label}
        </button>
      )}
      <button
        type="button"
        aria-label={t('transport.dismiss', values)}
        className="shrink-0 rounded p-1 text-warning hover:bg-warning/10"
        onClick={dismiss}
      >
        <Icon icon="lucide:x" width={14} height={14} />
      </button>
    </aside>
  )
}

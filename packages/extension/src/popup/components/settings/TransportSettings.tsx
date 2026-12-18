import { Icon } from '@iconify/react'
import { defaultProvider, transportProviders } from '@/config/private-transport'
import { TRANSPORT_ROUTE_GROUPS } from '@/core/transport/protocol'
import { useTranslation } from '@/i18n'
import { InlineError } from '@/popup/components/common/InlineError'
import { Switch } from '@/popup/components/ui/switch'
import { useTransportRoutingPreference } from '@/popup/hooks/useTransportRoutingPreference'
import { TransportBroadcastHelp } from './TransportBroadcastHelp'

export function TransportSettings() {
  const { t } = useTranslation()
  const {
    routing,
    provider,
    selectProvider,
    disabled,
    toggleDisabled,
    toggle,
    loadError,
    load,
    loading
  } = useTransportRoutingPreference()
  if (!defaultProvider) return null

  const defaultProviderId = defaultProvider.id
  const name = provider?.name ?? t('transport.network')
  const label = t('transport.broadcastLabel', { provider: name })
  const multiple = transportProviders.length > 1
  const enabled = routing?.enabled ?? false
  return (
    <section
      aria-label={label}
      className="mb-3 overflow-hidden rounded-lg border border-white/10 bg-card"
    >
      <div className="flex items-center gap-2 p-4">
        <label htmlFor="transport-broadcast" className="min-w-0 cursor-pointer break-words text-sm">
          {label}
        </label>
        <TransportBroadcastHelp provider={name} />
        <button
          id="transport-broadcast"
          type="button"
          role="switch"
          aria-checked={enabled}
          disabled={toggleDisabled}
          onClick={() => void toggle()}
          className="ml-auto shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
        >
          <Switch checked={enabled} />
        </button>
      </div>
      {routing && !provider && (
        <InlineError
          message={t('transport.unavailable')}
          onRetry={multiple ? undefined : () => void selectProvider(defaultProviderId)}
          retryLabel={t('transport.useProvider', { provider: defaultProvider.name })}
          retrying={disabled}
          className="px-4 pb-4"
        />
      )}
      {multiple && routing && (
        <div className="relative mx-4 mb-4">
          <select
            aria-label={t('transport.provider')}
            value={provider?.id ?? ''}
            disabled={disabled}
            onChange={event => void selectProvider(event.currentTarget.value)}
            className="wallet-interactive w-full appearance-none rounded-lg border border-white/10 bg-card py-3 pl-3 pr-10 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
          >
            {!provider && (
              <option value="" disabled>
                {t('transport.chooseProvider')}
              </option>
            )}
            {transportProviders.map(option => (
              <option key={option.id} value={option.id}>
                {option.name}
              </option>
            ))}
          </select>
          <Icon
            icon="lucide:chevron-down"
            aria-hidden="true"
            className="pointer-events-none absolute right-4 top-1/2 size-4 -translate-y-1/2 text-muted"
          />
        </div>
      )}
      {routing?.enabled && provider && (
        <ul className="divide-y divide-white/10 border-t border-white/10 px-4">
          {TRANSPORT_ROUTE_GROUPS.map(group => (
            <li key={group}>
              <button
                type="button"
                role="switch"
                aria-checked={routing.groups[group]}
                disabled={disabled}
                onClick={() => void toggle(group)}
                className="flex w-full items-center justify-between gap-3 py-3 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
              >
                {t(`transport.${group}`)}
                <Switch checked={routing.groups[group]} size="sm" />
              </button>
            </li>
          ))}
        </ul>
      )}
      {loadError && (
        <InlineError
          message={t('transport.loadFailed')}
          onRetry={() => void load()}
          retryLabel={t('common.retry')}
          retrying={loading}
          className="px-4 pb-4"
        />
      )}
    </section>
  )
}

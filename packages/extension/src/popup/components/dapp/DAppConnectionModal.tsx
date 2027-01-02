import { useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { Button } from '../ui/button'
import { ListSkeleton } from '../ui/skeleton'
import { useWalletStore } from '@/store/wallet-store'
import { useSettingsStore } from '@/store/settings-store'
import { ChainIcon } from '../common/ChainIcon'
import { InlineError } from '../common/InlineError'
import { ShieldedBalanceSwitch } from './ShieldedBalanceSwitch'
import { useDAppConnection } from '@/popup/hooks/useDAppConnection'
import { useDialog } from '@/popup/hooks/useDialog'
import {
  presentDAppPermissions,
  presentShieldedBalanceChoice
} from '@/popup/services/dapp-connection-presentation'
import { dappSiteLabel } from '@/popup/services/dapp-site'
import { cn } from '@/lib/utils'
import { toast } from '@/store/toast-store'

export function DAppConnectionModal() {
  const { t } = useTranslation()
  const {
    connectedDApps,
    loading,
    connectionError,
    refreshConnectedDApps,
    disconnectDApp,
    setShieldedBalanceShared
  } = useDAppConnection()
  const { confirm } = useDialog()
  const [disconnecting, setDisconnecting] = useState<string | null>(null)
  const [expanded, setExpanded] = useState<string | null>(null)
  const [savingChoice, setSavingChoice] = useState(false)
  const networkMode = useWalletStore(state => state.currentNetwork)
  const endpointSettings = useSettingsStore(state => state.chainEndpointSettings)

  const handleDisconnect = async (origin: string | null) => {
    if (disconnecting !== null) return
    const origins = origin === null ? connectedDApps.map(dapp => dapp.origin) : [origin]
    if (origins.length === 0) return
    setDisconnecting(origin ?? 'all')
    try {
      if (
        origin === null &&
        !(await confirm({
          title: t('dapp.disconnectAllTitle'),
          message: t('dapp.disconnectAllMessage'),
          confirmText: t('dapp.disconnectAll'),
          variant: 'danger'
        }))
      ) {
        return
      }
      for (const currentOrigin of origins) await disconnectDApp(currentOrigin)
    } catch {
      toast.error(t('dapp.disconnectFailed'))
    } finally {
      setDisconnecting(null)
    }
  }

  const handleShieldedBalanceChange = async (origin: string, shared: boolean) => {
    setSavingChoice(true)
    try {
      await setShieldedBalanceShared(origin, shared)
    } catch {
      toast.error(t('dapp.shieldedBalanceChoiceFailed'))
    } finally {
      setSavingChoice(false)
    }
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pt-1">
        {loading && connectedDApps.length === 0 ? (
          <ListSkeleton rows={3} label={t('dapp.loadingConnections')} />
        ) : connectionError && connectedDApps.length === 0 ? (
          <div className="px-4 py-12">
            <InlineError
              message={t('dapp.loadConnectionsFailed')}
              onRetry={() => void refreshConnectedDApps()}
            />
          </div>
        ) : connectedDApps.length === 0 ? (
          <div className="py-16 text-center text-sm text-muted">{t('dapp.noConnections')}</div>
        ) : (
          <>
            {connectionError && !loading && (
              <div className="px-4 py-3">
                <InlineError
                  message={t('dapp.staleConnections')}
                  tone="muted"
                  onRetry={() => void refreshConnectedDApps()}
                />
              </div>
            )}
            {connectedDApps.map(dapp => {
              const { site } = dapp
              const name = site.embeddingHost ? dappSiteLabel(site, t) : dapp.name
              const isExpanded = expanded === dapp.origin
              const permissions = presentDAppPermissions(dapp, {
                network: networkMode,
                endpointSettings
              })
              const shieldedBalanceShared = presentShieldedBalanceChoice(dapp)
              return (
                <div key={dapp.origin}>
                  <div className="flex min-h-[68px] items-center gap-3 px-4 py-2">
                    <div className="flex min-w-0 flex-1 items-center gap-[9px]">
                      <img
                        src={dapp.favicon || 'icons/icon128.png'}
                        alt=""
                        crossOrigin="anonymous"
                        className="size-9 shrink-0 rounded-lg"
                        onError={event => {
                          event.currentTarget.src = 'icons/icon128.png'
                        }}
                      />
                      <span className="min-w-0">
                        <span
                          className={cn(
                            'block text-base font-medium',
                            site.embeddingHost ? 'wrap-anywhere' : 'truncate'
                          )}
                        >
                          {site.embeddingHost ? site.domain : dapp.name}
                        </span>
                        <span className="block wrap-anywhere text-xs text-muted">
                          {site.embeddingHost
                            ? t('dapp.embeddedBy', { host: site.embeddingHost })
                            : site.domain}
                        </span>
                      </span>
                    </div>
                    <button
                      type="button"
                      aria-label={t('dapp.disconnect', { name })}
                      title={t('dapp.disconnect', { name })}
                      onClick={() => void handleDisconnect(dapp.origin)}
                      disabled={disconnecting !== null}
                      className="wallet-interactive flex size-[30px] shrink-0 items-center justify-center rounded-lg bg-wallet-surface text-danger enabled:hover:bg-wallet-selected enabled:active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2 disabled:opacity-50"
                    >
                      <Icon
                        icon={
                          disconnecting === dapp.origin ? 'lucide:loader-circle' : 'lucide:unplug'
                        }
                        width={16}
                        height={16}
                        className={disconnecting === dapp.origin ? 'animate-spin' : undefined}
                      />
                    </button>
                    <button
                      type="button"
                      aria-label={t('dapp.viewPermissions', { name })}
                      aria-expanded={isExpanded}
                      title={t(isExpanded ? 'dapp.hidePermissions' : 'dapp.showPermissions')}
                      onClick={() => setExpanded(isExpanded ? null : dapp.origin)}
                      className="wallet-interactive flex size-[30px] shrink-0 items-center justify-center rounded-lg bg-wallet-surface text-muted hover:bg-wallet-selected hover:text-foreground active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
                    >
                      <Icon
                        icon={isExpanded ? 'lucide:chevron-down' : 'lucide:chevron-right'}
                        width={16}
                        height={16}
                      />
                    </button>
                  </div>
                  {isExpanded && (
                    <div
                      className="flex flex-wrap gap-2 px-4 pb-3 pl-[61px]"
                      aria-label={t('dapp.authorizedNetworks')}
                    >
                      {permissions.map(permission => (
                        <span
                          key={permission.chainId}
                          className="inline-flex items-center gap-1.5 rounded-lg bg-wallet-surface px-2 py-1 text-xs text-wallet-secondary"
                        >
                          <ChainIcon
                            chain={permission.iconChain}
                            width={14}
                            height={14}
                            showTooltip={false}
                          />
                          {permission.label}
                          {permission.accountCount > 1 && <span>· {permission.accountCount}</span>}
                        </span>
                      ))}
                    </div>
                  )}
                  {isExpanded && shieldedBalanceShared !== null && (
                    <div className="px-4 pb-3 pl-[61px]">
                      <ShieldedBalanceSwitch
                        checked={shieldedBalanceShared}
                        disabled={savingChoice || disconnecting !== null}
                        onChange={shared => void handleShieldedBalanceChange(dapp.origin, shared)}
                      />
                    </div>
                  )}
                </div>
              )
            })}
          </>
        )}
      </div>
      <div className="page-footer">
        <Button
          variant="ghost"
          className="h-[45px] w-full rounded-[10px] border border-white/6 bg-white/5 text-base font-medium"
          onClick={() => void handleDisconnect(null)}
          disabled={
            loading || connectionError || connectedDApps.length === 0 || disconnecting !== null
          }
          isLoading={disconnecting === 'all'}
        >
          {t('dapp.disconnectAll')}
        </Button>
      </div>
    </div>
  )
}

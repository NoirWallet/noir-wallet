import { useEffect, useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { resolveSolanaFeatureRuntimePolicy } from '@/core/chains/feature-runtime-policy'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useNavigate } from '@/popup/provider/Router'
import type { Network } from '@/types'
import { PageHeader } from '../../components/common/PageHeader'
import { Switch } from '../../components/ui/switch'
import { useDialog } from '../../hooks/useDialog'
import { networkModeClient } from '../../services/network-mode-client'

// Task funding draws on Shield, which exists only on Mainnet, for recovery-phrase accounts.
const taskFundingAvailable =
  DEFAULT_NETWORK === 'mainnet' &&
  resolveSolanaFeatureRuntimePolicy(__ENABLED_CHAIN_FEATURE_FLAGS__).newOperationsEnabled

export function DeveloperSettings() {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const { activeAccount } = useActiveAccountNetworks()
  const { confirm, alert } = useDialog()
  const [networkMode, setNetworkMode] = useState<Network>(DEFAULT_NETWORK)
  const [switching, setSwitching] = useState(false)

  useEffect(() => {
    void networkModeClient
      .read()
      .then(result => setNetworkMode(result.networkMode))
      .catch(() => {})
  }, [])

  const handleToggle = async () => {
    if (switching) return
    const target: Network = networkMode === 'mainnet' ? 'testnet' : 'mainnet'
    const accepted = await confirm({
      title: t(target === 'testnet' ? 'settings.enableTestnet' : 'settings.returnToMainnet'),
      message: t(
        target === 'testnet'
          ? 'settings.enableTestnetDescription'
          : 'settings.returnToMainnetDescription'
      ),
      cancelText: t('common.cancel'),
      confirmText: t(
        target === 'testnet' ? 'settings.enableAndRestart' : 'settings.switchAndRestart'
      )
    })
    if (!accepted) return

    setSwitching(true)
    try {
      await networkModeClient.switch(target)
      setNetworkMode(target)
    } catch (error) {
      setSwitching(false)
      await alert({
        title: t('settings.networkSwitchUnavailable'),
        message: error instanceof Error ? error.message : t('settings.networkSwitchFailed')
      })
    }
  }

  return (
    <div className="page-container">
      <PageHeader title={t('settings.developerSettings')} showBack backDisabled={switching} />

      <div className="page-content space-y-4">
        <button
          type="button"
          role="switch"
          aria-checked={networkMode === 'testnet'}
          disabled={switching}
          onClick={handleToggle}
          className="flex w-full items-center justify-between rounded-xl border border-white/10 bg-card p-4 text-left transition-colors hover:bg-white/5 disabled:cursor-wait disabled:opacity-70"
        >
          <div className="min-w-0 pr-4">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium text-foreground">
                {t('settings.testnetMode')}
              </span>
              {networkMode === 'testnet' && (
                <span className="rounded-full bg-warning-surface px-2 py-0.5 text-[10px] font-medium text-warning">
                  {t('settings.active')}
                </span>
              )}
            </div>
            <p className="mt-1 text-xs leading-5 text-warning">
              {t('settings.testnetDescription')}
            </p>
          </div>
          {switching ? (
            <Icon
              icon="lucide:loader-2"
              className="shrink-0 animate-spin text-primary"
              width={22}
            />
          ) : (
            <Switch checked={networkMode === 'testnet'} />
          )}
        </button>

        {taskFundingAvailable && activeAccount?.walletSource.kind === 'software' && (
          <button
            type="button"
            onClick={() => navigate('/task-funding')}
            className="flex w-full items-center justify-between gap-3 rounded-xl border border-white/10 bg-card p-4 text-left transition-colors hover:bg-white/5"
          >
            <div className="min-w-0">
              <span className="text-sm font-medium text-foreground">
                {t('settings.taskFunding')}
              </span>
              <p className="mt-1 text-xs leading-5 text-muted">
                {t('settings.taskFundingDescription')}
              </p>
            </div>
            <Icon icon="lucide:chevron-right" width={18} className="shrink-0 text-muted" />
          </button>
        )}

        <div className="rounded-xl border border-warning/20 bg-warning-surface p-4">
          <div className="flex gap-3">
            <Icon
              icon="lucide:triangle-alert"
              className="mt-0.5 shrink-0 text-warning"
              width={18}
            />
            <p className="text-xs leading-5 text-warning">{t('settings.networkSwitchWarning')}</p>
          </div>
        </div>
      </div>
    </div>
  )
}

import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { defaultProvider } from '@/config/private-transport'
import { supportsZcashBirthdayBackup } from '@/core/wallet/account-network-selection'
import { getResponseErrorMessage, presentError } from '@/lib/errors'
import { useCallback, useEffect, useRef, useState } from 'react'
import { PageHeader } from '../../components/common/PageHeader'
import { InlineError } from '../../components/common/InlineError'
import { useNavigate } from '../../provider/Router'
import { Switch } from '@/popup/components/ui/switch'
import { TransportSettings } from '@/popup/components/settings/TransportSettings'
import { ZcashBirthdayBackupSetting } from '@/popup/components/zcash/ZcashBirthdayBackupSetting'
import { ZcashBroadcastHelp } from '@/popup/components/zcash/ZcashBroadcastHelp'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { toast } from '@/store/toast-store'
import { SETTINGS_STORAGE_KEY } from '@/infrastructure/persistence/wallet-settings-storage'
import { sendZeroIndexerNodeMessage } from '@/services/chains/zcash/zero-indexer-node-client'
import { selectedZeroIndexerNodeLabel } from '@/services/chains/zcash/zero-indexer-node-model'
import {
  parseZeroIndexerEnabled,
  ZERO_INDEXER_NODES_STORAGE_KEY,
  ZERO_INDEXER_REGISTRY_CACHE_KEY,
  ZERO_INDEXER_RUNTIME_STORAGE_KEY
} from '@/infrastructure/chains/zero-indexer-preferences'

export function SecurityPrivacy() {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const { activeAccount } = useActiveAccountNetworks()
  const [zeroIndexerEnabled, setZeroIndexerEnabled] = useState(false)
  const [zeroIndexerLoaded, setZeroIndexerLoaded] = useState(false)
  const [zeroIndexerLoading, setZeroIndexerLoading] = useState(false)
  const [zeroIndexerLoadError, setZeroIndexerLoadError] = useState(false)
  const [zeroIndexerSaving, setZeroIndexerSaving] = useState(false)
  const [broadcastNode, setBroadcastNode] = useState<string | null>(null)
  const enabledRevision = useRef(0)
  const enabledLoadRevision = useRef(0)

  const loadZeroIndexerEnabled = useCallback(async () => {
    const requestRevision = ++enabledLoadRevision.current
    const initialRevision = enabledRevision.current
    setZeroIndexerLoading(true)
    setZeroIndexerLoadError(false)
    try {
      const response = await chrome.runtime.sendMessage({ type: 'GET_ZERO_INDEXER_ENABLED' })
      if (requestRevision !== enabledLoadRevision.current) return
      if (!response?.success || typeof response.enabled !== 'boolean') {
        throw new Error('Could not load private broadcast preference')
      }
      if (enabledRevision.current === initialRevision) setZeroIndexerEnabled(response.enabled)
      setZeroIndexerLoaded(true)
    } catch {
      if (requestRevision === enabledLoadRevision.current) setZeroIndexerLoadError(true)
    } finally {
      if (requestRevision === enabledLoadRevision.current) setZeroIndexerLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    let nodeRevision = 0
    const loadNode = async () => {
      const revision = ++nodeRevision
      try {
        const { status } = await sendZeroIndexerNodeMessage({
          type: 'GET_ZERO_INDEXER_NODE_STATUS'
        })
        if (active && revision === nodeRevision)
          setBroadcastNode(status.mode === 'auto' ? null : selectedZeroIndexerNodeLabel(status))
      } catch {
        // The node page provides retry and error feedback.
      }
    }
    const onChanged = (changes: Record<string, chrome.storage.StorageChange>, area: string) => {
      if (area === 'local' && changes[SETTINGS_STORAGE_KEY]) {
        enabledRevision.current += 1
        enabledLoadRevision.current += 1
        setZeroIndexerEnabled(parseZeroIndexerEnabled(changes[SETTINGS_STORAGE_KEY].newValue))
        setZeroIndexerLoaded(true)
        setZeroIndexerLoading(false)
        setZeroIndexerLoadError(false)
      }
      if (
        (area === 'local' &&
          (changes[ZERO_INDEXER_NODES_STORAGE_KEY] ||
            changes[ZERO_INDEXER_REGISTRY_CACHE_KEY] ||
            changes[ZERO_INDEXER_RUNTIME_STORAGE_KEY])) ||
        (area === 'session' && changes[ZERO_INDEXER_RUNTIME_STORAGE_KEY])
      )
        void loadNode()
    }
    chrome.storage.onChanged.addListener(onChanged)
    void loadZeroIndexerEnabled()
    void loadNode()
    return () => {
      active = false
      enabledLoadRevision.current += 1
      chrome.storage.onChanged.removeListener(onChanged)
    }
  }, [loadZeroIndexerEnabled])

  const handleZeroIndexerToggle = async () => {
    if (!zeroIndexerLoaded || zeroIndexerSaving) return
    const revision = enabledRevision.current
    setZeroIndexerSaving(true)
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'SET_ZERO_INDEXER_ENABLED',
        enabled: !zeroIndexerEnabled
      })
      if (!response?.success || typeof response.enabled !== 'boolean') {
        throw new Error(getResponseErrorMessage(response) || t('settings.broadcastUpdateFailed'))
      }
      if (enabledRevision.current === revision) setZeroIndexerEnabled(response.enabled)
      if (response.warning) toast.info(t('networks.savedReconnect'))
    } catch (error) {
      toast.error(presentError(error, t, t('settings.broadcastUpdateFailed')))
    } finally {
      setZeroIndexerSaving(false)
    }
  }

  return (
    <div className="page-container">
      <PageHeader title={t('settings.securityPrivacy')} showBack />

      <div className="page-content space-y-5">
        <div>
          <p className="text-xs text-muted mb-2 px-1">{t('settings.security')}</p>
          <button
            onClick={() => navigate('/change-password')}
            className="w-full p-4 bg-card rounded-xl hover:bg-white/5 transition-colors cursor-pointer"
          >
            <div className="flex items-center justify-between">
              <span className="text-sm">{t('settings.changePassword')}</span>
              <Icon icon="lucide:chevron-right" width={16} height={16} className="text-muted" />
            </div>
          </button>
        </div>

        <div>
          <p className="text-xs text-muted mb-2 px-1">{t('settings.privacy')}</p>
          <section
            aria-label={t('settings.broadcastSettings')}
            className="mb-3 overflow-hidden rounded-lg border border-white/10 bg-card"
          >
            <div className="flex items-center gap-2 p-4">
              <label htmlFor="zcash-private-broadcast" className="min-w-0 cursor-pointer text-sm">
                {t('settings.privateBroadcast')}
              </label>
              <ZcashBroadcastHelp />
              <button
                id="zcash-private-broadcast"
                type="button"
                role="switch"
                aria-checked={zeroIndexerEnabled}
                aria-label={t('settings.privateBroadcast')}
                disabled={!zeroIndexerLoaded || zeroIndexerLoading || zeroIndexerSaving}
                onClick={() => void handleZeroIndexerToggle()}
                className="ml-auto shrink-0 rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
              >
                <Switch checked={zeroIndexerEnabled} />
              </button>
            </div>
            <div className="border-t border-white/10">
              <button
                type="button"
                onClick={() => navigate('/zero-indexer-nodes')}
                className="flex w-full min-w-0 items-center justify-between gap-3 px-4 py-3 text-left transition-colors hover:bg-white/5"
              >
                <span className="text-sm">{t('settings.zeroIndexerNodes')}</span>
                <span className="flex min-w-0 items-center gap-2 text-xs text-muted">
                  <span className="max-w-28 truncate">{broadcastNode ?? t('networks.auto')}</span>
                  <Icon icon="lucide:chevron-right" className="size-4 shrink-0" />
                </span>
              </button>
            </div>
          </section>
          {zeroIndexerLoadError && (
            <InlineError
              message={t('settings.broadcastLoadFailed')}
              retryLabel={t('common.retry')}
              onRetry={() => void loadZeroIndexerEnabled()}
              retrying={zeroIndexerLoading}
              className="mb-3"
            />
          )}
          {activeAccount?.active && supportsZcashBirthdayBackup(activeAccount) && (
            <div className="mb-3 rounded-lg border border-white/10 bg-card px-4 py-2">
              <ZcashBirthdayBackupSetting
                key={JSON.stringify([activeAccount.walletId, activeAccount.accountId])}
                walletId={activeAccount.walletId}
                accountId={activeAccount.accountId}
              />
            </div>
          )}
          {defaultProvider && <TransportSettings />}
          <a
            href="https://docs.zknoir.com/privacy-policy/"
            target="_blank"
            rel="noreferrer"
            className="inline-block px-1 text-xs text-muted underline underline-offset-2 hover:text-foreground"
          >
            {t('settings.privacyPolicy')}
          </a>
        </div>
      </div>
    </div>
  )
}

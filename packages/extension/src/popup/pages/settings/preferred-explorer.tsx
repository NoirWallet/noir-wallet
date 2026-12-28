import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import {
  type ChainEndpointSettings,
  type CustomChainExplorer
} from '@/core/chains/chain-endpoint-settings'
import { useSettingsStore } from '@/store/settings-store'
import { toast } from '@/store/toast-store'
import { EndpointOption } from '../../components/settings/EndpointOption'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../components/ui/dialog'
import { chainEndpointSettingsClient } from '@/services/account/chain-endpoint-settings-client'
import { buildExplorerChainOptions } from '@/services/account/chain-settings-options'
import { subscribeRpcRegistry } from '@/infrastructure/chains/rpc-endpoints'
import { getZcashRegistryChain } from '@/infrastructure/chains/rpc-registry-client'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import {
  buildCustomExplorer,
  buildExplorerSelectionSettings,
  getExplorerSelection,
  isDefaultExplorer
} from '@/services/account/explorer-settings-model'
import { isSameExplorer } from '@/lib/block-explorer-preferences'

export function PreferredExplorer({ chainId }: { readonly chainId: string }) {
  const { t } = useTranslation()
  const persistedSettings = useSettingsStore(state => state.chainEndpointSettings)
  const isLoaded = useSettingsStore(state => state.isLoaded)
  const setSettings = useSettingsStore(state => state.setChainEndpointSettings)
  const loadSettings = useSettingsStore(state => state.loadSettings)
  const [currentSettings, setCurrentSettings] = useState<ChainEndpointSettings | null>(null)
  const settings = currentSettings ?? persistedSettings
  const [editorOpen, setEditorOpen] = useState(false)
  const [customEditing, setCustomEditing] = useState(false)
  const [name, setName] = useState('')
  const [url, setUrl] = useState('')
  const [transactionPath, setTransactionPath] = useState('tx')
  const [saving, setSaving] = useState(false)
  const [opening, setOpening] = useState(false)
  const operation = useRef(0)
  const busy = useRef(false)
  useSyncExternalStore(subscribeRpcRegistry, () => getZcashRegistryChain(DEFAULT_NETWORK))
  const option = buildExplorerChainOptions(settings).find(item => item.chainId === chainId)
  const editing = editorOpen && option ? option : null
  const effective = option && getExplorerSelection(settings, option)
  const effectiveExplorer = option
    ? (effective?.selected ?? effective?.presets.find(preset => isDefaultExplorer(option, preset)))
    : undefined
  const { presets, selected, custom } = editing
    ? getExplorerSelection(settings, editing)
    : { presets: [], selected: undefined, custom: undefined }

  useEffect(() => {
    loadSettings().catch(() => {})
    return () => {
      operation.current += 1
    }
  }, [loadSettings])

  useEffect(() => {
    operation.current += 1
    busy.current = false
    setCurrentSettings(null)
    setEditorOpen(false)
    setCustomEditing(false)
    setOpening(false)
    setSaving(false)
  }, [chainId])

  const openEditor = async () => {
    if (busy.current) return
    busy.current = true
    const request = ++operation.current
    setOpening(true)
    try {
      const current = await chainEndpointSettingsClient.read()
      if (request !== operation.current) return
      setCurrentSettings(current)
      setEditorOpen(true)
      setCustomEditing(false)
    } catch (error) {
      if (request === operation.current) {
        toast.error(
          t('networks.explorerUnavailable'),
          error instanceof Error ? error.message : t('networks.pleaseRetry')
        )
      }
    } finally {
      if (request === operation.current) {
        setOpening(false)
        busy.current = false
      }
    }
  }

  const openCustomEditor = () => {
    if (!editing) return
    setName(custom?.label ?? '')
    setUrl(custom?.baseUrl ?? '')
    setTransactionPath(custom?.transactionPath ?? editing.defaultTransactionPath)
    setCustomEditing(true)
  }

  const apply = async (explorer: CustomChainExplorer) => {
    if (!editing || busy.current) return
    busy.current = true
    const request = ++operation.current
    setSaving(true)
    try {
      const current = await chainEndpointSettingsClient.read()
      if (request !== operation.current) return
      const next = buildExplorerSelectionSettings(current, editing, explorer)
      const saved = await chainEndpointSettingsClient.apply(next, current)
      if (request !== operation.current) return
      setCurrentSettings(saved)
      setSettings(saved)
      toast.success(t('networks.explorerUpdated'))
      setEditorOpen(false)
    } catch (error) {
      if (request === operation.current) {
        toast.error(
          t('networks.explorerFailed'),
          error instanceof Error ? error.message : t('networks.checkExplorer')
        )
      }
    } finally {
      if (request === operation.current) {
        setSaving(false)
        busy.current = false
      }
    }
  }

  return (
    <>
      {option && (
        <button
          type="button"
          aria-label={t('networks.explorer')}
          disabled={!isLoaded || opening || saving}
          onClick={() => void openEditor()}
          className="flex w-full min-w-0 items-center gap-3 rounded-lg border border-border/60 bg-card px-3 py-3 text-left transition-colors hover:border-primary/30 disabled:opacity-50"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">{t('networks.explorer')}</span>
            <span className="block truncate text-xs text-muted">
              {!isLoaded
                ? t('common.loading')
                : (effectiveExplorer?.label ?? t('networks.notConfigured'))}
              {isLoaded &&
                effectiveExplorer?.baseUrl &&
                ` · ${effectiveExplorer.baseUrl.replace(/^https?:\/\//, '')}`}
            </span>
          </span>
          <Icon icon="lucide:chevron-right" className="size-4 shrink-0 text-muted" />
        </button>
      )}

      <Dialog
        open={editing !== null}
        onOpenChange={open => !open && !saving && setEditorOpen(false)}
      >
        <DialogContent
          position="bottom"
          scroll="body"
          className="gap-3 p-5"
          aria-describedby={undefined}
        >
          <DialogHeader className="shrink-0">
            <DialogTitle>
              {customEditing
                ? t('networks.customExplorer')
                : t('networks.namedExplorer', { name: editing?.label ?? '' })}
            </DialogTitle>
          </DialogHeader>
          <div className="min-h-0 space-y-4 overflow-y-auto">
            {customEditing ? (
              <div className="space-y-3">
                <Input
                  aria-label={t('networks.customExplorerName')}
                  value={name}
                  maxLength={64}
                  disabled={saving}
                  onChange={event => setName(event.target.value)}
                  placeholder={t('networks.nameOptional')}
                  className="h-11 rounded-lg"
                />
                <Input
                  aria-label={t('networks.namedExplorerUrl', { name: editing?.label ?? '' })}
                  type="url"
                  value={url}
                  disabled={saving}
                  onChange={event => setUrl(event.target.value)}
                  placeholder="https://explorer.example"
                  className="h-11 rounded-lg font-mono text-xs"
                />
                <label className="block space-y-1.5 text-xs text-muted">
                  <span>{t('networks.transactionPath')}</span>
                  <Input
                    aria-label={t('networks.transactionPath')}
                    value={transactionPath}
                    disabled={saving}
                    onChange={event => setTransactionPath(event.target.value)}
                    placeholder="tx"
                    className="h-11 rounded-lg font-mono text-xs"
                  />
                </label>
              </div>
            ) : (
              <>
                <div className="space-y-2" aria-label={t('networks.explorerPresets')}>
                  {presets.map(preset => (
                    <EndpointOption
                      key={`${preset.baseUrl}/${preset.transactionPath}`}
                      label={preset.label}
                      url={preset.baseUrl}
                      ariaLabel={t('networks.useExplorer', { name: preset.label })}
                      selected={
                        selected
                          ? isSameExplorer(selected, preset)
                          : isDefaultExplorer(editing!, preset)
                      }
                      disabled={saving}
                      onClick={() => void apply(preset)}
                    />
                  ))}
                </div>
                <section className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h3 className="text-sm font-medium">{t('networks.customExplorer')}</h3>
                    <Button
                      variant="outline"
                      className="h-8 gap-1.5 px-2.5 text-xs"
                      disabled={saving}
                      onClick={openCustomEditor}
                    >
                      <Icon icon={custom ? 'lucide:pencil' : 'lucide:plus'} className="size-3.5" />
                      {t(custom ? 'common.edit' : 'common.add')}
                    </Button>
                  </div>
                  {custom && (
                    <EndpointOption
                      label={custom.label}
                      url={custom.baseUrl}
                      selected
                      ariaLabel={t('networks.useExplorer', { name: custom.label })}
                      disabled={saving}
                      onClick={() => void apply(custom)}
                    />
                  )}
                </section>
              </>
            )}
          </div>
          {customEditing && (
            <DialogFooter>
              <Button variant="outline" disabled={saving} onClick={() => setCustomEditing(false)}>
                {t('common.cancel')}
              </Button>
              <Button
                isLoading={saving}
                disabled={!url.trim() || !transactionPath.trim()}
                onClick={() =>
                  editing && void apply(buildCustomExplorer(editing, name, url, transactionPath))
                }
              >
                {t('networks.saveExplorer')}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>
    </>
  )
}

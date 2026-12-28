import { useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import {
  ensureRpcEndpointPreferencesLoaded,
  getRpcEndpointGroups,
  refreshRpcEndpointRegistry
} from '@/infrastructure/chains/rpc-endpoints'
import {
  type RpcEndpointChain,
  type RpcEndpointGroup,
  type RpcEndpointOption
} from '@/config/rpc-endpoints'
import {
  findChainEndpointOverride,
  withoutSavedChainRpcEndpoint,
  type ChainEndpointSettings,
  type CustomChainRpcEndpoint
} from '@/core/chains/chain-endpoint-settings'
import { getZcashChainId } from '@/core/chains/registry'
import { useSettingsStore } from '@/store/settings-store'
import { toast } from '@/store/toast-store'
import { EndpointOption } from '../../components/settings/EndpointOption'
import { EndpointLatencyBadge as PingBadge } from '../../components/settings/EndpointStatus'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '../../components/ui/dialog'
import { chainEndpointSettingsClient } from '@/services/account/chain-endpoint-settings-client'
import { cn } from '@/lib/utils'
import {
  buildRpcChainOptions,
  buildZcashRpcChainOption,
  type RpcChainOption
} from '@/services/account/chain-settings-options'
import {
  buildRpcSelectionSettings,
  getRpcAutoFirstEndpoint,
  getSavedRpcEndpoints,
  isSameRpcUrl
} from '@/services/account/rpc-endpoint-model'
import {
  buildRpcProbeTargets,
  probeRpcTargets,
  rpcProbeKey
} from '@/services/account/rpc-endpoint-probe'

type PingResult =
  | { readonly status: 'pending' }
  | { readonly status: 'ok'; readonly latencyMs: number }
  | { readonly status: 'unreachable' }

function pingKey(chain: RpcEndpointChain, optionId: string): string {
  return `${chain}:${optionId}`
}

function CustomRpcSection({
  endpoints,
  selectedUrl,
  option,
  pings,
  disabled,
  onAdd,
  onSelect,
  onRemove
}: {
  readonly endpoints: readonly CustomChainRpcEndpoint[]
  readonly selectedUrl?: string
  readonly option: RpcChainOption
  readonly pings: Record<string, PingResult>
  readonly disabled: boolean
  readonly onAdd: () => void
  readonly onSelect: (rpc: CustomChainRpcEndpoint) => void
  readonly onRemove: (rpc: CustomChainRpcEndpoint) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">{t('networks.customRpc')}</h3>
        <Button size="sm" variant="outline" className="h-8" disabled={disabled} onClick={onAdd}>
          <Icon icon="lucide:plus" className="size-4" /> {t('common.add')}
        </Button>
      </div>
      {endpoints.map(rpc => (
        <div key={rpc.url} className="flex min-w-0 items-center border-b border-border/60">
          <button
            type="button"
            aria-label={t('networks.useRpc', { name: rpc.label })}
            aria-pressed={selectedUrl !== undefined && isSameRpcUrl(selectedUrl, rpc.url)}
            disabled={disabled}
            onClick={() => onSelect(rpc)}
            className="flex min-w-0 flex-1 items-center gap-3 py-3 text-left"
          >
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm">{rpc.label}</span>
              <span className="block truncate font-mono text-[11px] text-muted">
                {rpc.url.replace(/^https?:\/\//, '')}
              </span>
            </span>
            <PingBadge result={pings[rpcProbeKey({ option, url: rpc.url })]} />
            {selectedUrl !== undefined && isSameRpcUrl(selectedUrl, rpc.url) && (
              <Icon icon="lucide:check" className="size-4 shrink-0 text-primary" />
            )}
          </button>
          <button
            type="button"
            title={t('networks.removeNamed', { name: rpc.label })}
            aria-label={t('networks.removeNamed', { name: rpc.label })}
            disabled={disabled}
            onClick={() => onRemove(rpc)}
            className="flex size-9 shrink-0 items-center justify-center rounded-lg text-muted hover:text-danger"
          >
            <Icon icon="lucide:trash-2" className="size-4" />
          </button>
        </div>
      ))}
      {endpoints.length === 0 && (
        <p className="text-xs text-muted">{t('networks.noCustomEndpoints')}</p>
      )}
    </div>
  )
}

export function RpcEndpoint({ chainId }: { readonly chainId: string }) {
  const { t } = useTranslation()
  const persistedSettings = useSettingsStore(state => state.chainEndpointSettings)
  const isLoaded = useSettingsStore(state => state.isLoaded)
  const setSettings = useSettingsStore(state => state.setChainEndpointSettings)
  const loadSettings = useSettingsStore(state => state.loadSettings)
  // Keep background results local so delayed store rehydration cannot replace the editor snapshot.
  const [currentSettings, setCurrentSettings] = useState<ChainEndpointSettings | null>(null)
  const settings = currentSettings ?? persistedSettings
  const [editing, setEditing] = useState<RpcChainOption | null>(null)
  const [url, setUrl] = useState('')
  const [customName, setCustomName] = useState('')
  const [adding, setAdding] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<{
    readonly chainId: string
    readonly rpc: CustomChainRpcEndpoint
  } | null>(null)
  const [saving, setSaving] = useState(false)
  const [displayedRpcEndpointGroups, setDisplayedRpcEndpointGroups] =
    useState<readonly RpcEndpointGroup[]>(getRpcEndpointGroups())
  const [editingRegistryChain, setEditingRegistryChain] = useState<RpcEndpointChain | null>(null)
  const [pings, setPings] = useState<Record<string, PingResult>>({})
  const [applyingKey, setApplyingKey] = useState<string | null>(null)
  const [openingChainId, setOpeningChainId] = useState<string | null>(null)
  const [registryVersion, setRegistryVersion] = useState(0)
  const settingsOperation = useRef(0)
  const isZcash = chainId === getZcashChainId(DEFAULT_NETWORK)

  useEffect(() => {
    loadSettings().catch(() => {})
    let active = true
    ensureRpcEndpointPreferencesLoaded()
      .then(preferences => {
        if (!active) return preferences
        useSettingsStore.setState({ rpcEndpointPreferences: preferences })
        setDisplayedRpcEndpointGroups(getRpcEndpointGroups())
        return refreshRpcEndpointRegistry()
      })
      .then(preferences => {
        if (!active) return
        useSettingsStore.setState({ rpcEndpointPreferences: preferences })
        setDisplayedRpcEndpointGroups(getRpcEndpointGroups())
        setRegistryVersion(value => value + 1)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [loadSettings])

  useEffect(
    () => () => {
      settingsOperation.current += 1
    },
    []
  )

  useEffect(() => {
    settingsOperation.current += 1
    setCurrentSettings(null)
    setEditing(null)
    setEditingRegistryChain(null)
    setDeleteTarget(null)
    setActionError(null)
    setOpeningChainId(null)
    setApplyingKey(null)
    setSaving(false)
    setPings({})
  }, [chainId])

  const editingRegistryGroup = useMemo(
    () => displayedRpcEndpointGroups.find(group => group.chain === editingRegistryChain) ?? null,
    [displayedRpcEndpointGroups, editingRegistryChain]
  )

  const options = useMemo(() => buildRpcChainOptions(settings), [settings, registryVersion])
  const zcashOption = useMemo(
    () => buildZcashRpcChainOption(displayedRpcEndpointGroups),
    [displayedRpcEndpointGroups]
  )
  const zcashCustom = findChainEndpointOverride(settings, zcashOption.chainId)?.rpc
  const option = isZcash ? zcashOption : options.find(item => item.chainId === chainId)
  const selectedRpc = option ? findChainEndpointOverride(settings, option.chainId)?.rpc : undefined
  const selectedAutoEndpoint = option && getRpcAutoFirstEndpoint(option)
  const editingRpc = editing ? findChainEndpointOverride(settings, editing.chainId)?.rpc : undefined
  const editingAutoEndpoint = editing ? getRpcAutoFirstEndpoint(editing) : null
  const zcashAutoEndpoint = editingRegistryGroup?.options[0]
  const zcashGroup = displayedRpcEndpointGroups.find(group => group.chain === 'zcash')
  const zcashPreferredEndpoint = zcashGroup?.options[0]

  useEffect(() => {
    const targets = buildRpcProbeTargets({
      settings,
      zcashOption,
      editingRegistryGroup,
      editing
    })
    const controller = new AbortController()
    setPings(current =>
      Object.fromEntries([
        ...Object.entries(current),
        ...targets.map(target => [rpcProbeKey(target), { status: 'pending' as const }])
      ])
    )
    void probeRpcTargets(targets, controller.signal, (key, latencyMs) => {
      setPings(current => ({
        ...current,
        [key]: latencyMs === null ? { status: 'unreachable' } : { status: 'ok', latencyMs }
      }))
    })
    return () => controller.abort()
  }, [zcashOption, zcashCustom?.url, settings, editingRegistryGroup, editing])

  const handleZcashSelect = async (chain: RpcEndpointChain, option: RpcEndpointOption) => {
    if (
      await saveSettings(
        () => buildRpcSelectionSettings(settings, zcashOption, option.url),
        pingKey(chain, option.id)
      )
    ) {
      toast.success(t('networks.rpcSaved'), t('networks.rpcSelected', { name: option.label }))
    }
  }

  const selectZcashAuto = async () => {
    if (await saveSettings(() => buildRpcSelectionSettings(settings, zcashOption))) {
      toast.success(t('networks.autoRpcEnabled'))
    }
  }

  const openWithCurrentSettings = async (
    chainId: string,
    showEditor: (current: ChainEndpointSettings) => void
  ) => {
    if (openingChainId !== null) return
    const operation = ++settingsOperation.current
    setOpeningChainId(chainId)
    setActionError(null)
    try {
      const current = await chainEndpointSettingsClient.read()
      if (operation !== settingsOperation.current) return
      setCurrentSettings(current)
      showEditor(current)
    } catch (error) {
      if (operation !== settingsOperation.current) return
      toast.error(
        t('networks.rpcUnavailable'),
        error instanceof Error ? error.message : t('networks.loadRpcFailed')
      )
    } finally {
      if (operation === settingsOperation.current) setOpeningChainId(null)
    }
  }

  const openRegistryEditor = (chain: RpcEndpointChain) =>
    openWithCurrentSettings(chainId, () => setEditingRegistryChain(chain))

  const openChainEditor = (option: RpcChainOption) =>
    openWithCurrentSettings(option.chainId, current => {
      const refreshed = buildRpcChainOptions(current).find(item => item.chainId === option.chainId)
      if (refreshed) openEditor(refreshed)
    })

  const openEditor = (option: RpcChainOption, add = false) => {
    settingsOperation.current += 1
    setOpeningChainId(null)
    setUrl('')
    setCustomName('')
    setActionError(null)
    setAdding(add)
    setEditing(option)
  }

  const saveSettings = async (
    getNextSettings: () => ChainEndpointSettings,
    pendingKey: string | null = null
  ): Promise<boolean> => {
    if (saving) return false
    const operation = ++settingsOperation.current
    setOpeningChainId(null)
    setActionError(null)
    setApplyingKey(pendingKey)
    setSaving(true)
    try {
      const saved = await chainEndpointSettingsClient.apply(getNextSettings(), settings)
      if (operation !== settingsOperation.current) return false
      setCurrentSettings(saved)
      setSettings(saved)
      return true
    } catch (error) {
      if (operation !== settingsOperation.current) return false
      setActionError(error instanceof Error ? error.message : t('networks.updateRpcFailed'))
      return false
    } finally {
      if (operation === settingsOperation.current) {
        setApplyingKey(null)
        setSaving(false)
      }
    }
  }

  const apply = async (customUrl?: string) => {
    if (!editing || saving) return
    const saved = await saveSettings(() =>
      buildRpcSelectionSettings(settings, editing, customUrl, customName, adding)
    )
    if (!saved) return
    if (!adding) {
      toast.success(
        t(customUrl === undefined ? 'networks.autoRpcEnabled' : 'networks.rpcSaved'),
        t(customUrl === undefined ? 'networks.managedEndpoints' : 'networks.preferredEndpoint', {
          network: editing.label
        })
      )
    }
    setEditing(null)
  }

  const openRemoveDialog = (chainId: string, rpc: CustomChainRpcEndpoint) => {
    setActionError(null)
    setEditing(null)
    setEditingRegistryChain(null)
    setDeleteTarget({ chainId, rpc })
  }

  const remove = async () => {
    if (!deleteTarget || saving) return
    if (
      await saveSettings(() =>
        withoutSavedChainRpcEndpoint(settings, deleteTarget.chainId, deleteTarget.rpc.url)
      )
    ) {
      toast.success(t('networks.rpcRemoved'))
      setDeleteTarget(null)
    }
  }

  const selectZcashCustom = async (rpc: CustomChainRpcEndpoint) => {
    if (
      await saveSettings(() =>
        buildRpcSelectionSettings(settings, zcashOption, rpc.url, rpc.label, true)
      )
    ) {
      toast.success(t('networks.rpcSaved'), t('networks.rpcInUse', { name: rpc.label }))
    }
  }

  const dialogError = actionError && (
    <p role="alert" className="shrink-0 break-words text-xs text-danger">
      {actionError}
    </p>
  )

  return (
    <>
      {option && (
        <button
          type="button"
          aria-label={t('networks.rpcEndpoint')}
          disabled={!isLoaded || openingChainId !== null || saving}
          onClick={() => void (isZcash ? openRegistryEditor('zcash') : openChainEditor(option))}
          className="flex w-full min-w-0 items-center gap-3 rounded-lg border border-border/60 bg-card px-3 py-3 text-left transition-colors hover:border-primary/30 disabled:opacity-50"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-medium">{t('networks.rpcEndpoint')}</span>
            <span className="block truncate text-xs text-muted">
              {!isLoaded
                ? t('common.loading')
                : (selectedRpc?.label ??
                  (isZcash
                    ? t('networks.auto')
                    : `${t('networks.auto')} · ${selectedAutoEndpoint?.label ?? t('networks.default')}`))}
              {isLoaded &&
                ` · ${(
                  selectedRpc?.url ??
                  (isZcash ? zcashPreferredEndpoint?.url : selectedAutoEndpoint?.url) ??
                  option.defaultUrl
                ).replace(/^https?:\/\//, '')}`}
            </span>
          </span>
          <Icon icon="lucide:chevron-right" className="size-4 shrink-0 text-muted" />
        </button>
      )}

      <Dialog
        open={editingRegistryGroup !== null}
        onOpenChange={open => {
          if (!open && !saving) {
            settingsOperation.current += 1
            setOpeningChainId(null)
            setEditingRegistryChain(null)
          }
        }}
      >
        <DialogContent position="bottom" scroll="body" aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>{editingRegistryGroup?.label} RPC</DialogTitle>
          </DialogHeader>
          <div className="min-h-0 space-y-2 overflow-y-auto pr-1">
            <button
              type="button"
              aria-label={t('networks.autoZcashRpc')}
              aria-pressed={!zcashCustom}
              disabled={saving}
              onClick={() => void selectZcashAuto()}
              className={cn(
                'flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left',
                !zcashCustom ? 'border-primary/50 bg-primary/5' : 'border-border/60'
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-medium">{t('networks.auto')}</span>
                {zcashAutoEndpoint && (
                  <span className="block truncate text-[11px] text-muted">
                    {t('networks.startsWith', { name: zcashAutoEndpoint.label })} ·{' '}
                    {zcashAutoEndpoint.url.replace(/^https?:\/\//, '')}
                  </span>
                )}
              </span>
              {!zcashCustom && <Icon icon="lucide:check" className="size-4 text-primary" />}
            </button>
            {editingRegistryGroup?.options.map(option => {
              const selected = Boolean(zcashCustom && isSameRpcUrl(zcashCustom.url, option.url))
              const isApplying = applyingKey === pingKey(editingRegistryGroup.chain, option.id)
              return (
                <button
                  key={option.id}
                  type="button"
                  aria-label={t('networks.useRpc', { name: option.label })}
                  disabled={saving}
                  onClick={() => void handleZcashSelect(editingRegistryGroup.chain, option)}
                  className={cn(
                    'flex w-full min-w-0 items-center gap-3 rounded-xl border bg-card px-3 py-2.5 text-left transition-colors disabled:cursor-not-allowed',
                    selected
                      ? 'border-primary/50 bg-primary/5'
                      : 'border-border/60 hover:border-primary/30'
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium">{option.label}</p>
                    <p className="truncate font-mono text-[11px] text-muted">
                      {option.url.replace(/^https?:\/\//, '')}
                    </p>
                  </div>
                  <PingBadge
                    result={pings[rpcProbeKey({ option: zcashOption, url: option.url })]}
                  />
                  {isApplying ? (
                    <Icon
                      icon="lucide:loader-2"
                      className="size-5 shrink-0 animate-spin text-primary"
                    />
                  ) : (
                    <span
                      className={cn(
                        'flex size-5 shrink-0 items-center justify-center rounded-full border',
                        selected
                          ? 'border-primary bg-primary text-primary-foreground'
                          : 'border-border text-transparent'
                      )}
                    >
                      <Icon icon="lucide:check" className="size-3" />
                    </span>
                  )}
                </button>
              )
            })}
            <CustomRpcSection
              endpoints={getSavedRpcEndpoints(settings, zcashOption)}
              selectedUrl={zcashCustom?.url}
              option={zcashOption}
              pings={pings}
              disabled={saving}
              onAdd={() => {
                setEditingRegistryChain(null)
                openEditor(zcashOption, true)
              }}
              onSelect={rpc => void selectZcashCustom(rpc)}
              onRemove={rpc => openRemoveDialog(zcashOption.chainId, rpc)}
            />
          </div>
          {dialogError}
        </DialogContent>
      </Dialog>

      <Dialog open={editing !== null} onOpenChange={open => !open && !saving && setEditing(null)}>
        <DialogContent position="bottom" scroll="body" className="gap-3 p-5">
          <DialogHeader className="shrink-0">
            <DialogTitle>
              {adding
                ? t('networks.addRpc', { name: editing?.label ?? '' })
                : `${editing?.label} RPC`}
            </DialogTitle>
            <DialogDescription className={adding ? undefined : 'sr-only'}>
              {editing?.protocol === 'zcash-lightwalletd'
                ? t('networks.zcashEndpoint', {
                    network: t(
                      DEFAULT_NETWORK === 'mainnet'
                        ? 'networks.zcashMainnet'
                        : 'networks.zcashTestnet'
                    )
                  })
                : t('networks.httpsEndpoint')}
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 space-y-4 overflow-y-auto">
            {adding && (
              <Input
                aria-label={t('networks.customRpcName')}
                value={customName}
                maxLength={64}
                onChange={event => setCustomName(event.target.value)}
                placeholder={t('networks.nameOptional')}
                disabled={saving}
                className="h-11 rounded-lg"
              />
            )}
            {adding && (
              <div>
                <Input
                  aria-label={t('networks.rpcUrl', { name: editing?.label ?? '' })}
                  aria-invalid={actionError !== null}
                  aria-describedby={actionError ? 'custom-rpc-url-error' : undefined}
                  type="url"
                  value={url}
                  disabled={saving}
                  onChange={event => {
                    setUrl(event.target.value)
                    setActionError(null)
                  }}
                  placeholder="https://rpc.example"
                  className="h-11 rounded-lg font-mono text-xs"
                />
                {actionError && (
                  <p
                    id="custom-rpc-url-error"
                    role="alert"
                    className="mt-1 break-words text-xs text-danger"
                  >
                    {actionError}
                  </p>
                )}
              </div>
            )}
            {!adding && editing && editing.presets && editing.presets.length > 0 && (
              <div className="space-y-2">
                <p className="text-xs font-medium text-muted">{t('networks.providerPresets')}</p>
                <div data-testid="provider-presets" className="space-y-2">
                  <button
                    type="button"
                    aria-label={t('networks.autoRpc')}
                    aria-pressed={!editingRpc}
                    disabled={saving}
                    onClick={() => void apply()}
                    className={cn(
                      'flex w-full items-center gap-3 rounded-lg border px-3 py-2.5 text-left',
                      !editingRpc ? 'border-primary/50 bg-primary/5' : 'border-border/60'
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{t('networks.auto')}</span>
                      <span className="block truncate text-[11px] text-muted">
                        {t('networks.startsWith', { name: editingAutoEndpoint?.label ?? '' })} ·{' '}
                        {editingAutoEndpoint?.url.replace(/^https?:\/\//, '')}
                      </span>
                    </span>
                    {!editingRpc && <Icon icon="lucide:check" className="size-4 text-primary" />}
                  </button>
                  {editing.presets.map(preset => {
                    const selected = isSameRpcUrl(editingRpc?.url ?? '', preset.url)
                    return (
                      <EndpointOption
                        key={preset.id}
                        label={preset.label}
                        url={preset.url}
                        ariaLabel={t('networks.useRpc', { name: preset.label })}
                        selected={selected}
                        disabled={saving}
                        onClick={() => void apply(preset.url)}
                      >
                        <PingBadge
                          result={pings[rpcProbeKey({ option: editing, url: preset.url })]}
                        />
                      </EndpointOption>
                    )
                  })}
                </div>
              </div>
            )}
            {!adding && editing && (
              <CustomRpcSection
                endpoints={getSavedRpcEndpoints(settings, editing)}
                selectedUrl={editingRpc?.url}
                option={editing}
                pings={pings}
                disabled={saving}
                onAdd={() => openEditor(editing, true)}
                onSelect={rpc => void apply(rpc.url)}
                onRemove={rpc => openRemoveDialog(editing.chainId, rpc)}
              />
            )}
          </div>
          {!adding && dialogError}
          {adding && (
            <DialogFooter>
              <Button
                variant="outline"
                disabled={saving}
                onClick={() => editing && openEditor(editing)}
              >
                {t('common.cancel')}
              </Button>
              <Button isLoading={saving} disabled={!url.trim()} onClick={() => void apply(url)}>
                {t('networks.verifyAdd')}
              </Button>
            </DialogFooter>
          )}
        </DialogContent>
      </Dialog>

      <Dialog
        open={deleteTarget !== null}
        onOpenChange={open => !open && !saving && setDeleteTarget(null)}
      >
        <DialogContent position="bottom">
          <DialogHeader>
            <DialogTitle>{t('networks.removeRpc')}</DialogTitle>
            <DialogDescription>
              {deleteTarget &&
              findChainEndpointOverride(settings, deleteTarget.chainId)?.rpc?.url ===
                deleteTarget.rpc.url
                ? t('networks.removeActiveRpc')
                : t('networks.removeSavedRpc')}
            </DialogDescription>
          </DialogHeader>
          {dialogError}
          <DialogFooter>
            <Button variant="outline" disabled={saving} onClick={() => setDeleteTarget(null)}>
              {t('common.cancel')}
            </Button>
            <Button variant="destructive" isLoading={saving} onClick={() => void remove()}>
              {t('common.remove')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}

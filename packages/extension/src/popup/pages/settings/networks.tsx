import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Icon } from '@iconify/react'
import type { CustomEvmNetwork } from '@/core/chains/chain-endpoint-settings'
import { resolveEvmFeatureRuntimePolicy } from '@/core/chains/feature-runtime-policy'
import { useTranslation, type MessageKey } from '@/i18n'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { useSettingsStore } from '@/store/settings-store'
import { PageHeader } from '../../components/common/PageHeader'
import { ChainIcon } from '../../components/common/ChainIcon'
import { Button } from '../../components/ui/button'
import { Input } from '../../components/ui/input'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '../../components/ui/dropdown-menu'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '../../components/ui/dialog'
import { useLocation, useNavigate } from '../../provider/Router'
import { chainEndpointSettingsClient } from '@/services/account/chain-endpoint-settings-client'
import {
  buildCustomEvmNetwork,
  customEvmNetworkToForm,
  emptyCustomEvmNetworkForm,
  type CustomEvmNetworkErrors,
  type CustomEvmNetworkField,
  type CustomEvmNetworkForm
} from '@/services/account/custom-evm-network-model'
import { buildNetworkSettingsOptions } from '@/services/account/chain-settings-options'
import { requestedNetworkDetails } from './network-route'
import { RpcEndpoint } from './rpc-endpoint'
import { PreferredExplorer } from './preferred-explorer'

const fields: readonly {
  key: CustomEvmNetworkField
  label: MessageKey
  inputMode?: 'numeric' | 'url'
}[] = [
  { key: 'name', label: 'networks.networkName' },
  { key: 'chainId', label: 'networks.chainId', inputMode: 'numeric' },
  { key: 'currencyName', label: 'networks.currencyName' },
  { key: 'currencySymbol', label: 'networks.symbol' },
  { key: 'decimals', label: 'networks.decimals', inputMode: 'numeric' },
  { key: 'rpcUrl', label: 'networks.defaultRpcUrl', inputMode: 'url' },
  { key: 'explorerUrl', label: 'networks.explorerUrl', inputMode: 'url' }
]

export function Networks() {
  const { t } = useTranslation()
  const { goBack } = useNavigate()
  const { state: routeState } = useLocation()
  const settings = useSettingsStore(state => state.chainEndpointSettings)
  const setSettings = useSettingsStore(state => state.setChainEndpointSettings)
  const loadSettings = useSettingsStore(state => state.loadSettings)
  const [loadStatus, setLoadStatus] = useState<'loading' | 'ready' | 'failed'>('loading')
  const ready = loadStatus === 'ready'
  const [editing, setEditing] = useState<CustomEvmNetwork | null | undefined>(undefined)
  // A caller may open the page on one chain's details; going back then returns to that caller.
  const [requestedChainId] = useState(() => requestedNetworkDetails(routeState))
  const [detailChainId, setDetailChainId] = useState<string | null>(requestedChainId)
  const [form, setForm] = useState<CustomEvmNetworkForm>(emptyCustomEvmNetworkForm)
  const [errors, setErrors] = useState<CustomEvmNetworkErrors>({})
  const [deleteTarget, setDeleteTarget] = useState<CustomEvmNetwork | null>(null)
  const [busy, setBusy] = useState(false)
  const [failureMessage, setError] = useState<string | { key: MessageKey } | null>(null)
  const error =
    failureMessage && typeof failureMessage !== 'string' ? t(failureMessage.key) : failureMessage
  const operation = useRef(0)
  const readOperation = useRef(0)
  const options = useMemo(() => buildNetworkSettingsOptions(settings), [settings])
  const detail = options.find(option => option.chainId === detailChainId)
  const customNetwork =
    detail?.source === 'custom'
      ? settings.customEvmNetworks.find(network => network.chainId === detail.chainId)
      : undefined
  const evmEnabled = resolveEvmFeatureRuntimePolicy(
    __ENABLED_CHAIN_FEATURE_FLAGS__
  ).newOperationsEnabled

  const readSettings = useCallback(
    async (initial: boolean) => {
      const request = ++readOperation.current
      setLoadStatus('loading')
      setError(null)
      try {
        if (initial) await loadSettings().catch(() => {})
        if (request !== readOperation.current) return
        const result = await chainEndpointSettingsClient.read()
        if (request !== readOperation.current) return
        setSettings(result)
        setLoadStatus('ready')
      } catch (failure) {
        if (request !== readOperation.current) return
        setError(failure instanceof Error ? failure.message : { key: 'networks.loadFailed' })
        setLoadStatus('failed')
      }
    },
    [loadSettings, setSettings]
  )

  useEffect(() => {
    void readSettings(true)
    return () => {
      readOperation.current += 1
      operation.current += 1
    }
  }, [readSettings])

  const openEditor = (network: CustomEvmNetwork | null) => {
    setEditing(network)
    setForm(network ? customEvmNetworkToForm(network) : emptyCustomEvmNetworkForm())
    setErrors({})
    setError(null)
  }

  const updateField = (key: CustomEvmNetworkField, value: string) => {
    setForm(currentForm => ({ ...currentForm, [key]: value }))
    setErrors(currentErrors => ({ ...currentErrors, [key]: undefined }))
  }

  const save = async () => {
    if (!ready || busy || editing === undefined) return
    const built = buildCustomEvmNetwork(form, DEFAULT_NETWORK, editing ?? undefined)
    const nextErrors = { ...built.errors }
    if (
      built.network &&
      !editing &&
      settings.customEvmNetworks.some(item => item.chainId === built.network?.chainId)
    ) {
      nextErrors.chainId = t('networks.alreadyAdded')
    }
    setErrors(nextErrors)
    if (!built.network || Object.keys(nextErrors).length > 0) return
    const token = ++operation.current
    setBusy(true)
    setError(null)
    try {
      const result = await chainEndpointSettingsClient.saveCustomEvmNetwork(
        built.network,
        editing ?? undefined
      )
      if (token === operation.current) {
        setSettings(result)
        setDetailChainId(built.network.chainId)
        setEditing(undefined)
      }
    } catch (failure) {
      if (token === operation.current)
        setError(failure instanceof Error ? failure.message : { key: 'networks.saveFailed' })
    } finally {
      if (token === operation.current) setBusy(false)
    }
  }

  const remove = async () => {
    if (!ready || !deleteTarget || busy) return
    const token = ++operation.current
    setBusy(true)
    setError(null)
    try {
      const result = await chainEndpointSettingsClient.removeCustomEvmNetwork(deleteTarget)
      if (token === operation.current) {
        setSettings(result)
        setDeleteTarget(null)
        setDetailChainId(null)
      }
    } catch (failure) {
      if (token === operation.current)
        setError(failure instanceof Error ? failure.message : { key: 'networks.removeFailed' })
    } finally {
      if (token === operation.current) setBusy(false)
    }
  }

  const back = () => {
    setError(null)
    if (editing !== undefined) setEditing(undefined)
    else if (detailChainId && detailChainId !== requestedChainId) setDetailChainId(null)
    else goBack()
  }

  return (
    <div className="page-container">
      <PageHeader
        title={
          editing !== undefined
            ? editing
              ? t('networks.editNetwork')
              : t('networks.addNetwork')
            : detail
              ? t('networks.details')
              : t('settings.networks')
        }
        showBack
        onBack={back}
        backDisabled={busy}
        rightContent={
          editing === undefined && customNetwork && ready ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label={t('networks.options')}
                  disabled={busy}
                  className="flex size-8 items-center justify-center rounded-full text-muted hover:bg-card hover:text-foreground"
                >
                  <Icon icon="lucide:ellipsis" className="size-5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => openEditor(customNetwork)}>
                  <Icon icon="lucide:pencil" />
                  {t('networks.editNetwork')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="text-danger focus:text-danger"
                  onSelect={() => {
                    setError(null)
                    setDeleteTarget(customNetwork)
                  }}
                >
                  <Icon icon="lucide:trash-2" />
                  {t('networks.removeNetwork')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : undefined
        }
      />
      <div className="page-content min-h-0 space-y-5">
        {error && !deleteTarget && (
          <p role="alert" className="text-xs text-danger">
            {error}
          </p>
        )}
        {loadStatus === 'failed' && (
          <Button size="sm" variant="outline" onClick={() => void readSettings(false)}>
            {t('common.retry')}
          </Button>
        )}
        {editing !== undefined ? (
          <div className="space-y-4">
            {fields
              .filter(field => !editing || (field.key !== 'rpcUrl' && field.key !== 'explorerUrl'))
              .map(field => (
                <label key={field.key} className="block space-y-1.5 text-sm">
                  <span>{t(field.label)}</span>
                  <Input
                    value={form[field.key]}
                    onChange={event => updateField(field.key, event.target.value)}
                    disabled={busy || (field.key === 'chainId' && !!editing)}
                    inputMode={field.inputMode}
                    placeholder={
                      field.key === 'explorerUrl'
                        ? t('networks.optional')
                        : field.key === 'rpcUrl'
                          ? 'https://rpc.example'
                          : undefined
                    }
                    maxLength={field.key === 'rpcUrl' || field.key === 'explorerUrl' ? 2048 : 64}
                    aria-invalid={!!errors[field.key]}
                    className="h-10"
                  />
                  {errors[field.key] && (
                    <span role="alert" className="block text-xs text-danger">
                      {errors[field.key]}
                    </span>
                  )}
                </label>
              ))}
          </div>
        ) : detail ? (
          <>
            <div className="flex min-w-0 items-center gap-3 py-1">
              <ChainIcon
                chain={detail.iconChain}
                className="size-11 shrink-0 rounded-full"
                showTooltip={false}
                alt=""
                aria-hidden="true"
              />
              <h2 className="min-w-0 break-words text-lg font-medium">{detail.label}</h2>
            </div>
            <dl className="space-y-3 rounded-xl bg-card p-4 text-sm">
              {detail.numericChainId !== undefined && (
                <div className="flex items-center justify-between gap-4">
                  <dt className="text-muted">{t('networks.chainId')}</dt>
                  <dd className="font-mono text-xs">{detail.numericChainId}</dd>
                </div>
              )}
              <div className="flex items-center justify-between gap-4">
                <dt className="text-muted">{t('networks.currency')}</dt>
                <dd className="break-all text-right">{detail.currencySymbol}</dd>
              </div>
            </dl>
            {ready && (
              <div key={detail.chainId} className="space-y-3">
                <RpcEndpoint chainId={detail.chainId} />
                <PreferredExplorer chainId={detail.chainId} />
              </div>
            )}
          </>
        ) : (
          <>
            {(['builtin', 'custom'] as const).map(source => {
              const group = options.filter(option => option.source === source)
              if (!group.length) return null
              return (
                <section
                  key={source}
                  className="space-y-2"
                  aria-label={t(
                    source === 'custom' ? 'networks.customNetworks' : 'networks.builtInNetworks'
                  )}
                >
                  {options.some(option => option.source === 'custom') && (
                    <h2 className="text-xs font-medium text-muted">
                      {t(source === 'custom' ? 'send.customToken' : 'networks.builtIn')}
                    </h2>
                  )}
                  {group.map(network => (
                    <button
                      key={network.chainId}
                      type="button"
                      aria-label={t('networks.configure', { name: network.label })}
                      disabled={!ready || busy}
                      onClick={() => {
                        setError(null)
                        setDetailChainId(network.chainId)
                      }}
                      className="flex w-full min-w-0 items-center gap-3 rounded-xl border border-border/60 bg-card px-3 py-3 text-left transition-colors hover:border-primary/30 disabled:cursor-not-allowed"
                    >
                      <ChainIcon
                        chain={network.iconChain}
                        className="size-7 shrink-0 rounded-full"
                        showTooltip={false}
                        alt=""
                        aria-hidden="true"
                      />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium" title={network.label}>
                          {network.label}
                        </span>
                      </span>
                      <Icon icon="lucide:chevron-right" className="size-4 shrink-0 text-muted" />
                    </button>
                  ))}
                </section>
              )
            })}
          </>
        )}
      </div>
      {(editing !== undefined || (!detail && evmEnabled)) && (
        <div className="page-footer">
          {editing !== undefined ? (
            <Button
              className="h-11 w-full"
              isLoading={busy}
              disabled={!ready}
              onClick={() => void save()}
            >
              {t('networks.saveNetwork')}
            </Button>
          ) : (
            <Button
              className="h-11 w-full"
              disabled={!ready || busy}
              onClick={() => openEditor(null)}
            >
              <Icon icon="lucide:plus" className="mr-2 size-4" />
              {t('networks.addNetwork')}
            </Button>
          )}
        </div>
      )}
      <Dialog
        open={deleteTarget !== null}
        onOpenChange={open => !open && !busy && setDeleteTarget(null)}
      >
        <DialogContent position="bottom">
          <DialogHeader>
            <DialogTitle>
              {t('networks.confirmRemoval', { name: deleteTarget?.displayName ?? '' })}
            </DialogTitle>
            <DialogDescription>
              {deleteTarget?.chainId === settings.activeEvmChainId
                ? t('networks.removeActiveNetwork')
                : t('networks.removeNetworkDescription')}
            </DialogDescription>
          </DialogHeader>
          {error && (
            <p role="alert" className="text-xs text-danger">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button variant="outline" disabled={busy} onClick={() => setDeleteTarget(null)}>
              {t('common.cancel')}
            </Button>
            <Button variant="destructive" isLoading={busy} onClick={() => void remove()}>
              {t('common.remove')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

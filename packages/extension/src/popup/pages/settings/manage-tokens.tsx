import { useCallback, useEffect, useMemo, useState } from 'react'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { createInitialProductChainRegistry } from '@/core/chains/registry'
import type { DetectedEvmAssetRecord, UserEvmAssetRecord } from '@/core/chains/user-assets'
import type { IntentsManagedAsset } from '@/services/tokens/intents-managed-assets'
import { useSettingsStore } from '@/store/settings-store'
import { toast } from '@/store/toast-store'
import { NetworkFilter } from '../../components/common/NetworkFilter'
import { PageHeader } from '../../components/common/PageHeader'
import { InlineError } from '../../components/common/InlineError'
import { TokenAddressResults } from '../../components/tokens/TokenAddressResults'
import { TokenIcon } from '../../components/tokens/TokenIcon'
import { Button } from '../../components/ui/button'
import { Switch } from '../../components/ui/switch'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogDescription,
  DialogHeader,
  DialogTitle
} from '../../components/ui/dialog'
import { SearchInput } from '../../components/ui/input'
import { isEvmTokenContractAddress } from '@/core/tokens/evm-swap-token'
import { userEvmAssetsClient } from '@/services/tokens/user-evm-assets-client'
import { swapTokenCatalogClient } from '@/services/tokens/swap-token-catalog-client'
import {
  intentsAssetManagerClient,
  resolveManagedIntentsCatalog
} from '@/services/tokens/intents-asset-manager-client'
import {
  buildManagedNearTokens,
  buildManagedTokenRows,
  filterManagedTokenRows,
  type ManagedNearToken,
  type ManagedTokenRow
} from '@/services/tokens/managed-token-list'
import { ChromeDetectedNearAssetCatalogRepository } from '@/infrastructure/chains/near/near-detected-asset-catalog'
import { isSelectableChainFamily } from '@/services/account/chain-selection-availability'

export function ManageTokens() {
  const { t } = useTranslation()
  const settings = useSettingsStore(state => state.chainEndpointSettings)
  const networks = useMemo(() => resolveEvmNetworkCatalog(DEFAULT_NETWORK, settings), [settings])
  const networkByChainId = useMemo(
    () =>
      new Map<string, (typeof networks)[number]>(
        networks.map(network => [network.chainId, network])
      ),
    [networks]
  )
  const chainByChainId = useMemo(() => {
    const customNetworks = networks.filter(network => network.source === 'custom')
    return new Map(
      createInitialProductChainRegistry(DEFAULT_NETWORK, customNetworks)
        .list()
        .map(chain => [chain.id as string, chain] as const)
    )
  }, [networks])
  const evmChainIds = useMemo(
    () =>
      isSelectableChainFamily('evm', __ENABLED_CHAIN_FEATURE_FLAGS__)
        ? networks.map(network => network.chainId)
        : [],
    [networks]
  )
  const [assets, setAssets] = useState<readonly UserEvmAssetRecord[]>([])
  const [detectedAssets, setDetectedAssets] = useState<readonly DetectedEvmAssetRecord[]>([])
  const [catalogAssets, setCatalogAssets] = useState<readonly IntentsManagedAsset[]>([])
  const [hiddenAssetIds, setHiddenAssetIds] = useState<ReadonlySet<string>>(() => new Set())
  const [protocolAssetIds, setProtocolAssetIds] = useState<ReadonlySet<string>>(() => new Set())
  const [enabledAssetIds, setEnabledAssetIds] = useState<ReadonlySet<string>>(() => new Set())
  const [nearTokens, setNearTokens] = useState<readonly ManagedNearToken[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [removing, setRemoving] = useState<UserEvmAssetRecord | null>(null)
  const [removeInProgress, setRemoveInProgress] = useState(false)
  const [visibilityInProgress, setVisibilityInProgress] = useState<string | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  const [selectedNetworkIds, setSelectedNetworkIds] = useState<readonly string[]>([])

  const managedAssets = useMemo(
    () =>
      buildManagedTokenRows({
        networks,
        userAssets: assets,
        detectedAssets,
        catalogAssets,
        protocolAssetIds,
        enabledAssetIds,
        nearTokens
      }),
    [assets, catalogAssets, detectedAssets, enabledAssetIds, nearTokens, networks, protocolAssetIds]
  )
  const availableManagedAssets = useMemo(
    () =>
      managedAssets.filter(asset =>
        isSelectableChainFamily(
          chainByChainId.get(asset.chainId)?.family ??
            (networkByChainId.has(asset.chainId) ? 'evm' : ''),
          __ENABLED_CHAIN_FEATURE_FLAGS__
        )
      ),
    [chainByChainId, managedAssets, networkByChainId]
  )

  const networkFilterOptions = useMemo(() => {
    const chainIds = new Set(availableManagedAssets.map(asset => asset.chainId))
    for (const chainId of evmChainIds) chainIds.add(chainId)
    return Array.from(chainIds).map(assetChainId => {
      const chain = chainByChainId.get(assetChainId)
      const network = networkByChainId.get(assetChainId)
      return {
        id: assetChainId,
        family: chain?.family ?? network?.iconChain ?? assetChainId,
        displayName: chain?.displayName ?? network?.displayName ?? assetChainId
      }
    })
  }, [availableManagedAssets, chainByChainId, evmChainIds, networkByChainId])
  const selectedNetworkId =
    selectedNetworkIds.length === 1 &&
    networkFilterOptions.some(option => option.id === selectedNetworkIds[0])
      ? selectedNetworkIds[0]
      : null
  const filteredManagedAssets = useMemo(
    () => filterManagedTokenRows(availableManagedAssets, selectedNetworkId, searchQuery),
    [availableManagedAssets, searchQuery, selectedNetworkId]
  )
  const discoveryChainIds = useMemo(
    () => (selectedNetworkId ? evmChainIds.filter(id => id === selectedNetworkId) : evmChainIds),
    [evmChainIds, selectedNetworkId]
  )
  const ready = !loading && !loadError
  const hasMatches = filteredManagedAssets.length > 0
  const query = searchQuery.trim()
  const addressSearch = discoveryChainIds.length > 0 && isEvmTokenContractAddress(query)
  const knownChainIds = useMemo(() => {
    if (!addressSearch) return []
    const address = query.toLowerCase()
    return filteredManagedAssets
      .filter(asset => asset.reference.toLowerCase() === address)
      .map(asset => asset.chainId)
  }, [addressSearch, filteredManagedAssets, query])

  const refreshManagedAssets = useCallback(async () => {
    const nearEnabled = isSelectableChainFamily('near', __ENABLED_CHAIN_FEATURE_FLAGS__)
    const [result, detectedNear] = await Promise.all([
      userEvmAssetsClient.listManaged(),
      nearEnabled
        ? new ChromeDetectedNearAssetCatalogRepository(DEFAULT_NETWORK).list().catch(() => [])
        : []
    ])
    setAssets(result.userAssets)
    setDetectedAssets(result.detectedAssets)
    setHiddenAssetIds(new Set(result.hiddenAssetIds))
    setProtocolAssetIds(new Set(result.protocolAssetIds))
    setEnabledAssetIds(new Set(result.enabledAssetIds))
    setNearTokens(buildManagedNearTokens(DEFAULT_NETWORK, detectedNear, nearEnabled))
  }, [])

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError(false)
    try {
      const [cachedTokens] = await Promise.all([
        swapTokenCatalogClient.readCached(),
        refreshManagedAssets()
      ])
      setCatalogAssets(resolveManagedIntentsCatalog(cachedTokens))
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [refreshManagedAssets])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    let cancelled = false
    void swapTokenCatalogClient
      .refresh()
      .then(async tokens => {
        if (cancelled) return
        setCatalogAssets(resolveManagedIntentsCatalog(tokens))
        await refreshManagedAssets()
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [refreshManagedAssets])

  const remove = async () => {
    if (!removing || removeInProgress) return
    const asset = removing
    setRemoveInProgress(true)
    try {
      await userEvmAssetsClient.remove(asset.assetId)
      setAssets(previous => previous.filter(item => item.assetId !== asset.assetId))
      setRemoving(null)
      toast.success(
        t('networks.tokenRemoved'),
        t('networks.removedFromWallet', { symbol: asset.metadata.symbol })
      )
    } catch (error) {
      toast.error(
        t('networks.removeTokenFailed'),
        error instanceof Error ? error.message : t('networks.retryRemoveToken')
      )
    } finally {
      setRemoveInProgress(false)
    }
  }

  const setHidden = async (assetId: string, hidden: boolean) => {
    if (visibilityInProgress) return
    setVisibilityInProgress(assetId)
    try {
      await userEvmAssetsClient.setHidden(assetId, hidden)
      setHiddenAssetIds(current => {
        const next = new Set(current)
        if (hidden) next.add(assetId)
        else next.delete(assetId)
        return next
      })
    } catch (error) {
      toast.error(
        t('networks.changeVisibilityFailed'),
        error instanceof Error ? error.message : t('networks.tryAgain')
      )
    } finally {
      setVisibilityInProgress(null)
    }
  }

  const setVisible = async (asset: ManagedTokenRow, visible: boolean) => {
    if (visibilityInProgress) return
    if (asset.catalogAsset && (asset.catalogAsset.management === 'protocol' || !asset.registered)) {
      setVisibilityInProgress(asset.assetId)
      try {
        const enabled = await intentsAssetManagerClient.setVisible(asset.catalogAsset, visible)
        if (enabled) {
          setAssets(previous =>
            Object.freeze([...previous.filter(item => item.assetId !== asset.assetId), enabled])
          )
        }
        if (asset.catalogAsset.management === 'protocol') {
          setProtocolAssetIds(current => new Set(current).add(asset.assetId))
        }
        setEnabledAssetIds(current => {
          const next = new Set(current)
          if (visible) next.add(asset.assetId)
          else next.delete(asset.assetId)
          return next
        })
        setHiddenAssetIds(current => {
          const next = new Set(current)
          if (visible) next.delete(asset.assetId)
          else next.add(asset.assetId)
          return next
        })
      } catch (error) {
        toast.error(
          t('networks.enableTokenFailed'),
          error instanceof Error ? error.message : t('networks.tryAgain')
        )
      } finally {
        setVisibilityInProgress(null)
      }
      return
    }
    if (asset.registered) await setHidden(asset.assetId, !visible)
  }

  return (
    <div className="page-container">
      <PageHeader title={t('networks.manageTokens')} showBack />

      <div className="page-content space-y-3 pb-5">
        <SearchInput
          aria-label={t('networks.searchOrAddTokens')}
          value={searchQuery}
          onChange={event => setSearchQuery(event.target.value)}
          placeholder={t('networks.searchOrAddTokens')}
          className="h-[46px] rounded-xl"
          iconSize={18}
        />

        <NetworkFilter
          ariaLabelPrefix={t('networks.manageTokensNetwork')}
          options={networkFilterOptions}
          selectedIds={selectedNetworkIds}
          onSelectionChange={setSelectedNetworkIds}
        />

        {loading && (
          <div className="space-y-2" aria-label={t('networks.loadingCustomTokens')} role="status">
            {[0, 1].map(item => (
              <div key={item} className="h-[72px] animate-pulse rounded-xl bg-card" />
            ))}
          </div>
        )}

        {!loading && loadError && (
          <InlineError message={t('networks.loadTokensFailed')} onRetry={load} />
        )}

        {ready && addressSearch && (
          <TokenAddressResults
            discovery={{
              scopeKey: `manage:${DEFAULT_NETWORK}:${selectedNetworkId ?? 'all'}`,
              chainIds: discoveryChainIds,
              onAdded: () => refreshManagedAssets().catch(() => setLoadError(true))
            }}
            search={searchQuery}
            knownChainIds={knownChainIds}
            hasMatches={hasMatches}
          />
        )}

        {ready && !addressSearch && !hasMatches && (
          <div className="flex min-h-40 flex-col items-center justify-center rounded-2xl border border-dashed border-border/70 px-6 text-center">
            <div className="mb-3 flex size-11 items-center justify-center rounded-full bg-card">
              <Icon
                icon={availableManagedAssets.length === 0 ? 'lucide:coins' : 'lucide:search-x'}
                className="size-5 text-muted"
              />
            </div>
            <p className="text-sm font-medium text-muted">
              {query
                ? t('networks.noMatchingTokens')
                : selectedNetworkId
                  ? t('networks.noNetworkTokens')
                  : t('networks.noTokens')}
            </p>
          </div>
        )}

        {ready && hasMatches && (
          <div className="space-y-2">
            {filteredManagedAssets.map(asset => {
              const network = networkByChainId.get(asset.chainId)
              const chain = chainByChainId.get(asset.chainId)
              const chainName = chain?.displayName ?? network?.displayName ?? asset.chainId
              const hidden = hiddenAssetIds.has(asset.assetId)
              const visible = asset.registered && !hidden
              return (
                <div
                  key={asset.assetId}
                  className="flex min-w-0 items-center gap-3 rounded-xl border border-border/60 bg-card px-3 py-3"
                >
                  <TokenIcon
                    assetId={asset.assetId}
                    symbol={asset.metadata.symbol}
                    icon={'iconUrl' in asset.metadata ? asset.metadata.iconUrl : undefined}
                    blockchain={asset.blockchain ?? network?.iconChain}
                    size="lg"
                    className="shrink-0"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate text-sm font-medium">{asset.metadata.symbol}</span>
                      {(asset.source === 'custom' || asset.source === 'detected') && (
                        <span className="rounded bg-white/8 px-1.5 py-0.5 text-[9px] text-muted">
                          {t(
                            asset.source === 'detected' ? 'networks.detected' : 'send.customToken'
                          )}
                        </span>
                      )}
                    </div>
                    <p className="truncate text-xs text-muted">
                      {chainName}
                      {(asset.source === 'custom' || asset.source === 'detected') && (
                        <>
                          {' · '}
                          {formatSortAddress(asset.reference)}
                        </>
                      )}
                    </p>
                  </div>
                  <button
                    type="button"
                    disabled={visibilityInProgress === asset.assetId}
                    role="switch"
                    aria-checked={visible}
                    aria-label={t(visible ? 'networks.disableToken' : 'networks.enableToken', {
                      symbol: asset.metadata.symbol,
                      network: chainName
                    })}
                    onClick={() => void setVisible(asset, !visible)}
                    className="flex shrink-0 items-center justify-center rounded-lg disabled:cursor-wait disabled:opacity-50"
                  >
                    {visibilityInProgress === asset.assetId ? (
                      <Icon
                        icon="lucide:loader-circle"
                        className="size-5 animate-spin text-primary"
                      />
                    ) : (
                      <Switch checked={visible} size="sm" />
                    )}
                  </button>
                  {asset.removableAsset && !asset.catalogAsset && (
                    <button
                      type="button"
                      aria-label={t('networks.removeNamed', { name: asset.metadata.symbol })}
                      onClick={() => setRemoving(asset.removableAsset ?? null)}
                      className="flex size-8 shrink-0 items-center justify-center rounded-lg text-muted transition-colors hover:bg-destructive/10 hover:text-destructive"
                    >
                      <Icon icon="lucide:trash-2" className="size-4" />
                    </button>
                  )}
                </div>
              )
            })}
          </div>
        )}
      </div>

      <Dialog
        open={removing !== null}
        onOpenChange={open => !open && !removeInProgress && setRemoving(null)}
      >
        <DialogContent position="bottom">
          <DialogHeader>
            <DialogTitle>
              {t('networks.confirmRemoval', { name: removing?.metadata.symbol ?? '' })}
            </DialogTitle>
            <DialogDescription>{t('networks.removeTokenDescription')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" disabled={removeInProgress} onClick={() => setRemoving(null)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="destructive"
              isLoading={removeInProgress}
              onClick={() => void remove()}
            >
              {t('common.remove')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

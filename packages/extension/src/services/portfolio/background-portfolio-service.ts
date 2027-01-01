import type { PortfolioChainView, PortfolioReadModel } from '@/core/portfolio'
import {
  balanceRetryDelay,
  CONFIRMATION_CHECKS_MS,
  FOCUSED_BALANCE_INTERVAL_MS,
  PORTFOLIO_AUTOMATIC_REFRESH_MAX_AGE_MS,
  portfolioChainRefreshAt
} from '@/core/portfolio/refresh-policy'
import type { StorageV2GenerationId } from '@/core/storage/storage-v2-types'
import type {
  PortfolioInvalidationDomain,
  PortfolioInvalidationMarker
} from '@/infrastructure/persistence/repositories'
import type { Network } from '@/types/wallet'
import type { TransactionPortfolioInvalidation } from '@/infrastructure/persistence/repositories/transaction-portfolio-invalidation'
import type { UnifiedPortfolioCoordinator } from './unified-portfolio-coordinator'

interface RefreshOptions {
  readonly automatic?: boolean
  readonly refreshConfidential?: boolean
  readonly confirmed?: TransactionPortfolioInvalidation['confirmed']
}

interface BackgroundPortfolioScope {
  readonly network: Network
  readonly generationId: StorageV2GenerationId
  readonly keyDomainId: string
  readonly accountId: string
  readonly runtimeKey: string
}

type PortfolioInvalidationScope = Pick<
  BackgroundPortfolioScope,
  'network' | 'keyDomainId' | 'accountId'
>

export interface BackgroundPortfolioServiceOptions {
  readonly coordinator: Pick<
    UnifiedPortfolioCoordinator,
    'readCachedActive' | 'refreshActive' | 'readerFor'
  >
  readonly readScope: () => Promise<BackgroundPortfolioScope | null>
  readonly enrich: (
    model: PortfolioReadModel,
    refresh: false | 'if-stale' | true
  ) => Promise<PortfolioReadModel>
  readonly onUpdated: (model: PortfolioReadModel) => void | Promise<void>
  readonly onProgress?: (scope: BackgroundPortfolioScope) => void
  readonly schedule?: {
    readonly isFocused: (scope: BackgroundPortfolioScope, chainId: string) => boolean
    readonly wakeAt: (time: number) => void
  }
  readonly onDispose?: () => void
  readonly markStale: (
    scope: PortfolioInvalidationScope,
    chainIds: readonly string[],
    domain: PortfolioInvalidationDomain
  ) => Promise<void>
  readonly readInvalidations: (
    scope: BackgroundPortfolioScope
  ) => Promise<readonly PortfolioInvalidationMarker[]>
  readonly acknowledgeInvalidations: (
    scope: BackgroundPortfolioScope,
    markers: readonly PortfolioInvalidationMarker[]
  ) => Promise<void>
  readonly now?: () => number
}

interface InFlightChainRefresh {
  readonly promise: Promise<boolean>
  readonly markerRevision: number
}

interface ScheduledChainRefresh extends InFlightChainRefresh {
  readonly resolve: (succeeded: boolean) => void
  blockHeight?: number
  owner?: symbol
}

function scopeKey(scope: BackgroundPortfolioScope): string {
  return JSON.stringify([
    scope.network,
    scope.generationId,
    scope.keyDomainId,
    scope.accountId,
    scope.runtimeKey
  ])
}

function matchesModel(
  model: PortfolioReadModel | null,
  scope: BackgroundPortfolioScope
): model is PortfolioReadModel {
  return model?.scope.keyDomainId === scope.keyDomainId && model.scope.accountId === scope.accountId
}

function modelFingerprint(model: PortfolioReadModel): string {
  return JSON.stringify(model)
}

function authorityUpdatedAfter(
  model: PortfolioReadModel,
  marker: PortfolioInvalidationMarker,
  coordinator: BackgroundPortfolioServiceOptions['coordinator']
): boolean {
  if (marker.domain === 'confidential') {
    return Boolean(
      model.confidential?.status === 'ready' &&
      model.confidential.freshness === 'fresh' &&
      (model.confidential.updatedAt ?? 0) > marker.invalidatedAt
    )
  }
  const chain = model.chains.find(item => item.chain.id === marker.chainId)
  const reader = coordinator.readerFor(marker.chainId)
  if (!chain || !reader?.refreshActiveSource || reader.refreshInvalidatedSource) return false
  return Boolean(
    chain?.status === 'ready' && chain.assets.some(asset => asset.updatedAt > marker.invalidatedAt)
  )
}

function applyInvalidationFreshness(
  model: PortfolioReadModel,
  markers: readonly PortfolioInvalidationMarker[],
  coordinator: BackgroundPortfolioServiceOptions['coordinator']
): PortfolioReadModel {
  const staleChains = new Set(
    markers.flatMap(marker =>
      marker.domain === 'chain' &&
      model.chains.some(chain => chain.chain.id === marker.chainId) &&
      !authorityUpdatedAfter(model, marker, coordinator)
        ? [marker.chainId]
        : []
    )
  )
  const staleConfidential = markers.some(
    marker => marker.domain === 'confidential' && !authorityUpdatedAfter(model, marker, coordinator)
  )
  if (staleChains.size === 0 && !staleConfidential) return model
  return Object.freeze({
    ...model,
    status: staleChains.size > 0 && model.status === 'ready' ? 'partial' : model.status,
    chains: Object.freeze(
      model.chains.map(chain =>
        staleChains.has(chain.chain.id)
          ? Object.freeze({
              ...chain,
              status: chain.status === 'ready' ? ('partial' as const) : chain.status,
              assets: Object.freeze(
                chain.assets.map(asset => Object.freeze({ ...asset, freshness: 'stale' as const }))
              )
            })
          : chain
      )
    ),
    assets: Object.freeze(
      model.assets.map(asset =>
        staleChains.has(asset.asset.chainId)
          ? Object.freeze({ ...asset, freshness: 'stale' as const })
          : asset
      )
    ),
    ...(staleConfidential && model.confidential
      ? { confidential: Object.freeze({ ...model.confidential, freshness: 'stale' as const }) }
      : {})
  })
}

export class BackgroundPortfolioService {
  private disposed = false
  private readonly inFlight = new Map<string, ScheduledChainRefresh>()
  private readonly retries = new Map<string, { attempt: number; at: number }>()
  private readonly refreshedAt = new Map<string, number>()
  private readonly confirmations = new Map<
    string,
    { start: number; at: number; blockHeight?: number }
  >()
  private readonly published = new Map<string, string>()

  constructor(private readonly options: BackgroundPortfolioServiceOptions) {}

  supportsTokenDiscovery(model: PortfolioReadModel): boolean {
    return model.chains.some(
      ({ chain }) => this.options.coordinator.readerFor(chain.id)?.supportsTokenDiscovery
    )
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.options.onDispose?.()
    this.retries.clear()
    this.refreshedAt.clear()
    this.confirmations.clear()
    this.published.clear()
  }

  async isActiveAccount(scope: {
    readonly keyDomainId: string
    readonly accountId: string
  }): Promise<boolean> {
    if (this.disposed) return false
    const active = await this.options.readScope()
    return (
      !this.disposed &&
      active?.keyDomainId === scope.keyDomainId &&
      active.accountId === scope.accountId
    )
  }

  async readCachedActive(): Promise<PortfolioReadModel | null> {
    if (this.disposed) return null
    const scope = await this.options.readScope()
    if (!scope) return null
    const model = await this.options.coordinator.readCachedActive()
    if (!matchesModel(model, scope) || !(await this.isCurrent(scope))) return null
    const enriched = await this.options.enrich(model, false)
    if (!matchesModel(enriched, scope) || !(await this.isCurrent(scope))) return null
    const markers = await this.options.readInvalidations(scope)
    if (!(await this.isCurrent(scope))) return null
    const satisfied = markers.filter(marker =>
      authorityUpdatedAfter(enriched, marker, this.options.coordinator)
    )
    if (satisfied.length > 0) {
      await this.options.acknowledgeInvalidations(scope, satisfied)
    }
    return applyInvalidationFreshness(enriched, markers, this.options.coordinator)
  }

  async refreshActive(
    chainIds?: readonly string[],
    options: RefreshOptions = {}
  ): Promise<PortfolioReadModel | null> {
    return this.refreshActiveWithFollowup(chainIds, options, true)
  }

  private async refreshActiveWithFollowup(
    chainIds: readonly string[] | undefined,
    options: RefreshOptions,
    allowFollowup: boolean
  ): Promise<PortfolioReadModel | null> {
    if (this.disposed) return null
    const scope = await this.options.readScope()
    if (!scope) return null
    const before = await this.options.coordinator.readCachedActive()
    if (!matchesModel(before, scope) || !(await this.isCurrent(scope))) return null
    const previous = await this.options.enrich(before, false)
    if (!matchesModel(previous, scope) || !(await this.isCurrent(scope))) return null
    const invalidated = await this.options.readInvalidations(scope)
    if (!(await this.isCurrent(scope))) return null
    const now = this.now()
    const selected = before.chains.flatMap(chain => {
      const id = chain.chain.id
      if (
        !this.options.coordinator.readerFor(id)?.refreshActiveSource ||
        (chainIds && !chainIds.includes(id))
      )
        return []
      const key = `${scopeKey(scope)}:${id}`
      if (options.confirmed?.chainId === id) {
        const pendingHeight = this.confirmations.get(key)?.blockHeight
        const height = options.confirmed.blockHeight
        this.confirmations.set(key, {
          start: now,
          at: now,
          blockHeight:
            pendingHeight === undefined || height === undefined
              ? height
              : Math.max(height, pendingHeight)
        })
      }
      if (!options.automatic || this.inFlight.has(key)) return [id]
      const stale = invalidated.some(marker => marker.domain === 'chain' && marker.chainId === id)
      if (stale && !allowFollowup) return [id]
      const due = this.nextRefresh(scope, key, chain, stale)
      if (due <= now) return [id]
      this.options.schedule?.wakeAt(due)
      return []
    })
    const batchId = Symbol()
    const scheduled = new Map<string, ScheduledChainRefresh>()
    const markerRevision = (chainId: string) =>
      invalidated.reduce(
        (revision, marker) =>
          marker.domain === 'chain' && marker.chainId === chainId
            ? Math.max(revision, marker.revision)
            : revision,
        0
      )
    const tracked: InFlightChainRefresh[] = selected.map(chainId => {
      const key = `${scopeKey(scope)}:${chainId}`
      const pending = this.inFlight.get(key)
      if (pending) {
        if (chainIds && !pending.owner) {
          pending.owner = batchId
          scheduled.set(chainId, pending)
        }
        return pending
      }
      let resolve!: ScheduledChainRefresh['resolve']
      const promise = new Promise<boolean>(complete => {
        resolve = complete
      })
      const entry: ScheduledChainRefresh = {
        promise,
        resolve,
        markerRevision: markerRevision(chainId),
        owner: chainIds ? batchId : undefined
      }
      this.inFlight.set(key, entry)
      scheduled.set(chainId, entry)
      return entry
    })
    if (scheduled.size > 0) {
      const invalidatedChainIds = new Set(
        invalidated.filter(marker => marker.domain === 'chain').map(marker => marker.chainId)
      )
      void this.refreshBatch(scope, batchId, scheduled, invalidatedChainIds)
    }
    const results = await Promise.all(tracked.map(entry => entry.promise))
    if (!(await this.isCurrent(scope))) return null
    const current = await this.options.coordinator.readCachedActive()
    if (!matchesModel(current, scope) || !(await this.isCurrent(scope))) return null
    const refreshConfidential = options.refreshConfidential !== false
    const confidentialMarkers = refreshConfidential
      ? invalidated.filter(
          marker =>
            marker.domain === 'confidential' &&
            (chainIds === undefined || chainIds.includes(marker.chainId))
        )
      : []
    const confidentialRefresh =
      refreshConfidential &&
      (confidentialMarkers.length > 0 || (chainIds === undefined && ('if-stale' as const)))
    const refreshed = await this.options.enrich(current, confidentialRefresh)
    if (!matchesModel(refreshed, scope) || !(await this.isCurrent(scope))) return null
    const latestInvalidations = await this.options.readInvalidations(scope)
    if (!(await this.isCurrent(scope))) return null
    const newerChains = selected.filter((chainId, index) =>
      latestInvalidations.some(
        marker =>
          marker.domain === 'chain' &&
          marker.chainId === chainId &&
          marker.revision > (tracked[index]?.markerRevision ?? 0)
      )
    )
    const newerConfidential = latestInvalidations.flatMap(marker => {
      if (
        !refreshConfidential ||
        marker.domain !== 'confidential' ||
        (chainIds && !chainIds.includes(marker.chainId))
      ) {
        return []
      }
      const previousMarker = invalidated.find(
        item => item.domain === 'confidential' && item.chainId === marker.chainId
      )
      return marker.revision > (previousMarker?.revision ?? 0) ? [marker.chainId] : []
    })
    if (allowFollowup && (newerChains.length > 0 || newerConfidential.length > 0)) {
      return this.refreshActiveWithFollowup(
        [...new Set([...newerChains, ...newerConfidential])],
        { automatic: true, refreshConfidential },
        false
      )
    }
    const successfulChains = new Set(selected.filter((_, index) => results[index] === true))
    const acknowledged = invalidated.filter(marker => {
      if (marker.domain === 'confidential') {
        return (
          confidentialMarkers.includes(marker) &&
          authorityUpdatedAfter(refreshed, marker, this.options.coordinator)
        )
      }
      const reader = this.options.coordinator.readerFor(marker.chainId)
      if (
        reader?.refreshInvalidatedSource &&
        !refreshed.chains.some(item => item.chain.id === marker.chainId && item.status === 'ready')
      )
        return false
      const index = selected.indexOf(marker.chainId)
      return (
        successfulChains.has(marker.chainId) &&
        index >= 0 &&
        (tracked[index]?.markerRevision ?? 0) >= marker.revision
      )
    })
    if (acknowledged.length > 0) {
      await this.options.acknowledgeInvalidations(scope, acknowledged)
    }
    const remaining = await this.options.readInvalidations(scope)
    if (!(await this.isCurrent(scope))) return null
    const visible = applyInvalidationFreshness(refreshed, remaining, this.options.coordinator)
    const fingerprint = modelFingerprint(visible)
    const confidentialChanged =
      JSON.stringify(previous.confidential) !== JSON.stringify(refreshed.confidential)
    if (
      (selected.length > 0 || confidentialChanged) &&
      fingerprint !==
        modelFingerprint(
          applyInvalidationFreshness(previous, invalidated, this.options.coordinator)
        ) &&
      fingerprint !== this.published.get(scopeKey(scope))
    ) {
      this.published.set(scopeKey(scope), fingerprint)
      await Promise.resolve(this.options.onUpdated(visible)).catch(() => {})
    }
    return visible
  }

  async invalidate(
    scope: PortfolioInvalidationScope,
    chainIds: readonly string[],
    options: Readonly<{ domain?: PortfolioInvalidationDomain; refresh?: boolean }> = {}
  ): Promise<PortfolioReadModel | null> {
    if (this.disposed) return null
    const domain = options.domain ?? 'chain'
    await this.options.markStale(scope, chainIds, domain)
    if (options.refresh === false) return null
    const active = await this.options.readScope()
    if (
      !active ||
      active.network !== scope.network ||
      active.keyDomainId !== scope.keyDomainId ||
      active.accountId !== scope.accountId
    ) {
      return null
    }
    return this.refreshActive(chainIds, { automatic: domain === 'confidential' })
  }

  private nextRefresh(
    scope: BackgroundPortfolioScope,
    key: string,
    chain: PortfolioChainView,
    stale = false
  ): number {
    const interval = this.options.schedule?.isFocused(scope, chain.chain.id)
      ? FOCUSED_BALANCE_INTERVAL_MS
      : PORTFOLIO_AUTOMATIC_REFRESH_MAX_AGE_MS
    const success = this.refreshedAt.get(key)
    let due = portfolioChainRefreshAt(chain, interval)
    if (chain.status === 'ready' && due > 0) {
      if (success !== undefined) due = success + interval
      else if (!chain.assets.length) due = 0
    }
    due = this.retries.get(key)?.at ?? (stale ? 0 : due)
    const confirmation = this.confirmations.get(key)
    return confirmation ? Math.min(due, confirmation.at) : due
  }

  private async refreshBatch(
    scope: BackgroundPortfolioScope,
    batchId: symbol,
    scheduled: ReadonlyMap<string, ScheduledChainRefresh>,
    invalidatedChainIds: ReadonlySet<string>
  ): Promise<void> {
    const complete = (chainId: string, chain?: PortfolioChainView, current = true) => {
      const entry = scheduled.get(chainId)
      const key = `${scopeKey(scope)}:${chainId}`
      if (!entry || (entry.owner && entry.owner !== batchId) || this.inFlight.get(key) !== entry) {
        return
      }
      this.inFlight.delete(key)
      const succeeded = current && chain?.status === 'ready'
      if (current) {
        const now = this.now()
        const confirmation = this.confirmations.get(key)
        if (confirmation) {
          const caughtUp =
            succeeded &&
            entry.blockHeight !== undefined &&
            confirmation.blockHeight !== undefined &&
            entry.blockHeight >= confirmation.blockHeight
          const next = CONFIRMATION_CHECKS_MS.map(delay => confirmation.start + delay).find(
            time => time > now
          )
          if (caughtUp || next === undefined) this.confirmations.delete(key)
          else confirmation.at = next
        }
        if (succeeded) {
          this.retries.delete(key)
          this.refreshedAt.set(key, now)
          this.options.schedule?.wakeAt(this.nextRefresh(scope, key, chain))
          if (this.inFlight.size > 0) {
            this.options.onProgress?.(scope)
          }
        } else {
          const attempt = this.retries.get(key)?.attempt ?? 0
          const at = now + balanceRetryDelay(attempt)
          this.retries.set(key, { attempt: attempt + 1, at })
          this.options.schedule?.wakeAt(Math.min(at, this.confirmations.get(key)?.at ?? Infinity))
        }
      }
      entry.resolve(succeeded)
    }
    try {
      const model = await this.options.coordinator.refreshActive([...scheduled.keys()], {
        invalidatedChainIds,
        trackBlockHeight: chainId =>
          this.confirmations.get(`${scopeKey(scope)}:${chainId}`)?.blockHeight !== undefined,
        claimChainRefresh: chainId => {
          const entry = scheduled.get(chainId)
          if (!entry || (entry.owner && entry.owner !== batchId)) return false
          entry.owner = batchId
          return true
        },
        onChainRefreshed: (chainId, chain, blockHeight) => {
          const entry = scheduled.get(chainId)
          if (entry) entry.blockHeight = blockHeight
          void this.isCurrent(scope)
            .then(current => complete(chainId, chain, current))
            .catch(() => complete(chainId, undefined, false))
        }
      })
      const current = matchesModel(model, scope) && (await this.isCurrent(scope))
      for (const chainId of scheduled.keys()) {
        complete(
          chainId,
          model?.chains.find(item => item.chain.id === chainId),
          current
        )
      }
    } catch (error) {
      console.error('[Portfolio] Chain refresh batch failed:', error)
      for (const chainId of scheduled.keys()) complete(chainId)
    }
  }

  private async isCurrent(expected: BackgroundPortfolioScope): Promise<boolean> {
    if (this.disposed) return false
    const current = await this.options.readScope()
    return !this.disposed && current !== null && scopeKey(current) === scopeKey(expected)
  }

  private now(): number {
    return (this.options.now ?? Date.now)()
  }
}

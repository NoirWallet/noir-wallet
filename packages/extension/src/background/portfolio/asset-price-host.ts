import {
  ASSET_PRICE_FRESH_MS,
  ASSET_PRICE_QUOTE_SOURCES,
  assetPriceAgeTimestamp,
  isBatchPrice,
  findAssetPrice,
  isFreshWalletAssetPrice,
  MAXIMUM_ASSET_PRICE_ITEMS,
  normalizePriceAssetId,
  type AssetPriceQuote,
  type AssetPriceReadModel
} from '@/core/prices/asset-price'
import {
  ASSET_PRICE_ALARM,
  ASSET_PRICE_CHECK_MS,
  parseAssetPricePortMessage,
  type AssetPricePortMessage,
  type AssetPriceSnapshot
} from '@/core/prices/asset-price-channel'
import {
  UnsupportedAssetMarketHistoryError,
  isAssetMarketHistoryRange,
  type AssetMarketHistoryRange,
  type AssetMarketHistoryReadModel
} from '@/core/prices/asset-market-history'
import type { AssetDefinitionInput } from '@/core/chains/registry'
import type { IntentsProtocolAssetPriceMapping } from '@/core/prices/asset-market-mappings'
import type { EvmNetworkConfig } from '@/config/networks'
import {
  agePrimaryQuote,
  resolveAssetPriceSnapshot,
  type CatalogPriceObservation
} from '@/core/prices/asset-price-snapshot'
import { ChromeAssetPriceCacheScope } from '@/store/price/chrome-asset-price-cache-scope'
import { ChromeUserAssetDexPoolCacheRepository } from '@/store/price/chrome-user-asset-pool-cache'
import type { Network } from '@/types'
import type { PortfolioReadModel } from '@/core/portfolio'
import { needsPortfolioPriceRecovery } from '@/core/portfolio/portfolio-fiat'
import { RetryScheduler } from '@/lib/retry-scheduler'
import { getRecoveryDelayMs } from '@/core/portfolio/recovery'
import {
  MAINNET_FAST_PRICE_ASSET_IDS,
  supportsBatchPrice
} from '@/core/prices/batch-price-identity'
import { BatchPriceRequests, FAST_PRICE_INTERVAL_MS } from '@/services/market/batch-price-cache'

interface AssetPriceSources {
  readCached(): Promise<AssetPriceReadModel>
  refresh(assetId?: string): Promise<AssetPriceReadModel>
}

export interface AssetPriceStoreConfiguration {
  readonly userEvmAssets?: readonly AssetDefinitionInput[]
  readonly protocolAssets?: readonly AssetDefinitionInput[]
  readonly protocolPriceMappings?: readonly IntentsProtocolAssetPriceMapping[]
  readonly customEvmNetworks?: readonly EvmNetworkConfig[]
}

interface AssetMarketHistoryReader {
  supportsAsset(assetId: string): boolean
  getAvailableRanges(assetId: string): readonly AssetMarketHistoryRange[]
  readCached(
    assetId: string,
    range: AssetMarketHistoryRange
  ): Promise<AssetMarketHistoryReadModel | null>
  refresh(
    assetId: string,
    range: AssetMarketHistoryRange
  ): Promise<AssetMarketHistoryReadModel | null>
}

export interface AssetPriceStoreOptions {
  readonly createRuntime: (
    configuration: AssetPriceStoreConfiguration,
    scope: ChromeAssetPriceCacheScope,
    poolCache: ChromeUserAssetDexPoolCacheRepository,
    isCurrent: () => boolean,
    readBatch?: BatchPriceRequests['read']
  ) => { prices: AssetPriceSources; history: AssetMarketHistoryReader }
  readonly readCatalog?: () => readonly CatalogPriceObservation[]
  readonly subscribeCatalog?: (listener: () => void) => void
  readonly readSwapPrice?: (
    assetId: string,
    decimals: number,
    now: () => number
  ) => Promise<AssetPriceQuote | null>
  readonly readBatchPrices?: (ids: readonly string[]) => Promise<readonly AssetPriceQuote[]>
  readonly readPortfolio?: () => Promise<PortfolioReadModel | null>
  readonly now?: () => number
}

type AssetMarketHistoryResponse =
  | {
      result: AssetMarketHistoryReadModel | null
      availableRanges: readonly AssetMarketHistoryRange[]
    }
  | { status: 'unsupported' }
  | { error: string }

interface SwapPriceLookup {
  readonly retryAt: number
  readonly quote: AssetPriceQuote | null
}

const MAXIMUM_SWAP_PRICE_CACHE_ITEMS = 64
const SWAP_PRICE_RETRY_MS = 60_000

type VisiblePriceDemand = Extract<AssetPricePortMessage, { kind: 'demand' }>

export class AssetPriceStore {
  private sources!: AssetPriceSources
  private history!: AssetMarketHistoryReader
  private poolCache!: ChromeUserAssetDexPoolCacheRepository
  private readonly now: () => number
  private generation = 0
  private tail: Promise<unknown> = Promise.resolve()
  private hydration: Promise<unknown> = Promise.resolve()
  private readonly refreshes = new Map<string, Promise<AssetPriceReadModel | null>>()
  private readonly swapPriceCache = new Map<string, SwapPriceLookup>()
  private readonly swapPriceRequests = new Map<string, Promise<AssetPriceReadModel | null>>()
  private readonly ports = new Map<chrome.runtime.Port, VisiblePriceDemand | null>()
  private batchRequests?: BatchPriceRequests
  private readonly visibleQuotes = new Map<string, AssetPriceQuote>()
  private fastTimer?: ReturnType<typeof setInterval>
  private fastAssetIds = new Set<string>()
  private readonly pendingSpotAssetIds = new Set<string>()
  private readonly recovery = new RetryScheduler(
    () => this.recoverVisiblePrices(),
    getRecoveryDelayMs
  )
  private snapshot: AssetPriceSnapshot
  private primary: AssetPriceReadModel | null = null
  private serializedPrices = ''
  private alarmQueue: Promise<void> = Promise.resolve()

  constructor(
    private readonly network: Network,
    private readonly options: AssetPriceStoreOptions
  ) {
    this.now = options.now ?? Date.now
    this.snapshot = Object.freeze({ network, revision: 0, prices: null })
    this.configure({})
    options.subscribeCatalog?.(() => {
      void Promise.resolve()
        .then(() => this.catalogChanged())
        .catch(() => {})
    })
  }

  configure(configuration: AssetPriceStoreConfiguration): void {
    this.recovery.reset()
    const generation = this.generation + 1
    const isCurrent = () => generation === this.generation
    const scope = new ChromeAssetPriceCacheScope(this.network, isCurrent)
    const poolCache = new ChromeUserAssetDexPoolCacheRepository(scope)
    const batchRequests =
      this.network === 'mainnet' && this.options.readBatchPrices
        ? new BatchPriceRequests(this.options.readBatchPrices, this.now)
        : undefined
    this.batchRequests = batchRequests
    const { prices, history } = this.options.createRuntime(
      configuration,
      scope,
      poolCache,
      isCurrent,
      batchRequests && (ids => batchRequests.read(ids))
    )
    this.generation = generation
    this.sources = prices
    this.history = history
    this.poolCache = poolCache
    this.swapPriceRequests.clear()
    this.swapPriceCache.clear()
    this.visibleQuotes.clear()
    this.pendingSpotAssetIds.clear()
    this.primary = null
    this.tail = Promise.resolve()
    this.refreshes.clear()
    this.hydration = this.enqueue(generation, sources => sources.readCached())
    this.refreshSpotPrices([...this.fastAssetIds])
    if (this.hasVisibleConsumer()) this.refreshVisiblePrices()
  }

  async readCached(): Promise<AssetPriceReadModel> {
    await this.hydration
    this.catalogChanged()
    return this.snapshot.prices ?? resolveAssetPriceSnapshot(null, [], this.now())
  }

  private catalogChanged(): void {
    if (this.snapshot.prices) this.publish(this.primary)
  }

  async getMarketHistory(
    assetId: unknown,
    range: unknown,
    action: unknown
  ): Promise<AssetMarketHistoryResponse> {
    if (
      typeof assetId !== 'string' ||
      !isAssetMarketHistoryRange(range) ||
      (action !== 'read' && action !== 'refresh')
    ) {
      return { error: 'Invalid asset market history request' }
    }
    const history = this.history
    try {
      if (!history.supportsAsset(assetId)) return { status: 'unsupported' }
    } catch {
      return { error: 'Invalid asset market history request' }
    }
    try {
      const result =
        action === 'read'
          ? await history.readCached(assetId, range)
          : await history.refresh(assetId, range)
      if (history !== this.history) return { error: 'Asset market history source changed' }
      return { result, availableRanges: history.getAvailableRanges(assetId) }
    } catch (error) {
      if (history !== this.history) return { error: 'Asset market history source changed' }
      return error instanceof UnsupportedAssetMarketHistoryError
        ? { status: 'unsupported' }
        : { error: 'Asset market history unavailable' }
    }
  }

  clearUserAssetPool(assetId: string): Promise<void> {
    return this.poolCache.delete(assetId)
  }

  refresh(assetId?: string): Promise<AssetPriceReadModel | null> {
    const target = assetId === undefined ? undefined : normalizePriceAssetId(assetId)
    const key = target ?? '*'
    const existing = this.refreshes.get(key)
    if (existing) return existing
    const followsFullRefresh = target !== undefined && this.refreshes.has('*')
    const operation = this.enqueue(this.generation, async sources => {
      if (
        followsFullRefresh &&
        isFreshWalletAssetPrice(findAssetPrice(this.snapshot.prices, target), this.now())
      ) {
        return this.primary
      }
      try {
        return await sources.refresh(target)
      } catch {
        return sources.readCached()
      }
    })
    this.refreshes.set(key, operation)
    void operation.then(() => {
      if (this.refreshes.get(key) === operation) this.refreshes.delete(key)
    })
    return operation
  }

  refreshSwapPrice(assetId: string, decimals: number): Promise<AssetPriceReadModel | null> {
    const readPrice = this.options.readSwapPrice
    if (!readPrice) return Promise.resolve(null)
    const key = `${assetId}:${decimals}`
    const now = this.now()
    const current = findAssetPrice(this.snapshot.prices, assetId)
    const cached = this.swapPriceCache.get(key)
    if (
      (current &&
        current.source !== ASSET_PRICE_QUOTE_SOURCES.defiLlama &&
        agePrimaryQuote(current, now)?.freshness === 'fresh') ||
      (cached && now < cached.retryAt)
    ) {
      return Promise.resolve(this.snapshot.prices)
    }
    const existing = this.swapPriceRequests.get(key)
    if (existing) return existing
    const generation = this.generation
    const batchRequests = this.batchRequests
    const operation = (async () => {
      const batch = await batchRequests?.read([assetId])
      if (generation !== this.generation) return null
      if (batch?.[0]) return batch[0]
      return readPrice(assetId, decimals, this.now)
    })()
      .catch(() => null)
      .then(incoming => {
        if (generation !== this.generation) return null
        const previous = cached?.quote
        const quote =
          incoming &&
          (!previous ||
            isBatchPrice(incoming) ||
            assetPriceAgeTimestamp(incoming) >= assetPriceAgeTimestamp(previous))
            ? incoming
            : (previous ?? null)
        const retryAt = Math.max(
          this.now() + SWAP_PRICE_RETRY_MS,
          (quote ? assetPriceAgeTimestamp(quote) : 0) + ASSET_PRICE_FRESH_MS
        )
        this.swapPriceCache.delete(key)
        this.swapPriceCache.set(key, { retryAt, quote })
        if (this.swapPriceCache.size > MAXIMUM_SWAP_PRICE_CACHE_ITEMS) {
          const oldest = this.swapPriceCache.keys().next().value
          if (oldest !== undefined) this.swapPriceCache.delete(oldest)
        }
        this.publish(this.primary)
        return this.snapshot.prices
      })
      .finally(() => {
        if (this.swapPriceRequests.get(key) === operation) this.swapPriceRequests.delete(key)
      })
    this.swapPriceRequests.set(key, operation)
    return operation
  }

  attach(port: chrome.runtime.Port): void {
    this.ports.set(port, null)
    port.onDisconnect.addListener(() => this.detach(port))
    port.onMessage.addListener((message: unknown) => {
      if (!this.ports.has(port)) return
      const request = parseAssetPricePortMessage(message)
      if (request?.network !== this.network) return
      if (request.kind === 'picker') {
        if (this.ports.get(port)?.visible) {
          this.refreshSpotPrices(request.assetIds.filter(supportsBatchPrice), true)
        }
        return
      }
      const wasVisible = this.hasVisibleConsumer()
      this.ports.set(port, request)
      this.updateConsumers(wasVisible)
    })
    this.send(port)
  }

  onAlarm(): void {
    if (this.hasVisibleConsumer()) {
      this.catalogChanged()
      this.refreshVisiblePrices()
    }
    this.updateAlarm()
  }

  onPortfolioChanged(): void {
    if (this.hasVisibleConsumer() && this.options.readPortfolio) this.recovery.schedule()
  }

  private refreshVisiblePrices(): void {
    void this.refresh().then(() => this.onPortfolioChanged())
  }

  private updateConsumers(wasVisible: boolean): void {
    const visible = this.hasVisibleConsumer()
    if (wasVisible !== visible) {
      this.updateAlarm()
      if (visible) {
        this.catalogChanged()
        this.refreshVisiblePrices()
      }
    }
    if (!this.batchRequests) return
    const selected = new Set<string>()
    for (const demand of this.ports.values()) {
      if (!demand?.visible) continue
      if (demand.assets) {
        for (const id of MAINNET_FAST_PRICE_ASSET_IDS) selected.add(id)
      }
      for (const id of demand.swapAssetIds) {
        if (supportsBatchPrice(id)) selected.add(id)
      }
    }
    const added = [...selected].filter(id => !this.fastAssetIds.has(id))
    this.fastAssetIds = selected
    if (!selected.size) {
      clearInterval(this.fastTimer)
      this.fastTimer = undefined
    } else if (this.fastTimer === undefined) {
      this.fastTimer = setInterval(
        () => this.refreshSpotPrices([...this.fastAssetIds], true),
        FAST_PRICE_INTERVAL_MS
      )
    }
    this.refreshSpotPrices(added)
  }

  private refreshSpotPrices(assetIds: readonly string[], force = false): void {
    const requests = this.batchRequests
    const remaining = assetIds.filter(id => !this.pendingSpotAssetIds.has(id))
    if (!requests || remaining.length === 0) return
    for (const id of remaining) this.pendingSpotAssetIds.add(id)
    void requests
      .read(remaining, force)
      .then(quotes => {
        if (requests !== this.batchRequests) return
        for (const quote of quotes) {
          if ((this.visibleQuotes.get(quote.assetId)?.fetchedAt ?? -1) > quote.fetchedAt) continue
          this.visibleQuotes.delete(quote.assetId)
          this.visibleQuotes.set(quote.assetId, quote)
        }
        while (this.visibleQuotes.size > MAXIMUM_ASSET_PRICE_ITEMS) {
          const oldest = this.visibleQuotes.keys().next().value
          if (oldest === undefined) break
          this.visibleQuotes.delete(oldest)
        }
        this.publish(this.primary)
      })
      .catch(() => {})
      .finally(() => {
        if (requests !== this.batchRequests) return
        for (const id of remaining) this.pendingSpotAssetIds.delete(id)
      })
  }

  private async recoverVisiblePrices(): Promise<boolean> {
    const generation = this.generation
    const needsRecovery = async () => {
      if (generation !== this.generation || !this.hasVisibleConsumer()) return false
      const portfolio = await this.options.readPortfolio?.()
      return (
        generation === this.generation &&
        this.hasVisibleConsumer() &&
        needsPortfolioPriceRecovery(portfolio ?? null, this.snapshot.prices)
      )
    }
    if (!(await needsRecovery())) return false
    await this.refresh()
    return needsRecovery()
  }

  private enqueue(
    generation: number,
    load: (sources: AssetPriceSources) => Promise<AssetPriceReadModel | null>
  ): Promise<AssetPriceReadModel | null> {
    const operation = this.tail.then(async () => {
      if (generation !== this.generation) return null
      const primary = await load(this.sources).catch(() => null)
      if (generation !== this.generation) return null
      this.publish(primary ?? this.primary)
      return this.snapshot.prices
    })
    this.tail = operation.catch(() => {})
    return operation.catch(() => null)
  }

  private publish(primary: AssetPriceReadModel | null): void {
    this.primary = primary
    const prices = resolveAssetPriceSnapshot(
      primary,
      this.options.readCatalog?.() ?? [],
      this.now(),
      [...this.swapPriceCache.values()].flatMap(entry => (entry.quote ? [entry.quote] : [])),
      this.visibleQuotes.values()
    )
    const serialized = JSON.stringify(prices)
    if (serialized === this.serializedPrices) return
    this.serializedPrices = serialized
    this.snapshot = Object.freeze({
      network: this.network,
      revision: this.snapshot.revision + 1,
      prices
    })
    for (const port of this.ports.keys()) this.send(port)
  }

  private send(port: chrome.runtime.Port): void {
    try {
      port.postMessage(this.snapshot)
    } catch {
      this.detach(port)
    }
  }

  private detach(port: chrome.runtime.Port): void {
    const wasVisible = this.hasVisibleConsumer()
    if (this.ports.delete(port)) this.updateConsumers(wasVisible)
  }

  private hasVisibleConsumer(): boolean {
    return [...this.ports.values()].some(demand => demand?.visible)
  }

  private updateAlarm(): void {
    this.alarmQueue = this.alarmQueue
      .then(async () => {
        if (!this.hasVisibleConsumer()) {
          this.recovery.reset()
          await chrome.alarms.clear(ASSET_PRICE_ALARM)
        } else if (!(await chrome.alarms.get(ASSET_PRICE_ALARM))) {
          await chrome.alarms.create(ASSET_PRICE_ALARM, { when: this.now() + ASSET_PRICE_CHECK_MS })
        }
      })
      .catch(() => {})
  }
}

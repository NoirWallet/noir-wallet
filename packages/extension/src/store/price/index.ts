import {
  ASSET_PRICE_PORT,
  type AssetPriceDemand,
  type AssetPriceSnapshot
} from '@/core/prices/asset-price-channel'
import {
  findAssetPrice,
  isAssetMarketHistoryRange,
  parseAssetMarketHistoryReadModel,
  parseAssetPriceReadModel,
  type AssetMarketHistoryRange,
  type AssetMarketHistoryReadModel
} from '@/core/prices'
import { isFreshWalletAssetPrice, MAXIMUM_ASSET_PRICE_ITEMS } from '@/core/prices/asset-price'
import type { Network } from '@/types'

type PriceMessenger = (message: Readonly<Record<string, unknown>>) => Promise<unknown>

type AssetMarketHistoryResult =
  | Readonly<{ status: 'unsupported' }>
  | Readonly<{
      status: 'available'
      history: AssetMarketHistoryReadModel | null
      availableRanges: readonly AssetMarketHistoryRange[]
    }>

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function parseAssetMarketHistoryResponse(
  response: unknown,
  assetId: string,
  range: AssetMarketHistoryRange
): AssetMarketHistoryResult {
  if (isRecord(response) && Object.keys(response).length === 1) {
    if (response.status === 'unsupported') return { status: 'unsupported' }
    if (typeof response.error === 'string') throw new Error(response.error)
  }
  if (
    !isRecord(response) ||
    Object.keys(response).length !== 2 ||
    !Object.prototype.hasOwnProperty.call(response, 'result') ||
    !Array.isArray(response.availableRanges) ||
    response.availableRanges.length === 0 ||
    response.availableRanges.length > 6 ||
    !response.availableRanges.every(isAssetMarketHistoryRange) ||
    new Set(response.availableRanges).size !== response.availableRanges.length
  ) {
    throw new Error('Invalid asset market history response')
  }
  const availableRanges = Object.freeze([
    ...response.availableRanges
  ]) as readonly AssetMarketHistoryRange[]
  if (response.result === null) return { status: 'available', history: null, availableRanges }
  const history = parseAssetMarketHistoryReadModel(response.result)
  if (history.assetId !== assetId || history.range !== range) {
    throw new Error('Asset market history response does not match the request')
  }
  return { status: 'available', history, availableRanges }
}

function parseAssetPriceSnapshot(value: unknown): AssetPriceSnapshot {
  if (!isRecord(value)) throw new Error('Invalid asset price snapshot')
  const { network, revision, prices } = value
  if (
    (network !== 'mainnet' && network !== 'testnet') ||
    typeof revision !== 'number' ||
    !Number.isSafeInteger(revision) ||
    revision < 0
  )
    throw new Error('Invalid asset price snapshot')
  return Object.freeze({
    network,
    revision,
    prices: prices === null ? null : parseAssetPriceReadModel(prices)
  })
}

export class AssetPriceClient {
  private snapshot: AssetPriceSnapshot | null = null
  private closeConnection: (() => void) | undefined
  private notifyDemand: (() => void) | undefined
  private demandQueued = false
  private reconnect: ReturnType<typeof setTimeout> | undefined
  private readonly listeners = new Set<() => void>()
  private readonly fastRegistrations = new Set<readonly string[]>()
  private readonly historyRequests = new Map<string, Promise<AssetMarketHistoryResult>>()

  constructor(private readonly sendMessage: PriceMessenger) {}

  private requestHistory(
    assetId: string,
    range: AssetMarketHistoryRange,
    action: 'read' | 'refresh'
  ) {
    const key = JSON.stringify([assetId, range, action])
    const current = this.historyRequests.get(key)
    if (current) return current
    const request = Promise.resolve()
      .then(() => this.sendMessage({ type: 'GET_ASSET_MARKET_HISTORY', assetId, range, action }))
      .then(response => parseAssetMarketHistoryResponse(response, assetId, range))
      .finally(() => this.historyRequests.delete(key))
    this.historyRequests.set(key, request)
    return request
  }

  async loadHistory(
    assetId: string,
    range: AssetMarketHistoryRange,
    onCached: (result: AssetMarketHistoryResult) => void
  ): Promise<AssetMarketHistoryResult> {
    const cached = await this.requestHistory(assetId, range, 'read').catch(() => null)
    if (cached) {
      if (cached.status === 'unsupported' || !cached.availableRanges.includes(range)) return cached
      if (cached.history?.freshness === 'fresh') return cached
      if (cached.history) onCached(cached)
    }
    try {
      const latest = await this.requestHistory(assetId, range, 'refresh')
      return latest.status === 'available' && !latest.history && cached?.history ? cached : latest
    } catch (error) {
      if (cached?.history) return cached
      throw error
    }
  }

  getSnapshot = () => this.snapshot

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    this.connect()
    return () => {
      this.listeners.delete(listener)
      this.disconnectIfUnused()
    }
  }

  registerFastAssets = (assetIds: readonly string[]): (() => void) => {
    if (assetIds.length === 0) return () => {}
    const registration = [...assetIds]
    this.fastRegistrations.add(registration)
    this.connect()
    this.queueDemand()
    return () => {
      if (!this.fastRegistrations.delete(registration)) return
      this.disconnectIfUnused()
      this.queueDemand()
    }
  }

  private hasConsumers(): boolean {
    return this.listeners.size > 0 || this.fastRegistrations.size > 0
  }

  private disconnectIfUnused(): void {
    if (this.hasConsumers()) return
    this.closeConnection?.()
    clearTimeout(this.reconnect)
    this.reconnect = undefined
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.resume)
    }
  }

  private queueDemand(): void {
    if (this.demandQueued || !this.notifyDemand) return
    this.demandQueued = true
    queueMicrotask(() => {
      this.demandQueued = false
      this.notifyDemand?.()
    })
  }

  async refresh(network: Network, assetId?: string) {
    return this.readRefreshResponse({
      type: 'REFRESH_ASSET_PRICES',
      network,
      ...(assetId ? { assetId } : {})
    })
  }

  async refreshSwapPrice(network: Network, assetId: string, swapTokenDecimals: number) {
    return this.readRefreshResponse({
      type: 'REFRESH_ASSET_PRICES',
      network,
      assetId,
      swapTokenDecimals
    })
  }

  private async readRefreshResponse(message: Record<string, unknown>) {
    const response = await this.sendMessage(message)
    if (
      !response ||
      typeof response !== 'object' ||
      !('result' in response) ||
      Object.keys(response).length !== 1
    ) {
      throw new Error('Invalid asset price response')
    }
    return response.result === null ? null : parseAssetPriceReadModel(response.result)
  }

  async readFreshUsdPrice(network: Network, assetId: string): Promise<string | null> {
    const current = this.snapshot?.network === network ? this.snapshot.prices : null
    const cached = findAssetPrice(current, assetId)
    if (isFreshWalletAssetPrice(cached)) return cached.priceUsd
    const quote = findAssetPrice(await this.refresh(network, assetId), assetId)
    return isFreshWalletAssetPrice(quote) ? quote.priceUsd : null
  }

  private connect(): void {
    if (
      this.closeConnection ||
      this.reconnect ||
      !this.hasConsumers() ||
      typeof document === 'undefined'
    ) {
      return
    }
    document.removeEventListener('visibilitychange', this.resume)
    const port = chrome.runtime.connect({ name: ASSET_PRICE_PORT })
    let revision = -1
    let lastDemand: string | undefined
    const notify = () => {
      if (this.closeConnection !== close || revision === -1) return
      const visible = document.visibilityState === 'visible'
      const assetIds = visible
        ? [...new Set([...this.fastRegistrations].flat())]
            .sort()
            .slice(0, MAXIMUM_ASSET_PRICE_ITEMS)
        : []
      const demand: AssetPriceDemand = { visible, assetIds }
      const serializedDemand = JSON.stringify(demand)
      if (serializedDemand === lastDemand) return
      try {
        port.postMessage(demand)
        lastDemand = serializedDemand
      } catch {}
    }
    const detach = () => {
      this.closeConnection = undefined
      this.notifyDemand = undefined
      document.removeEventListener('visibilitychange', notify)
    }
    const close = () => {
      detach()
      port.disconnect()
    }
    this.closeConnection = close
    this.notifyDemand = notify
    port.onMessage.addListener((message: unknown) => {
      if (this.closeConnection !== close) return
      try {
        const incoming = parseAssetPriceSnapshot(message)
        if (incoming.revision <= revision) return
        const firstSnapshot = revision === -1
        revision = incoming.revision
        if (firstSnapshot) notify()
        if (incoming.prices === null && this.snapshot?.network === incoming.network) return
        this.snapshot = incoming
        this.listeners.forEach(listener => listener())
      } catch {}
    })
    document.addEventListener('visibilitychange', notify)
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError
      if (this.closeConnection !== close) return
      detach()
      if (this.hasConsumers()) {
        this.reconnect = setTimeout(() => {
          this.reconnect = undefined
          if (document.visibilityState === 'visible') this.connect()
          else document.addEventListener('visibilitychange', this.resume)
        }, 1_000)
      }
    })
  }

  private resume = () => {
    if (document.visibilityState === 'visible') this.connect()
  }
}

export const assetPriceClient = new AssetPriceClient(message => chrome.runtime.sendMessage(message))

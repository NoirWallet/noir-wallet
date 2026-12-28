import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import {
  findAssetPrice,
  type AssetPriceReadModel,
  type AssetMarketHistoryRange,
  type AssetMarketHistoryReadModel
} from '@/core/prices'
import { getZcashChainId } from '@/core/chains/registry'
import type { Network } from '@/types'
import { assetPriceClient } from '@/services/market'
import type { AssetPriceDemand } from '@/core/prices/asset-price-channel'

const noSubscription = () => () => {}

export function useAssetPrices(network: Network, enabled = true, demand?: AssetPriceDemand) {
  const snapshot = useSyncExternalStore(
    enabled ? assetPriceClient.subscribe : noSubscription,
    assetPriceClient.getSnapshot
  )
  const prices = enabled && snapshot?.network === network ? snapshot.prices : null
  const kind = enabled ? demand?.kind : undefined
  const [fromId, toId] = demand?.kind === 'swap' ? demand.assetIds : []
  useEffect(() => {
    if (kind === 'assets') return assetPriceClient.requestDemand(network, { kind })
    if (kind === 'swap')
      return assetPriceClient.requestDemand(network, { kind, assetIds: [fromId, toId] })
  }, [network, kind, fromId, toId])
  return prices
}

export interface PickerSpotPrices<Row> {
  readonly network: Network
  readonly assetId: (row: Row) => string | undefined
}

export function usePickerSpotPrices<Row>(
  rows: readonly Row[],
  options: PickerSpotPrices<Row> | undefined
) {
  const cancelRequest = useRef<(() => void) | null>(null)
  useEffect(
    () => () => {
      cancelRequest.current?.()
      cancelRequest.current = null
    },
    []
  )
  useEffect(() => {
    if (cancelRequest.current || options?.network !== 'mainnet') return
    cancelRequest.current = assetPriceClient.requestPickerPrices(
      options.network,
      rows.map(options.assetId)
    )
  }, [rows, options])
}

export function useZcashUsdPrice(network: Network): number {
  return selectZcashUsdPrice(useAssetPrices(network), network)
}

export function useAssetMarketHistory(assetId: string | undefined) {
  const [range, setRange] = useState<AssetMarketHistoryRange>('1d')
  const [revision, setRevision] = useState(0)
  const [history, setHistory] = useState<AssetMarketHistoryReadModel | null>(null)
  const [available, setAvailable] = useState<{
    assetId: string
    ranges: readonly AssetMarketHistoryRange[]
  } | null>(null)
  const [status, setStatus] = useState<'loading' | 'ready' | 'unsupported' | 'error'>('loading')

  useEffect(() => {
    if (!assetId) return
    let current = true
    setStatus('loading')
    const publish = (value: Awaited<ReturnType<typeof assetPriceClient.loadHistory>>) => {
      if (!current) return
      if (value.status === 'unsupported') {
        setHistory(null)
        setStatus('unsupported')
        return
      }
      setAvailable({ assetId, ranges: value.availableRanges })
      if (!value.availableRanges.includes(range)) {
        setRange(value.availableRanges[0])
        return
      }
      if (value.history) {
        setHistory(value.history)
        setStatus('ready')
      } else setStatus('error')
    }
    void assetPriceClient
      .loadHistory(assetId, range, publish)
      .then(publish)
      .catch(() => {
        if (current) setStatus('error')
      })
    return () => {
      current = false
    }
  }, [assetId, range, revision])

  return {
    history: history?.assetId === assetId && history?.range === range ? history : null,
    range,
    availableRanges: available?.assetId === assetId ? (available?.ranges ?? []) : [],
    status,
    setRange,
    retry: () => setRevision(value => value + 1)
  }
}

export function selectZcashUsdPrice(prices: AssetPriceReadModel | null, network: Network): number {
  return Number(findAssetPrice(prices, `${getZcashChainId(network)}/slip44:133`)?.priceUsd ?? 0)
}

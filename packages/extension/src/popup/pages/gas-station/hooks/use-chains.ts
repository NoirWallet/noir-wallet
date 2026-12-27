import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { useWalletStore } from '@/store/wallet-store'
import { useGasStationChainStore } from '@/store/gas-station-store'
import type { GasStationApi } from '@/services/gas-station/api/endpoints'
import {
  filterSupportedGasStationChains,
  gasStationCatalogNetwork
} from '@/services/gas-station/supported-chains'

type Chain = Awaited<ReturnType<GasStationApi['chains']>>[number]
type Snapshot = Readonly<{
  advertised: readonly Chain[] | null
  chains: readonly Chain[] | null
  loading: boolean
  error: unknown
  updatedAt: number
}>

const empty: Snapshot = {
  advertised: null,
  chains: null,
  loading: true,
  error: null,
  updatedAt: 0
}
const cache = new WeakMap<GasStationApi, Map<string, Snapshot>>()
const pending = new WeakMap<GasStationApi, Map<string, Promise<void>>>()
const listeners = new WeakMap<GasStationApi, Map<string, Set<() => void>>>()

function entries<T>(store: WeakMap<GasStationApi, Map<string, T>>, api: GasStationApi) {
  let values = store.get(api)
  if (!values) {
    values = new Map()
    store.set(api, values)
  }
  return values
}

function publish(api: GasStationApi, network: string, snapshot: Snapshot) {
  entries(cache, api).set(network, snapshot)
  entries(listeners, api)
    .get(network)
    ?.forEach(listener => listener())
}

export function useChains(api: GasStationApi) {
  const network = useWalletStore(state => state.currentNetwork)
  const subscribe = useCallback(
    (listener: () => void) => {
      const byNetwork = entries(listeners, api)
      let subscribers = byNetwork.get(network)
      if (!subscribers) {
        subscribers = new Set()
        byNetwork.set(network, subscribers)
      }
      subscribers.add(listener)
      return () => {
        subscribers.delete(listener)
        if (subscribers.size === 0) byNetwork.delete(network)
      }
    },
    [api, network]
  )
  const getSnapshot = useCallback(() => entries(cache, api).get(network) ?? empty, [api, network])
  const snapshot = useSyncExternalStore(subscribe, getSnapshot)
  const refresh = useCallback(
    async (signal?: AbortSignal) => {
      const inFlight = entries(pending, api)
      const existing = inFlight.get(network)
      if (existing) return existing
      if (signal?.aborted) return
      publish(api, network, { ...getSnapshot(), loading: true, error: null })
      const request = api
        .chains(signal)
        .then(
          advertised => {
            if (!signal?.aborted) {
              const chains = filterSupportedGasStationChains(
                advertised,
                gasStationCatalogNetwork(network)
              )
              useGasStationChainStore.getState().setChains(network, advertised)
              publish(api, network, {
                advertised,
                chains,
                loading: false,
                error: null,
                updatedAt: Date.now()
              })
            }
          },
          error => {
            if (!signal?.aborted) {
              useGasStationChainStore.getState().clearChains(network)
              publish(api, network, {
                advertised: null,
                chains: null,
                loading: false,
                error,
                updatedAt: 0
              })
            }
          }
        )
        .finally(() => {
          inFlight.delete(network)
        })
      inFlight.set(network, request)
      return request
    },
    [api, network, getSnapshot]
  )
  useEffect(() => {
    const cached = entries(cache, api).get(network)
    if (!cached) void refresh()
    else if (
      cached.advertised &&
      useGasStationChainStore.getState().chainSnapshot?.network !== network
    )
      useGasStationChainStore.getState().setChains(network, cached.advertised)
  }, [api, network, refresh])
  return {
    chains: snapshot.chains,
    loading: snapshot.loading,
    error: snapshot.error,
    updatedAt: snapshot.updatedAt,
    refresh
  }
}

import { useEffect, useMemo, useState } from 'react'
import { selectGasStationWithdrawAddresses } from '@/core/gas-station/withdrawal-addresses'
import type {
  AccountNetworkAddressView,
  AccountNetworksView
} from '@/services/account/account-networks-client'
import type { Bindings, GasStationApi } from '@/services/gas-station/api/endpoints'

const familyOf = (family: string) => {
  if (family === 'evm' || family === 'solana' || family === 'near') return family
  return null
}

export function useAccountBindings(
  api: GasStationApi | null,
  scope: string | null,
  account: AccountNetworksView | null
) {
  const addresses = useMemo(() => {
    if (!scope || !account) return []
    const byFamily = new Map<'evm' | 'solana' | 'near', AccountNetworkAddressView[]>()
    for (const network of account.networks) {
      const family = familyOf(network.chain.family)
      if (!family) continue
      const current = byFamily.get(family) ?? []
      current.push(...network.addresses)
      byFamily.set(family, current)
    }
    const unique = new Set<string>()
    for (const [family, addresses] of byFamily) {
      for (const value of selectGasStationWithdrawAddresses(family, addresses)) {
        unique.add(`${family}:${value}`)
      }
    }
    return [...unique].sort()
  }, [account, scope])
  const [state, setState] = useState<{
    scope: string | null
    result: Bindings | null
    error: unknown
  }>({ scope: null, result: null, error: null })
  useEffect(() => {
    if (!api || !scope) return
    const controller = new AbortController()
    setState({ scope, result: null, error: null })
    void (async () => {
      try {
        if (addresses.length === 0) {
          if (!controller.signal.aborted) {
            setState({
              scope,
              result: { supported_families: [], items: [] },
              error: null
            })
          }
          return
        }
        const batches: string[][] = []
        for (let offset = 0; offset < addresses.length; offset += 50) {
          batches.push(addresses.slice(offset, offset + 50))
        }
        const responses = await Promise.all(
          batches.map(batch => api.bindings(batch, controller.signal))
        )
        if (!controller.signal.aborted) {
          setState({
            scope,
            result: {
              supported_families: [
                ...new Set(responses.flatMap(response => response.supported_families))
              ],
              items: responses.flatMap(response => response.items)
            },
            error: null
          })
        }
      } catch (error) {
        if (!controller.signal.aborted) setState({ scope, result: null, error })
      }
    })()
    return () => controller.abort()
  }, [api, scope, addresses])
  const result = state.scope === scope ? state.result : null
  const error = state.scope === scope ? state.error : null
  return {
    result,
    unbound: result?.items.filter(item => !item.bound) ?? [],
    error,
    loading: Boolean(api && scope && !result && !error)
  }
}

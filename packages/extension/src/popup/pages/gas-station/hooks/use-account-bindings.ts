import { useEffect, useMemo, useState } from 'react'
import type { AccountNetworksView } from '@/services/account/account-networks-client'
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
    const unique = new Set<string>()
    for (const network of account.networks) {
      const family = familyOf(network.chain.family)
      if (!family) continue
      for (const address of network.addresses) {
        if (address.privacy !== 'transparent') continue
        const value =
          family === 'evm' || family === 'near' ? address.value.toLowerCase() : address.value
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
        const batches: string[][] = []
        for (let offset = 0; offset < addresses.length; offset += 50) {
          batches.push(addresses.slice(offset, offset + 50))
        }
        if (!batches.length) batches.push([])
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
  return {
    result,
    unbound: result?.items.filter(item => !item.bound) ?? [],
    error: state.scope === scope ? state.error : null
  }
}

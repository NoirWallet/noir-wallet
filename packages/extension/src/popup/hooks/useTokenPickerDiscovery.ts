import { useEffect, useRef, useState } from 'react'
import { useTranslation } from '@/i18n'
import {
  addTokenAddressMatch,
  discoverTokenAddresses,
  type InspectedTokenAddress,
  type TokenAddressMatch
} from '@/services/tokens/token-address-discovery'

export interface TokenPickerDiscovery {
  readonly scopeKey: string
  readonly chainIds: readonly string[]
  readonly rpcOnly?: boolean
  readonly accepts?: (match: TokenAddressMatch) => boolean
  readonly onAdded: (result: InspectedTokenAddress) => string | void | Promise<string | void>
}

export function useTokenPickerDiscovery(
  discovery: TokenPickerDiscovery,
  address: string,
  knownChainIds: readonly string[]
) {
  const { t } = useTranslation()
  const [matches, setMatches] = useState<readonly TokenAddressMatch[]>([])
  const [searching, setSearching] = useState(true)
  const [adding, setAdding] = useState<string | null>(null)
  const [added, setAdded] = useState<string | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const controller = useRef<AbortController | null>(null)
  const [chainIds] = useState(() => discovery.chainIds.filter(id => !knownChainIds.includes(id)))
  const rpcOnly = discovery.rpcOnly
  useEffect(() => {
    const request = new AbortController()
    controller.current = request
    void discoverTokenAddresses({
      chainIds,
      contractAddress: address,
      signal: request.signal,
      rpcOnly,
      onMatch: match => setMatches(previous => [...previous, match])
    })
      .catch(() => {})
      .finally(() => {
        if (!request.signal.aborted) setSearching(false)
      })
    return () => request.abort()
  }, [address, chainIds, rpcOnly])

  async function add(match: TokenAddressMatch) {
    const signal = controller.current?.signal
    if (!signal || signal.aborted || adding) return
    setAdding(match.chainId)
    setFailed(null)
    try {
      const result = await addTokenAddressMatch(match, signal)
      if (signal.aborted) return
      const message = await discovery.onAdded(result)
      if (signal.aborted) return
      setMatches(current => current.filter(item => item.chainId !== match.chainId))
      setAdded(message || t('send.addedToWallet'))
    } catch {
      if (!signal.aborted) setFailed(match.chainId)
    } finally {
      if (!signal.aborted) setAdding(null)
    }
  }

  return {
    matches: matches.filter(
      match => !knownChainIds.includes(match.chainId) && (discovery.accepts?.(match) ?? true)
    ),
    searching,
    adding,
    added,
    failed,
    add
  }
}

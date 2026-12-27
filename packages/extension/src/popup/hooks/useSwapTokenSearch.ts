import { useEffect, useMemo, useRef, useState } from 'react'
import type { SwapToken } from '@/core/chains/swap-token-catalog'
import type { RheaSwapToken } from '@/core/swap/rhea-swap-request'
import {
  resolveSwapSearchResults,
  swapContractKey,
  tokenNameQuery
} from '@/core/tokens/swap-search'
import { searchSwapTokens, verifySwapSearchToken } from '@/services/tokens/swap-search'
import { useTranslation } from '@/i18n'
import { toast } from '@/store/toast-store'

export interface SwapSearchScope {
  catalog: readonly RheaSwapToken[]
  hidden: ReadonlySet<string>
  filter?: (tokens: readonly RheaSwapToken[]) => readonly RheaSwapToken[]
  excludeAssetId?: string
}

export function useSwapTokenSearch(
  scope: SwapSearchScope | undefined,
  search: string,
  chains: string[],
  onSelect: (token: SwapToken) => void
) {
  const { t } = useTranslation()
  const chainKey = chains.join(',')
  const query = scope && chainKey ? tokenNameQuery(search) : null
  const [result, setResult] = useState<{
    query: string
    chainKey: string
    hits: RheaSwapToken[]
  }>()
  const [checking, setChecking] = useState<SwapToken>()
  const verification = useRef<AbortController | null>(null)
  useEffect(() => {
    setResult(undefined)
    setChecking(undefined)
    if (!query) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      const hits = await searchSwapTokens(query, chainKey.split(','), controller.signal)
      if (!controller.signal.aborted) setResult({ query, chainKey, hits })
    }, 300)
    return () => {
      clearTimeout(timer)
      controller.abort()
      verification.current?.abort()
      verification.current = null
    }
  }, [query, chainKey])
  const active =
    result && result.query === query && result.chainKey === chainKey ? result : undefined
  const { tokens, remote } = useMemo(() => {
    if (!scope || !active?.hits.length) return { tokens: [], remote: new Set<RheaSwapToken>() }
    const resolved = resolveSwapSearchResults(
      active.hits,
      scope.catalog,
      scope.hidden,
      scope.excludeAssetId
    )
    return { tokens: scope.filter?.(resolved.tokens) ?? resolved.tokens, remote: resolved.remote }
  }, [active, scope])
  const currentTokens = useRef(tokens)
  currentTokens.current = tokens
  const isRemote = (token: SwapToken): token is RheaSwapToken => remote.has(token as RheaSwapToken)
  const cancelVerification = () => {
    verification.current?.abort()
    verification.current = null
    setChecking(undefined)
  }
  const select = async (token: SwapToken) => {
    cancelVerification()
    if (!isRemote(token)) return onSelect(token)
    let selected: RheaSwapToken | undefined
    const controller = new AbortController()
    verification.current = controller
    setChecking(token)
    try {
      await verifySwapSearchToken(token, controller.signal)
      if (controller.signal.aborted) return
      selected = currentTokens.current.find(
        candidate =>
          swapContractKey(candidate) === swapContractKey(token) &&
          candidate.decimals === token.decimals &&
          candidate.symbol.toLowerCase() === token.symbol.toLowerCase()
      )
      if (!selected) throw new Error('Search result is no longer available')
    } catch {
      if (!controller.signal.aborted) toast.error(t('common.tokenUnverified'))
      return
    } finally {
      if (verification.current === controller) {
        verification.current = null
        setChecking(undefined)
      }
    }
    onSelect(selected)
  }
  return {
    tokens,
    isRemote,
    checking,
    select,
    cancelVerification,
    pending: Boolean(query && !active)
  }
}

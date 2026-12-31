import { useEffect, useRef } from 'react'
import { useTranslation } from '@/i18n'
import { formatSortAddress, formatTimestamp } from '@/lib/format'
import { InlineError } from '@/popup/components/common/InlineError'
import { Skeleton } from '@/popup/components/ui/skeleton'
import { useWalletStore } from '@/store/wallet-store'

import type { HistoryPage } from '@/services/gas-station/api/endpoints'
import { gasStationApi } from '@/services/gas-station/api/popup-client'
import { readBusinessMessage } from '@/services/api/business-message'
import { useChains } from '../hooks/use-chains'
import { gasStationHistoryExplorerUrl } from '../history-explorer'
import {
  isGasStationHistoryFailed,
  isGasStationHistoryPending
} from '@/services/gas-station/history-status'

import { GasStationHistoryItem } from './history-item'

export function HistorySkeleton() {
  const { t } = useTranslation()
  return (
    <ul
      role="status"
      aria-label={t('gasStation.loadingHistory')}
      className="border-t border-white/[0.08]"
    >
      {Array.from({ length: 3 }, (_, index) => (
        <li
          key={index}
          className="flex h-[74px] flex-col justify-center gap-2 border-b border-white/[0.08] px-[3px]"
        >
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-3.5 w-32" />
            <Skeleton className="h-3.5 w-14" />
          </div>
          <div className="flex items-center justify-between gap-2">
            <Skeleton className="h-3 w-40 bg-white/[0.05]" />
            <Skeleton className="h-3 w-24 bg-white/[0.05]" />
          </div>
        </li>
      ))}
    </ul>
  )
}

function scrollRoot(element: HTMLElement): Element | null {
  let node: HTMLElement | null = element.parentElement
  while (node) {
    const overflowY = getComputedStyle(node).overflowY
    if (overflowY === 'auto' || overflowY === 'scroll') return node
    node = node.parentElement
  }
  return null
}

export function GasStationHistory({
  result,
  loading,
  loadingMore,
  error,
  loadMore
}: {
  result: HistoryPage | null
  loading: boolean
  loadingMore: boolean
  error: unknown
  loadMore: () => Promise<void>
}) {
  const { t } = useTranslation()
  const { chains } = useChains(gasStationApi)
  const network = useWalletStore(state => state.currentNetwork)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const showSkeleton = loading && !result
  const hasNextPage = result?.has_next_page === true

  useEffect(() => {
    const sentinel = sentinelRef.current
    if (!sentinel || !hasNextPage || loading || error) return
    const observer = new IntersectionObserver(
      entries => {
        if (entries.some(entry => entry.isIntersecting)) void loadMore()
      },
      { root: scrollRoot(sentinel), rootMargin: '80px' }
    )
    observer.observe(sentinel)
    return () => observer.disconnect()
  }, [error, hasNextPage, loadMore, loading, result?.list.length])

  return (
    <section className="mt-[46px]">
      <h2 className="px-1 pb-[14px] text-sm font-medium leading-[18px]">
        {t('gasStation.history')}
      </h2>
      {Boolean(error) && !result && <p role="alert">{t('gasStation.unableToLoadHistory')}</p>}
      {showSkeleton && <HistorySkeleton />}
      {!loading && result?.list.length === 0 && <p>{t('gasStation.noActivity')}</p>}
      {!showSkeleton && (
        <>
          <ul className="border-t border-white/[0.08]">
            {result?.list.map(item => {
              const pending = isGasStationHistoryPending(item)
              const failed = isGasStationHistoryFailed(item)
              const label =
                item.type === 'gas_request'
                  ? t('gasStation.historyGas')
                  : item.type === 'withdraw'
                    ? t('portfolio.withdraw')
                    : item.type === 'merge_in'
                      ? t('gasStation.historyMergeIn')
                      : item.type === 'merge_out'
                        ? t('gasStation.historyMergeOut')
                        : t('portfolio.deposit')
              const useLegacyFields = !item.origin_chain && !item.origin_symbol
              const displayChain = useLegacyFields ? item.chain : item.origin_chain
              const displaySymbol = useLegacyFields ? item.symbol : item.origin_symbol
              return (
                <GasStationHistoryItem
                  key={item.id}
                  title={`${label}${item.type !== 'gas_request' && displaySymbol ? ` ${displaySymbol}` : ''}`}
                  chain={displayChain}
                  token={item.type === 'gas_request' ? null : displaySymbol}
                  amount={
                    failed
                      ? t('activity.failed')
                      : item.type === 'deposit' && item.status === 'REPORTED'
                        ? t('activity.pending')
                        : `${item.direction === 'in' ? '+' : '-'}$${item.amount_usd}`
                  }
                  detail={
                    item.counterparty
                      ? t(
                          item.direction === 'in'
                            ? 'gasStation.counterpartyFrom'
                            : 'gasStation.counterpartyTo',
                          { address: formatSortAddress(item.counterparty) }
                        )
                      : ''
                  }
                  date={formatTimestamp(item.created_at)}
                  loading={pending}
                  failed={failed}
                  failureReason={failed ? readBusinessMessage(item.error) : undefined}
                  explorerUrl={gasStationHistoryExplorerUrl(
                    item.chain,
                    item.tx_hash,
                    chains,
                    network
                  )}
                />
              )
            })}
          </ul>
          {loadingMore && (
            <p role="status" className="px-1 py-3 text-center text-xs text-muted">
              {t('gasStation.loadingMore')}
            </p>
          )}
          {Boolean(error) && result && (
            <InlineError
              className="px-1 py-3"
              message={t('gasStation.unableToLoadHistory')}
              onRetry={() => void loadMore()}
              retrying={loading}
            />
          )}
          {hasNextPage && !error && <div ref={sentinelRef} aria-hidden className="h-4" />}
        </>
      )}
    </section>
  )
}

import { useDeferredValue, useState, type ReactNode } from 'react'
import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'
import { formatShieldSymbol } from '@/lib/format'
import { SearchInput } from '@/popup/components/ui/input'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import type { ShieldReceiveToken } from '@/services/confidential/shield-receive'
import { filterShieldReceiveTokens } from '../utils/token-search'
import { ReceiveTokenIcon } from './token-icon'

export function ShieldReceiveTokenList({
  tokens,
  selectedId,
  loading,
  status,
  onSelect
}: {
  readonly tokens: readonly ShieldReceiveToken[]
  readonly selectedId?: string
  readonly loading: boolean
  readonly status?: ReactNode
  readonly onSelect: (token: ShieldReceiveToken) => void
}) {
  const { t } = useTranslation()
  const [search, setSearch] = useState('')
  const query = useDeferredValue(search).trim().toLowerCase()
  const matches = filterShieldReceiveTokens(tokens, query)
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="shrink-0 px-1 pb-2">
        <SearchInput
          value={search}
          onChange={event => setSearch(event.target.value)}
          placeholder={t('common.searchTokens')}
        />
        {status}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {loading && matches.length === 0 ? (
          <ListSkeleton rows={5} label={t('common.loadingTokens')} className="px-1" />
        ) : matches.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted">{t('common.noTokens')}</p>
        ) : (
          matches.map(token => (
            <button
              key={token.id}
              type="button"
              aria-pressed={selectedId === token.id}
              onClick={() => onSelect(token)}
              className="wallet-interactive flex min-h-14 w-full items-center gap-3 rounded-lg px-3 text-left focus-visible:outline-2 focus-visible:outline-primary aria-pressed:bg-primary/10"
            >
              <ReceiveTokenIcon token={token} />
              <span className="min-w-0 flex-1 text-sm font-medium">
                {formatShieldSymbol(token.symbol)}
                {token.subtitle && (
                  <span
                    className="block truncate text-xs font-normal text-muted"
                    title={token.subtitle}
                  >
                    {token.subtitle}
                  </span>
                )}
              </span>
              {selectedId === token.id && (
                <Icon icon="lucide:check" className="text-primary" aria-hidden="true" />
              )}
            </button>
          ))
        )}
      </div>
    </div>
  )
}

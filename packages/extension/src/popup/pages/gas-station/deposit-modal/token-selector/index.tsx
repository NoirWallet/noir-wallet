import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { cn } from '@/lib/utils'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/popup/components/ui/dialog'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'
import { useDepositTokenSelector, type DepositTokenRow } from './use-deposit-token-selector'

interface GasStationDepositTokenSelectorProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onSelect: (token: DepositTokenRow) => void
}

export function GasStationDepositTokenSelector({
  open,
  onOpenChange,
  onSelect
}: GasStationDepositTokenSelectorProps) {
  const { t } = useTranslation()
  const [selectedTokenId, setSelectedTokenId] = useState<string | null>(null)
  const { tokens, loading, error, refresh } = useDepositTokenSelector(open)
  const selectedTokenVisible = tokens.some(token => token.id === selectedTokenId)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        position="bottom"
        scroll="body"
        showCloseButton={false}
        className="gap-0 rounded-t-2xl border-foreground/10 bg-popover p-0 text-foreground"
      >
        <DialogTitle className="sr-only">{t('common.selectToken')}</DialogTitle>
        <DialogDescription className="sr-only">
          {t('gasStation.chooseDepositToken')}
        </DialogDescription>
        <div className="flex h-14 shrink-0 items-center justify-between px-5">
          <h2 aria-hidden="true" className="text-lg font-medium">
            {t('common.selectToken')}
          </h2>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            aria-label={t('gasStation.closeTokenSelection')}
            className="flex size-8 items-center justify-center rounded-lg focus-visible:outline-2 focus-visible:outline-primary"
          >
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 14 14" fill="none">
              <path
                d="M2 2 12 12M12 2 2 12"
                stroke="currentColor"
                strokeWidth="1.5"
                strokeLinecap="round"
              />
            </svg>
          </button>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain pb-4">
          {loading && (
            <p className="px-4 py-6 text-center text-sm text-muted">
              {t('gasStation.loadingTokens')}
            </p>
          )}
          {!loading && error != null && (
            <div className="px-4 py-6 text-center text-sm text-muted">
              {t('gasStation.tokensUnavailable')}{' '}
              <button type="button" className="text-primary" onClick={() => void refresh()}>
                {t('common.retry')}
              </button>
            </div>
          )}
          {!loading &&
            error == null &&
            tokens.map(token => (
              <div
                key={token.id}
                className="group relative"
                title={token.disabledReason}
                tabIndex={token.disabledReason ? 0 : undefined}
                aria-label={
                  token.disabledReason ? `${token.symbol}: ${token.disabledReason}` : undefined
                }
              >
                <button
                  key={token.id}
                  type="button"
                  disabled={Boolean(token.disabledReason)}
                  aria-describedby={token.disabledReason ? `${token.id}-unavailable` : undefined}
                  onClick={() => {
                    setSelectedTokenId(token.id)
                    onSelect(token)
                    onOpenChange(false)
                  }}
                  className={cn(
                    'flex min-h-[66px] w-full items-center gap-2 px-4 text-left focus-visible:outline-2 focus-visible:outline-primary',
                    token.disabledReason && 'cursor-not-allowed opacity-50',
                    selectedTokenVisible && token.id === selectedTokenId
                      ? 'bg-primary/10'
                      : 'hover:bg-card'
                  )}
                >
                  <TokenIcon
                    assetId={token.assetId}
                    symbol={token.symbol}
                    icon={token.iconUrl}
                    blockchain={token.chainIcon}
                    size={32}
                  />
                  <div className="min-w-0 flex-1">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <span className="truncate text-sm font-medium">{token.symbol}</span>
                      {token.asset.fundingSource ? (
                        <ZcashFundingBadge source={token.asset.fundingSource} />
                      ) : null}
                    </span>
                    <span className="block truncate text-xs text-muted">{token.network}</span>
                  </div>
                  <div className="min-w-0 max-w-[45%] text-right">
                    <span className="block break-all text-sm font-medium">{token.amount}</span>
                    <span className="block text-xs text-muted">{token.fiatValue}</span>
                  </div>
                </button>
                {token.disabledReason && (
                  <span
                    id={`${token.id}-unavailable`}
                    role="tooltip"
                    className="pointer-events-none absolute bottom-full left-4 z-10 rounded-md bg-[#313141] px-2 py-1 text-xs text-white opacity-0 group-hover:opacity-100 group-focus-within:opacity-100"
                  >
                    {token.disabledReason}
                  </span>
                )}
              </div>
            ))}
          {!loading && error == null && tokens.length === 0 && (
            <p className="px-4 py-6 text-center text-sm text-muted">
              {t('gasStation.noTokensAvailable')}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  )
}

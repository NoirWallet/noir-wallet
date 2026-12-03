import { useState } from 'react'
import { Icon } from '@iconify/react'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { Skeleton } from '@/popup/components/ui/skeleton'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger
} from '@/popup/components/ui/dialog'
import { cn } from '@/lib/utils'

export interface EvmGasTokenOption {
  readonly assetId: string
  readonly symbol: string
  readonly feeText: string | null
  readonly loading: boolean
  readonly unavailable: boolean
  readonly unavailableMessage: string | null
  readonly retriable: boolean
}

export function EvmGasTokenSelector({
  nativeSymbol,
  nativeFeeText,
  tokens,
  selected,
  selectedSymbol,
  selectedFeeText,
  selectedLoading,
  onSelect,
  onRetry,
  retrying,
  disabled = false
}: {
  readonly nativeSymbol: string
  readonly nativeFeeText: string | null
  readonly tokens: readonly EvmGasTokenOption[]
  readonly selected: 'native' | string
  readonly selectedSymbol: string
  readonly selectedFeeText: string | null
  readonly selectedLoading: boolean
  readonly onSelect: (selection: 'native' | string) => void
  readonly onRetry: (assetId: string) => void
  readonly retrying: boolean
  readonly disabled?: boolean
}) {
  const [open, setOpen] = useState(false)
  const choose = (selection: 'native' | string) => {
    onSelect(selection)
    setOpen(false)
  }
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <span className="inline-flex min-w-0 items-center gap-2">
        <DialogTrigger asChild>
          <button
            type="button"
            disabled={disabled}
            className="inline-flex min-h-6 items-center gap-1 text-xs text-muted hover:text-foreground disabled:opacity-60"
            aria-label="Choose how this transfer pays the network fee"
          >
            {selectedSymbol}
            <Icon icon="lucide:chevron-down" className="size-3.5" aria-hidden="true" />
          </button>
        </DialogTrigger>
        {selectedLoading && <Skeleton className="h-4 w-14" />}
      </span>
      <DialogContent position="bottom" className="gap-5">
        <DialogHeader className="min-h-6 pr-9 text-left">
          <DialogTitle>Network fee</DialogTitle>
          <DialogDescription className="text-xs text-muted">
            Choose how this transfer pays the network fee.
          </DialogDescription>
        </DialogHeader>
        <div role="listbox" aria-label="Network fee" className="space-y-2">
          <FeeChoice
            symbol={nativeSymbol}
            selected={selected === 'native'}
            feeText={nativeFeeText}
            onSelect={() => choose('native')}
          />
          {tokens.map(token => (
            <FeeChoice
              key={token.assetId}
              symbol={token.symbol}
              selected={selected === token.assetId}
              feeText={token.feeText}
              loading={token.loading}
              unavailable={token.unavailable}
              unavailableMessage={token.unavailableMessage}
              retriable={token.retriable}
              retrying={retrying}
              onSelect={() => choose(token.assetId)}
              onRetry={() => onRetry(token.assetId)}
            />
          ))}
        </div>
        <div className="space-y-2 border-t border-border/60 pt-3 text-xs">
          <FooterRow
            label={`${selectedSymbol} amount`}
            symbol={selectedSymbol}
            value={selectedFeeText}
            loading={selectedLoading}
          />
          <FooterRow
            label="Max fee"
            symbol={selectedSymbol}
            value={selectedFeeText}
            loading={selectedLoading}
            prefix="≤ "
          />
        </div>
      </DialogContent>
    </Dialog>
  )
}

function FeeChoice({
  symbol,
  selected,
  feeText,
  loading = false,
  unavailable = false,
  unavailableMessage = null,
  retriable = false,
  retrying = false,
  onSelect,
  onRetry
}: {
  readonly symbol: string
  readonly selected: boolean
  readonly feeText: string | null
  readonly loading?: boolean
  readonly unavailable?: boolean
  readonly unavailableMessage?: string | null
  readonly retriable?: boolean
  readonly retrying?: boolean
  readonly onSelect: () => void
  readonly onRetry?: () => void
}) {
  return (
    <div
      className={cn(
        'flex min-h-11 items-center gap-3 rounded-lg border px-3 py-2',
        selected ? 'border-primary/75 bg-primary/10' : 'border-border/70 bg-card/35'
      )}
    >
      <button
        type="button"
        onClick={onSelect}
        aria-pressed={selected}
        className="flex min-w-0 flex-1 items-center justify-between gap-3 text-left"
      >
        <span className="inline-flex min-w-0 items-center gap-2 text-sm font-medium">
          {selected && (
            <Icon icon="lucide:check" className="size-4 shrink-0 text-primary" aria-hidden />
          )}
          {symbol}
        </span>
        <FeeValue
          symbol={symbol}
          feeText={feeText}
          loading={loading}
          unavailable={unavailable}
          unavailableMessage={unavailableMessage}
        />
      </button>
      {unavailable && retriable && onRetry && (
        <button
          type="button"
          onClick={onRetry}
          disabled={retrying}
          className="shrink-0 text-xs text-primary underline-offset-2 hover:underline disabled:opacity-50"
        >
          Try again
        </button>
      )}
    </div>
  )
}

function FeeValue({
  symbol,
  feeText,
  loading,
  unavailable,
  unavailableMessage
}: {
  readonly symbol: string
  readonly feeText: string | null
  readonly loading: boolean
  readonly unavailable: boolean
  readonly unavailableMessage: string | null
}) {
  if (loading) {
    return (
      <span role="status" aria-label={`Estimating ${symbol} network fee`}>
        <Skeleton className="h-4 w-16" />
      </span>
    )
  }
  if (unavailable) {
    return (
      <span className="max-w-[60%] text-right text-xs text-muted">
        {unavailableMessage ?? 'Unavailable'}
      </span>
    )
  }
  return <AmountDisplay value={feeText ?? '—'} symbol={symbol} profile="fee" className="text-sm" />
}

function FooterRow({
  label,
  symbol,
  value,
  loading,
  prefix
}: {
  readonly label: string
  readonly symbol: string
  readonly value: string | null
  readonly loading: boolean
  readonly prefix?: string
}) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted">{label}</span>
      {loading ? (
        <Skeleton className="h-4 w-16" />
      ) : value ? (
        <AmountDisplay value={value} symbol={symbol} prefix={prefix} profile="fee" />
      ) : (
        <span>—</span>
      )}
    </div>
  )
}

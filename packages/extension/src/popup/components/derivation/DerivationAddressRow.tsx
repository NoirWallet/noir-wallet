import { cn } from '@/lib/utils'

function shortenAddress(address: string): string {
  if (address.length <= 24) return address
  return `${address.slice(0, 12)}…${address.slice(-10)}`
}

export function DerivationAddressRow(props: {
  readonly pathText: string
  readonly address: string
  readonly trailingText?: string
  readonly selected: boolean
  readonly disabled: boolean
  readonly onSelect: () => void
}) {
  const select = () => {
    if (!props.disabled) props.onSelect()
  }
  return (
    <div
      role="button"
      tabIndex={props.disabled ? -1 : 0}
      aria-disabled={props.disabled || undefined}
      aria-pressed={props.selected}
      className={cn(
        'w-full rounded-xl border px-3 py-1 text-left outline-none transition-colors focus-visible:ring-2 focus-visible:ring-primary/50',
        props.disabled ? 'cursor-not-allowed' : 'cursor-pointer',
        props.disabled && !props.selected && 'opacity-50',
        props.selected ? 'border-primary bg-primary/5' : 'border-border bg-card',
        !props.disabled && 'hover:border-muted'
      )}
      onClick={select}
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== ' ') return
        event.preventDefault()
        select()
      }}
    >
      <span className="flex items-center justify-between gap-2 text-xs">
        <span className="min-w-0 truncate font-mono" title={props.pathText}>
          {props.pathText}
        </span>
        {props.trailingText !== undefined ? (
          <span className="shrink-0 text-muted">{props.trailingText}</span>
        ) : null}
      </span>
      <span className="mt-0.5 block font-mono text-xs text-muted" title={props.address}>
        {shortenAddress(props.address)}
      </span>
    </div>
  )
}

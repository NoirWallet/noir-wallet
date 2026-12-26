import { Icon } from '@iconify/react'

export function ActionRow({
  icon,
  label,
  value,
  danger = false,
  hover = 'surface',
  onClick
}: {
  readonly icon: string
  readonly label: string
  readonly value?: string
  readonly danger?: boolean
  readonly hover?: 'card' | 'surface'
  readonly onClick?: () => void
}) {
  const rowClassName =
    'flex h-[61px] w-full items-center px-[27px] text-left transition-colors ' +
    (onClick
      ? hover === 'card'
        ? 'hover:bg-card'
        : 'hover:bg-wallet-surface cursor-pointer'
      : '') +
    (danger ? ' text-lg text-danger' : '')

  const content = (
    <div className="flex w-full items-center gap-[17px]">
      {danger ? (
        <span className="flex size-5 shrink-0 items-center justify-center">
          <Icon icon={icon} width={16} height={16} />
        </span>
      ) : (
        <Icon icon={icon} width={20} height={20} className="shrink-0 text-muted" />
      )}
      <span
        className={
          danger
            ? 'text-lg leading-[23px]'
            : 'min-w-0 flex-1 text-lg leading-[23px] text-foreground'
        }
      >
        {label}
      </span>
      {!danger && (
        <div className="flex shrink-0 items-center gap-2">
          {value && <span className="text-sm text-muted">{value}</span>}
          {onClick && (
            <div className="text-muted">
              <Icon icon="lucide:chevron-right" width={16} height={16} />
            </div>
          )}
        </div>
      )}
    </div>
  )

  if (onClick) {
    return (
      <button type="button" onClick={onClick} className={rowClassName}>
        {content}
      </button>
    )
  }

  return <div className={rowClassName}>{content}</div>
}

import { Icon } from '@iconify/react'

export function ShowMoreButton({
  expanded,
  onToggle
}: {
  readonly expanded: boolean
  readonly onToggle: () => void
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={expanded}
      className="inline-flex min-h-8 items-center gap-1 text-sm text-muted hover:text-foreground"
    >
      {expanded ? 'Show less' : 'Show more'}
      <Icon icon={expanded ? 'lucide:chevron-up' : 'lucide:chevron-down'} width={14} />
    </button>
  )
}

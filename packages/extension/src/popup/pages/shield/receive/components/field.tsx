import type { ReactNode } from 'react'

export const fieldClass =
  'wallet-interactive relative flex h-[62px] w-full items-center gap-2.5 rounded-xl bg-accent px-4 text-left focus-within:outline-2 focus-within:outline-ring'

export function FieldContent({
  icon,
  label,
  value,
  placeholderIcon
}: {
  icon?: ReactNode
  label: string
  value?: string
  placeholderIcon: ReactNode
}) {
  return (
    <>
      <span aria-hidden="true" className="flex size-8 shrink-0 items-center justify-center">
        {icon ?? (
          <span className="grid size-8 place-items-center rounded-md bg-[#393e46] text-muted">
            {placeholderIcon}
          </span>
        )}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5 font-medium">
        <span className="text-xs leading-4 text-muted">{label}</span>
        {value && <span className="truncate text-base leading-5">{value}</span>}
      </span>
      <svg aria-hidden="true" width="10" height="6" viewBox="0 0 10 6" fill="none">
        <path d="m.5 1 4.5 4 4.5-4" stroke="currentColor" />
      </svg>
    </>
  )
}

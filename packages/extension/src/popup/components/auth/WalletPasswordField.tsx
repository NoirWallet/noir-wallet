import { Input } from '@/popup/components/ui/input'
import { cn } from '@/lib/utils'

export function WalletPasswordField({
  id,
  value,
  onChange,
  onEnter,
  invalid = false,
  label,
  placeholder,
  disabled = false,
  className
}: {
  readonly id: string
  readonly value: string
  readonly onChange: (value: string) => void
  readonly onEnter: () => void
  readonly invalid?: boolean
  readonly label: string
  readonly placeholder?: string
  readonly disabled?: boolean
  readonly className?: string
}) {
  return (
    <div>
      <label htmlFor={id} className="mb-2 block text-sm text-muted">
        {label}
      </label>
      <Input
        id={id}
        type="password"
        value={value}
        placeholder={placeholder}
        aria-invalid={invalid ? true : undefined}
        disabled={disabled}
        onChange={event => onChange(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter') onEnter()
        }}
        className={cn('h-[46px] rounded-xl', className)}
      />
    </div>
  )
}

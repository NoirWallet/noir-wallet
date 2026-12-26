import { Icon } from '@iconify/react'
import { Button } from '@/popup/components/ui/button'

export function GroupActionRow({
  label,
  adding = false,
  disabled = false,
  emphasizedIcon = false,
  onClick
}: {
  label: string
  adding?: boolean
  disabled?: boolean
  emphasizedIcon?: boolean
  onClick: () => void
}) {
  return (
    <Button
      onClick={onClick}
      disabled={disabled}
      variant="ghost"
      className="h-[68px] w-full justify-start gap-2.5 rounded-none px-5 pb-[10px] pt-0 text-sm font-normal leading-[18px] text-foreground hover:bg-wallet-surface"
    >
      <span
        className={
          emphasizedIcon
            ? 'flex size-[30px] items-center justify-center rounded-md bg-wallet-selected text-foreground'
            : 'flex size-[30px] items-center justify-center rounded-md bg-wallet-selected'
        }
      >
        <Icon
          icon={adding ? 'lucide:loader-2' : 'lucide:plus'}
          width={14}
          height={14}
          className={adding ? 'animate-spin' : undefined}
        />
      </span>
      {label}
    </Button>
  )
}

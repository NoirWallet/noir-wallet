import { useTranslation, type Translator } from '@/i18n'
import { Icon } from '@iconify/react'
import type { BalanceDomain } from '@/popup/components/account/BalanceDomainTabs'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/popup/components/ui/dropdown-menu'

export const sendModeLabels = {
  public: 'Public',
  private: 'Incognito',
  shield: 'Shield'
} satisfies Record<BalanceDomain, string>

export function swapModeLabels(t: Translator): Record<BalanceDomain, string> {
  return {
    public: t('swap.publicMode'),
    private: t('swap.incognitoMode'),
    shield: t('swap.privateMode')
  }
}

export function TransactionModeDropdown<Mode extends string>({
  action,
  labels,
  value,
  options,
  onChange,
  disabled
}: {
  readonly action: 'Send' | 'Swap'
  readonly labels: Readonly<Record<Mode, string>>
  readonly value: Mode
  readonly options: readonly Mode[]
  readonly onChange: (mode: Mode) => void
  readonly disabled?: boolean
}) {
  const { t } = useTranslation()
  const getLabel = (mode: Mode) => {
    if (action !== 'Send') return labels[mode]
    return mode === 'public' ? t('send.publicSend') : t('send.modeSend', { mode: labels[mode] })
  }
  const title = getLabel(value)

  if (options.length < 2) return <span className="block truncate">{title}</span>

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          disabled={disabled}
          className="wallet-interactive group inline-flex h-9 max-w-full items-center gap-1.5 rounded-lg px-2 enabled:hover:bg-accent focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-70"
        >
          <span className="truncate">{title}</span>
          <Icon
            icon="lucide:chevron-down"
            width={13}
            className="shrink-0 text-muted group-data-[state=open]:rotate-180"
            aria-hidden="true"
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="center"
        className="min-w-44"
        aria-label={action === 'Send' ? t('send.sendMode') : t('swap.mode')}
      >
        <DropdownMenuRadioGroup
          value={value}
          onValueChange={next => {
            const option = options.find(mode => mode === next)
            if (option && option !== value) onChange(option)
          }}
        >
          {options.map(mode => (
            <DropdownMenuRadioItem key={mode} value={mode} className="min-h-10 justify-center px-8">
              {getLabel(mode)}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

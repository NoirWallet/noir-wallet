import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/popup/components/ui/dropdown-menu'
import { AccountPreferenceItems } from '@/popup/components/account/AccountPreferenceItems'
import { useResyncZcash } from '@/popup/hooks/useResyncZcash'
import type { AccountData } from '@/types'

export function MoreMenu({
  walletId,
  accountId,
  account,
  isCurrentAccount,
  zcashEnabled
}: {
  readonly walletId: string
  readonly accountId: string
  readonly account?: AccountData
  readonly isCurrentAccount: boolean
  readonly zcashEnabled: boolean
}) {
  const { t } = useTranslation()
  const openResyncZcash = useResyncZcash()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={t('account.moreActions')}
          className="flex size-7 items-center justify-center text-muted hover:text-foreground"
        >
          <Icon icon="lucide:ellipsis" width={18} height={18} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <AccountPreferenceItems
          target={
            account
              ? { kind: 'retained', walletId, account }
              : { kind: 'catalog', walletId, accountId }
          }
        />
        {isCurrentAccount && zcashEnabled && account && (
          <DropdownMenuItem
            onSelect={() => openResyncZcash(walletId, accountId, account.birthdayHeight || 0)}
          >
            <Icon icon="lucide:refresh-cw" width={16} height={16} />
            <span className="ml-2">{t('account.resyncZcash')}</span>
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

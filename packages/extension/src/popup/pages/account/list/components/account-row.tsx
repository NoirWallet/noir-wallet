import { useTranslation } from '@/i18n'
import { useRef, useState, type ReactNode } from 'react'
import { Icon } from '@iconify/react'
import { Button } from '@/popup/components/ui/button'
import { InlineEditableName } from '@/popup/components/account/InlineEditableName'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/popup/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'
import { AccountTotalValue } from '@/popup/components/account/AccountTotalValue'
import type { AccountPortfolioValueSnapshot } from '@/core/wallet/account-portfolio-value'
import type { AccountNetworkView } from '@/services/account/account-networks-client'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import { accountNetworkIconChain } from '@/services/account/account-network-presentation'

function SelectedAccountIndicator({ selected }: { selected: boolean }) {
  const { t } = useTranslation()
  if (!selected) return null
  return (
    <span
      aria-label={selected ? t('account.current') : undefined}
      className={cn(
        'flex size-[18px] shrink-0 items-center justify-center rounded-full',
        selected && 'bg-foreground text-wallet-surface'
      )}
    >
      {selected && <Icon icon="lucide:check" width={13} height={13} />}
    </span>
  )
}

function AccountChainIcons({ networks }: { networks: readonly AccountNetworkView[] }) {
  const families = new Set<string>()
  const iconNetworks = networks.filter(network => {
    if (families.has(network.chain.family)) return false
    families.add(network.chain.family)
    return true
  })
  if (iconNetworks.length === 0) return null

  return (
    <span className="flex shrink-0 items-center pl-1">
      {iconNetworks.map(network => (
        <ChainIcon
          key={network.chain.family}
          chain={network.chain.family === 'evm' ? 'evm' : accountNetworkIconChain(network)}
          width={19}
          height={19}
          className="-ml-1.5 shrink-0 rounded-[4px] ring-2 ring-background first:ml-0"
        />
      ))}
    </span>
  )
}

export function AccountRow({
  name,
  networks,
  active,
  removing = false,
  onSelect,
  onRename,
  portfolioValue,
  balancesHidden,
  className,
  children
}: {
  name: string
  networks: readonly AccountNetworkView[]
  active: boolean
  removing?: boolean
  onSelect: () => void
  onRename: (name: string) => Promise<void>
  portfolioValue: AccountPortfolioValueSnapshot | null
  balancesHidden: boolean
  className: string
  children: ReactNode
}) {
  const { t } = useTranslation()
  const [editingName, setEditingName] = useState(false)
  const selectionStartedWhileEditing = useRef(false)

  return (
    <div className="relative">
      <div
        className={cn(
          'relative flex w-full flex-col justify-center pl-5 pr-3 py-2',
          className,
          active && 'bg-wallet-surface'
        )}
      >
        <button
          type="button"
          aria-label={t('portfolio.switchAccount', { name })}
          aria-current={active ? 'true' : undefined}
          className="wallet-interactive absolute inset-0 z-0 enabled:hover:bg-wallet-surface enabled:active:bg-wallet-selected focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:cursor-not-allowed"
          disabled={removing}
          onPointerDown={() => {
            selectionStartedWhileEditing.current = editingName
          }}
          onClick={() => {
            if (selectionStartedWhileEditing.current || editingName) {
              selectionStartedWhileEditing.current = false
              return
            }
            onSelect()
          }}
        />
        <div className="pointer-events-none relative z-10 flex w-full min-w-0 items-center gap-2">
          <div className="min-w-0 flex-1 text-left">
            <div className="flex min-w-0 items-center gap-1.5">
              <InlineEditableName
                value={name}
                kind="account"
                onSave={onRename}
                onEditingChange={setEditingName}
                disabled={removing}
                className="text-base font-medium leading-[21px]"
                endContent={<AccountChainIcons networks={networks} />}
              />
            </div>
            {removing ? (
              <Icon
                icon="lucide:loader-2"
                className="animate-spin text-primary"
                width={14}
                height={14}
              />
            ) : (
              <AccountTotalValue snapshot={portfolioValue} hidden={balancesHidden} />
            )}
          </div>
          <div className="pointer-events-auto flex shrink-0 items-center gap-1">
            <SelectedAccountIndicator selected={active} />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t('account.actions', { name })}
                  onClick={event => event.stopPropagation()}
                  disabled={removing}
                  className="size-6 text-muted"
                >
                  <Icon icon="lucide:ellipsis" width={16} height={16} />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                {children}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>
      </div>
    </div>
  )
}

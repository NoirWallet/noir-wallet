import { Icon } from '@iconify/react'
import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { formatAccountName, formatSortAddress } from '@/lib/format'
import { cn } from '@/lib/utils'
import {
  ApprovalCheckIcon,
  ConnectionPermissionSummary,
  DAppConnectionHeader,
  DAppNetworkCard
} from '@/popup/components/dapp/ApprovalRequestPresentation'
import { ZcashConnectionAddresses } from '@/popup/components/dapp/ZcashConnectionAddresses'
import { WarningBox } from '@/popup/components/ui/WarningBox'
import type { DAppSite } from '@/services/dapp/dapp-site'
import type { AccountData } from '@/types'
import {
  isRequiredAccountOption,
  parseBatchAccountOptions,
  parseChainAccountOptions,
  type BatchAccountOption
} from '../utils/accounts'
import { selectedAccountLabel } from '../utils/labels'
import type { ApprovalRequestState } from '../hooks/use-request'
import { ApprovalBackIcon } from './back-icon'

export function ConnectAccounts({
  site,
  data,
  zcash,
  isEvmConnect,
  evmConnectionNetwork,
  accountDisplayName,
  currentAccount,
  selectedIds,
  setSelectedIds
}: {
  readonly site: DAppSite
  readonly data: { readonly accounts?: unknown; readonly address?: unknown }
  readonly zcash: boolean
  readonly isEvmConnect: boolean
  readonly evmConnectionNetwork: { readonly label: string; readonly icon: string } | null
  readonly accountDisplayName: string
  readonly currentAccount: AccountData | null | undefined
  readonly selectedIds: string[]
  readonly setSelectedIds: ApprovalRequestState['setSelectedIds']
}) {
  const { t } = useTranslation()
  const [editingAccounts, setEditingAccounts] = useState(false)
  const accounts = zcash
    ? parseBatchAccountOptions(data.accounts)
    : parseChainAccountOptions(data.accounts)
  const selectedAccounts = accounts.filter(account => selectedIds.includes(account.id))
  const allSelected = selectedIds.length === accounts.length
  const address = typeof data.address === 'string' ? data.address : t('portfolio.unavailable')
  const selectAll = () => {
    setSelectedIds(
      accounts.filter(account => !allSelected || account.required).map(account => account.id)
    )
  }
  const toggleAccount = (id: string) => {
    if (isRequiredAccountOption(data.accounts, id)) return
    setSelectedIds(previous =>
      previous.includes(id) ? previous.filter(selectedId => selectedId !== id) : [...previous, id]
    )
  }

  const renderAddress = (account: (typeof accounts)[number]) =>
    'address' in account && !zcash ? (
      <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
        {account.address}
      </div>
    ) : (
      <ZcashConnectionAddresses addresses={(account as BatchAccountOption).addresses} />
    )

  return (
    <div className="space-y-4">
      <DAppConnectionHeader {...site} />
      {evmConnectionNetwork && (
        <DAppNetworkCard chain={evmConnectionNetwork.icon} network={evmConnectionNetwork.label} />
      )}
      {accounts.length === 0 ? (
        zcash ? (
          <div className="bg-card/50 rounded-xl p-4 border border-border/50 space-y-3 backdrop-blur-sm">
            <div className="flex items-center gap-3 pb-3 border-b border-border/50">
              <div className="w-10 h-10 rounded-full bg-gradient-to-br from-primary/20 to-primary/5 flex items-center justify-center ring-2 ring-primary/20">
                <span className="font-semibold text-primary text-sm">
                  {accountDisplayName[0]?.toUpperCase() || 'A'}
                </span>
              </div>
              <div className="flex-1 overflow-hidden">
                <div className="font-medium text-sm">
                  {formatAccountName(accountDisplayName, 16)}
                </div>
                <div className="text-xs text-muted-foreground">{t('dapp.connectedAccount')}</div>
              </div>
            </div>
            {currentAccount && <ZcashConnectionAddresses addresses={currentAccount.addresses} />}
          </div>
        ) : (
          <div className="rounded-xl border border-border bg-card/35 p-3">
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-medium">{accountDisplayName}</div>
              <div className="truncate font-mono text-[11px] text-muted">
                {formatSortAddress(address)}
              </div>
            </div>
          </div>
        )
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            {editingAccounts ? (
              <>
                <button
                  type="button"
                  className="flex items-center gap-1 text-xs font-medium text-primary"
                  onClick={() => setEditingAccounts(false)}
                >
                  <ApprovalBackIcon />
                  {t('common.done')}
                </button>
                <button
                  type="button"
                  className="text-xs font-medium text-primary"
                  onClick={selectAll}
                >
                  {t(allSelected ? 'dapp.deselectOptional' : 'dapp.selectAll')}
                </button>
              </>
            ) : (
              <>
                <span className="text-xs text-muted-foreground">
                  {selectedAccountLabel(t, isEvmConnect, selectedAccounts.length)}
                </span>
                {accounts.length > 1 && (
                  <button
                    type="button"
                    className="flex items-center gap-1 text-xs font-medium text-primary"
                    onClick={() => setEditingAccounts(true)}
                  >
                    <Icon icon="lucide:pencil" className={zcash ? 'w-3.5 h-3.5' : 'size-3.5'} />
                    {t('dapp.editAccounts')}
                  </button>
                )}
              </>
            )}
          </div>
          <div className="space-y-2">
            {editingAccounts
              ? accounts.map(account => {
                  const checked = selectedIds.includes(account.id)
                  return (
                    <button
                      key={account.id}
                      type="button"
                      disabled={account.required}
                      data-dapp-account-option="true"
                      data-dapp-account-required={account.required ? 'true' : 'false'}
                      onClick={() => toggleAccount(account.id)}
                      className={cn(
                        'w-full rounded-xl border p-3 text-left transition-colors',
                        checked ? 'border-primary bg-primary/5' : 'border-border/50 bg-card/40',
                        !zcash && account.required && 'cursor-default'
                      )}
                    >
                      <div className={cn('flex gap-3', zcash ? 'items-center' : 'items-start')}>
                        <div
                          className={cn(
                            'flex size-5 shrink-0 items-center justify-center rounded-md border',
                            !zcash && 'mt-0.5',
                            checked ? 'border-primary bg-primary' : 'border-muted-foreground/40'
                          )}
                        >
                          {checked && (
                            <span className="text-background">
                              <ApprovalCheckIcon />
                            </span>
                          )}
                        </div>
                        <div className={zcash ? 'flex-1 overflow-hidden' : 'min-w-0 flex-1'}>
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-sm font-medium">{account.label}</span>
                            {account.required && (
                              <span className="shrink-0 text-[10px] text-muted-foreground">
                                {zcash ? 'Current' : t('dapp.current')}
                              </span>
                            )}
                          </div>
                          {renderAddress(account)}
                        </div>
                      </div>
                    </button>
                  )
                })
              : selectedAccounts.map(account => (
                  <div
                    key={account.id}
                    className="w-full overflow-hidden rounded-xl border border-primary bg-primary/5 p-3"
                  >
                    <div className="truncate text-sm font-medium">{account.label}</div>
                    {renderAddress(account)}
                  </div>
                ))}
            {zcash && !editingAccounts && selectedAccounts.length === 0 && (
              <div className="rounded-xl p-4 border border-border/50 bg-card/40 text-xs text-muted text-center">
                {t('dapp.noAccounts')}
              </div>
            )}
          </div>
        </div>
      )}
      {zcash && !editingAccounts && selectedAccounts.length > 1 && (
        <WarningBox>
          <div className="flex-1">
            <span className="font-medium">{t('dapp.privacyNotice')}</span>
            <p className="mt-1 text-xs">{t('dapp.linkAccounts')}</p>
          </div>
        </WarningBox>
      )}
      {!editingAccounts && <ConnectionPermissionSummary />}
    </div>
  )
}

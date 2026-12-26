import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import { cn } from '@/lib/utils'
import {
  ApprovalCheckIcon,
  ConnectionPermissionSummary,
  DAppConnectionHeader,
  DAppNetworkCard
} from '@/popup/components/dapp/ApprovalRequestPresentation'
import type { DAppSite } from '@/popup/services/dapp-site'
import { parseChainAccountOptions } from '../utils/accounts'
import { selectedAccountLabel } from '../utils/labels'
import { ApprovalBackIcon } from './back-icon'

export function ConnectChain({
  site,
  data,
  isEvmConnect,
  evmConnectionNetwork,
  accountDisplayName,
  selectedIds,
  editingAccounts,
  onToggleAccount,
  onEditAccounts,
  onDoneEditing,
  onSelectAll
}: {
  readonly site: DAppSite
  readonly data: any
  readonly isEvmConnect: boolean
  readonly evmConnectionNetwork: { readonly label: string; readonly icon: string } | null
  readonly accountDisplayName: string
  readonly selectedIds: string[]
  readonly editingAccounts: boolean
  readonly onToggleAccount: (id: string) => void
  readonly onEditAccounts: () => void
  readonly onDoneEditing: () => void
  readonly onSelectAll: (ids: string[]) => void
}) {
  const { t } = useTranslation()
  const address = typeof data.address === 'string' ? data.address : t('portfolio.unavailable')
  const accounts = parseChainAccountOptions(data.accounts)
  const selectedAccounts = accounts.filter(item => selectedIds.includes(item.id))
  const requiredIds = accounts.filter(item => item.required).map(item => item.id)
  const allSelected = accounts.length > 0 && selectedIds.length === accounts.length
  const canEdit = accounts.length > 1

  return (
    <div className="space-y-4">
      <DAppConnectionHeader {...site} />
      {evmConnectionNetwork && (
        <DAppNetworkCard chain={evmConnectionNetwork.icon} network={evmConnectionNetwork.label} />
      )}
      {accounts.length === 0 && (
        <div className="rounded-xl border border-border bg-card/35 p-3">
          <div className="min-w-0 flex-1">
            <div className="truncate text-sm font-medium">{accountDisplayName}</div>
            <div className="truncate font-mono text-[11px] text-muted">
              {formatSortAddress(address)}
            </div>
          </div>
        </div>
      )}
      {accounts.length > 0 &&
        (editingAccounts ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <button
                type="button"
                className="flex items-center gap-1 text-xs font-medium text-primary"
                onClick={onDoneEditing}
              >
                <ApprovalBackIcon />
                {t('common.done')}
              </button>
              <button
                type="button"
                className="text-xs font-medium text-primary"
                onClick={() =>
                  onSelectAll(allSelected ? requiredIds : accounts.map(item => item.id))
                }
              >
                {t(allSelected ? 'dapp.deselectOptional' : 'dapp.selectAll')}
              </button>
            </div>
            <div className="space-y-2">
              {accounts.map(item => {
                const checked = selectedIds.includes(item.id)
                return (
                  <button
                    key={item.id}
                    type="button"
                    disabled={item.required}
                    data-dapp-account-option="true"
                    data-dapp-account-required={item.required ? 'true' : 'false'}
                    onClick={() => onToggleAccount(item.id)}
                    className={cn(
                      'w-full rounded-xl border p-3 text-left transition-colors',
                      checked ? 'border-primary bg-primary/5' : 'border-border/50 bg-card/40',
                      item.required && 'cursor-default'
                    )}
                  >
                    <div className="flex items-start gap-3">
                      <div
                        className={cn(
                          'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border',
                          checked ? 'border-primary bg-primary' : 'border-muted-foreground/40'
                        )}
                      >
                        {checked && (
                          <span className="text-background">
                            <ApprovalCheckIcon />
                          </span>
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-medium">{item.label}</span>
                          {item.required && (
                            <span className="shrink-0 text-[10px] text-muted-foreground">
                              {t('dapp.current')}
                            </span>
                          )}
                        </div>
                        <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                          {item.address}
                        </div>
                      </div>
                    </div>
                  </button>
                )
              })}
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="text-xs text-muted-foreground">
                {selectedAccountLabel(t, isEvmConnect, selectedAccounts.length)}
              </span>
              {canEdit && (
                <button
                  type="button"
                  className="flex items-center gap-1 text-xs font-medium text-primary"
                  onClick={onEditAccounts}
                >
                  <Icon icon="lucide:pencil" className="size-3.5" />
                  {t('dapp.editAccounts')}
                </button>
              )}
            </div>
            <div className="space-y-2">
              {selectedAccounts.map(item => (
                <div
                  key={item.id}
                  className="w-full overflow-hidden rounded-xl border border-primary bg-primary/5 p-3"
                >
                  <div className="truncate text-sm font-medium">{item.label}</div>
                  <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                    {item.address}
                  </div>
                </div>
              ))}
            </div>
          </div>
        ))}
      {!editingAccounts && <ConnectionPermissionSummary />}
    </div>
  )
}

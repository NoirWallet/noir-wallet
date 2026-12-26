import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { formatAccountName } from '@/lib/format'
import { cn } from '@/lib/utils'
import {
  ApprovalCheckIcon,
  ConnectionPermissionSummary,
  DAppConnectionHeader
} from '@/popup/components/dapp/ApprovalRequestPresentation'
import { ZcashConnectionAddresses } from '@/popup/components/dapp/ZcashConnectionAddresses'
import { WarningBox } from '@/popup/components/ui/WarningBox'
import type { DAppSite } from '@/popup/services/dapp-site'
import type { AccountData } from '@/types'
import { parseBatchAccountOptions } from '../utils/accounts'
import { selectedAccountLabel } from '../utils/labels'
import { ApprovalBackIcon } from './back-icon'

export function ConnectZcash({
  site,
  data,
  accountDisplayName,
  currentAccount,
  selectedIds,
  editingAccounts,
  onToggleAccount,
  onEditAccounts,
  onDoneEditing,
  onSelectAll
}: {
  readonly site: DAppSite
  readonly data: any
  readonly accountDisplayName: string
  readonly currentAccount: AccountData | null | undefined
  readonly selectedIds: string[]
  readonly editingAccounts: boolean
  readonly onToggleAccount: (id: string) => void
  readonly onEditAccounts: () => void
  readonly onDoneEditing: () => void
  readonly onSelectAll: (ids: string[]) => void
}) {
  const { t } = useTranslation()
  const accounts = parseBatchAccountOptions(data.accounts)
  const requiredIds = accounts.filter(item => item.required).map(item => item.id)
  const multi = accounts.length > 0
  const allSelected = accounts.length > 0 && selectedIds.length === accounts.length
  const selectedAccounts = accounts.filter(a => selectedIds.includes(a.id))
  const canEdit = accounts.length > 1

  return (
    <div className="space-y-4">
      <DAppConnectionHeader {...site} />

      {!multi ? (
        <div className="bg-card/50 rounded-xl p-4 border border-border/50 space-y-3 backdrop-blur-sm">
          <div className="flex items-center gap-3 pb-3 border-b border-border/50">
            <div className="w-10 h-10 rounded-full bg-gradient-to-br from-primary/20 to-primary/5 flex items-center justify-center ring-2 ring-primary/20">
              <span className="font-semibold text-primary text-sm">
                {accountDisplayName[0]?.toUpperCase() || 'A'}
              </span>
            </div>
            <div className="flex-1 overflow-hidden">
              <div className="font-medium text-sm">{formatAccountName(accountDisplayName, 16)}</div>
              <div className="text-xs text-muted-foreground">{t('dapp.connectedAccount')}</div>
            </div>
          </div>
          {currentAccount && <ZcashConnectionAddresses addresses={currentAccount.addresses} />}
        </div>
      ) : editingAccounts ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between">
            <button
              type="button"
              className="text-xs text-primary font-medium flex items-center gap-1"
              onClick={onDoneEditing}
            >
              <ApprovalBackIcon />
              {t('common.done')}
            </button>
            <button
              type="button"
              className="text-xs text-primary font-medium"
              onClick={() => onSelectAll(allSelected ? requiredIds : accounts.map(item => item.id))}
            >
              {t(allSelected ? 'dapp.deselectOptional' : 'dapp.selectAll')}
            </button>
          </div>
          <div className="space-y-2">
            {accounts.map(acc => {
              const checked = selectedIds.includes(acc.id)
              return (
                <button
                  key={acc.id}
                  type="button"
                  disabled={acc.required}
                  data-dapp-account-option="true"
                  data-dapp-account-required={acc.required ? 'true' : 'false'}
                  onClick={() => onToggleAccount(acc.id)}
                  className={cn(
                    'w-full text-left rounded-xl p-3 border transition-colors',
                    checked ? 'border-primary bg-primary/5' : 'border-border/50 bg-card/40'
                  )}
                >
                  <div className="flex items-center gap-3">
                    <div
                      className={cn(
                        'w-5 h-5 rounded-md border flex items-center justify-center shrink-0',
                        checked ? 'bg-primary border-primary' : 'border-muted-foreground/40'
                      )}
                    >
                      {checked && (
                        <span className="text-background">
                          <ApprovalCheckIcon />
                        </span>
                      )}
                    </div>
                    <div className="flex-1 overflow-hidden">
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate font-medium text-sm">{acc.label}</span>
                        {acc.required && (
                          <span className="shrink-0 text-[10px] text-muted-foreground">
                            Current
                          </span>
                        )}
                      </div>
                      <ZcashConnectionAddresses addresses={acc.addresses} />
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
              {selectedAccountLabel(t, false, selectedAccounts.length)}
            </span>
            {canEdit && (
              <button
                type="button"
                className="text-xs text-primary font-medium flex items-center gap-1"
                onClick={onEditAccounts}
              >
                <Icon icon="lucide:pencil" className="w-3.5 h-3.5" />
                {t('dapp.editAccounts')}
              </button>
            )}
          </div>
          <div className="space-y-2">
            {selectedAccounts.length === 0 ? (
              <div className="rounded-xl p-4 border border-border/50 bg-card/40 text-xs text-muted text-center">
                {t('dapp.noAccounts')}
              </div>
            ) : (
              selectedAccounts.map(acc => (
                <div
                  key={acc.id}
                  className="w-full rounded-xl p-3 border border-primary bg-primary/5 overflow-hidden"
                >
                  <div className="font-medium text-sm truncate">{acc.label}</div>
                  <ZcashConnectionAddresses addresses={acc.addresses} />
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {!editingAccounts && multi && selectedAccounts.length > 1 && (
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

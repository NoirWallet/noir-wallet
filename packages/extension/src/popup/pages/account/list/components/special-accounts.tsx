import { useTranslation } from '@/i18n'
import { accountListKey, hasAccountMenuAddAction } from '@/services/account/account-list-model'
import { AccountListItem, type AccountItemBindings } from './account-list-item'

export function SpecialAccounts({
  kind,
  bindings
}: {
  kind: 'pinned' | 'hidden'
  bindings: AccountItemBindings
}) {
  const { t } = useTranslation()
  const { wallets, walletAddAccountActions, pinnedAccounts, hiddenAccounts } = bindings.list
  const accounts = kind === 'pinned' ? pinnedAccounts : hiddenAccounts
  if (accounts.length === 0) return null
  return (
    <div>
      <div className="px-5 py-3">
        {kind === 'pinned' ? (
          <span className="text-xs font-medium text-muted">{t('account.pinned')}</span>
        ) : (
          <span className="text-sm font-medium text-muted">
            {t('account.hidden', { count: accounts.length })}
          </span>
        )}
      </div>
      <div>
        {accounts.map(entry => {
          const key = accountListKey(entry.walletId, entry.id)
          if (entry.nativeAccount) {
            return (
              <AccountListItem
                key={key}
                item={{ kind: 'native', account: entry.nativeAccount }}
                bindings={bindings}
              />
            )
          }
          const wallet = wallets.find(candidate => candidate.id === entry.walletId)
          const account = wallet?.accounts.find(candidate => candidate.id === entry.id)
          if (!wallet || !account) return null
          const addAccount = walletAddAccountActions.get(wallet.id)
          return (
            <AccountListItem
              key={key}
              item={{ kind: 'retained', wallet, account }}
              addAccount={hasAccountMenuAddAction(wallet, addAccount) ? addAccount : undefined}
              bindings={bindings}
            />
          )
        })}
      </div>
    </div>
  )
}

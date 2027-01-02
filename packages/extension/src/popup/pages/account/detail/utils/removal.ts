import type { Translator } from '@/i18n/translator'
import type { AccountNetworksCatalogView } from '@/services/account/account-networks-client'
import type { FullDetailScope } from '../hooks/use-scope'

export function walletRemoval(
  { walletId, accountId, wallet, accountName, isHardwareWallet, isLedgerWallet }: FullDetailScope,
  catalog: AccountNetworksCatalogView | null,
  t: Translator
) {
  const accounts = catalog?.accounts.filter(item => item.walletId === walletId)
  const current = accounts?.find(item => item.accountId === accountId)
  if (!catalog || !accounts || !current) throw new Error(t('account.inventoryUnavailable'))

  const accountIds = Object.freeze(accounts.map(item => item.accountId))
  const removesLastWallet = accounts.length === catalog.accounts.length
  if (wallet && !isHardwareWallet) {
    return { kind: 'verify', accountIds, removesLastWallet } as const
  }

  const warning = isHardwareWallet
    ? t('account.removeHardwareWarning', {
        name: isLedgerWallet ? accountName : (wallet?.name ?? current.walletDisplayName)
      })
    : t('account.removeImportedWarning', { name: accountName })
  return {
    kind: 'wallet',
    accountIds,
    title: t('account.removeWallet'),
    message: removesLastWallet ? `${warning} ${t('account.removeLastWalletNotice')}` : warning
  } as const
}

import { useTranslation } from '@/i18n'
import { getAccountDisplayName } from '@/lib/format'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useWalletStore } from '@/store/wallet-store'

export type ApprovalBinding = {
  readonly walletId: string
  readonly accountId: string
}

export function useScope(approvalBinding: ApprovalBinding | null) {
  const { t } = useTranslation()
  const {
    getCurrentAccount,
    getAccount,
    currentWalletId: activeWalletId,
    currentNetwork,
    accountDisplayNames
  } = useWalletStore()
  const currentWalletId = approvalBinding?.walletId ?? activeWalletId
  const {
    activeAccount: storageV2Account,
    catalog,
    loading: accountNetworksLoading,
    refresh: refreshAccountNetworks
  } = useActiveAccountNetworks()
  const currentAccount = approvalBinding
    ? getAccount(approvalBinding.walletId, approvalBinding.accountId)
    : getCurrentAccount()
  const accountDisplayName =
    (approvalBinding ? undefined : storageV2Account?.accountDisplayName) ??
    (currentAccount && currentWalletId
      ? getAccountDisplayName(
          currentWalletId,
          currentAccount.id,
          currentAccount.name,
          accountDisplayNames
        )
      : t('onboarding.accountNameExample'))

  return {
    currentWalletId,
    currentNetwork,
    currentAccount,
    accountDisplayName,
    storageV2Account,
    catalog,
    accountNetworksLoading,
    refreshAccountNetworks
  }
}

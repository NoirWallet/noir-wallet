import { useTranslation } from '@/i18n'
import { useSearchParams } from 'react-router-dom'
import { isRetainedV1UpgradeAccount } from '@/core/wallet/account-network-selection'
import { AccountNetworkFamilyChoices } from '@/popup/components/account/AccountNetworkFamilyChoices'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { Button } from '@/popup/components/ui/button'
import { useWalletStore } from '@/store/wallet-store'
import type { AccountData } from '@/types'
import { ZcashHistorySection } from './components/zcash-history-section'
import { useAddressPreviews } from './hooks/use-address-previews'
import { useNetworkSelection } from './hooks/use-network-selection'
import { useNetworkOptions } from './hooks/use-network-options'

export function ManageAccountNetworks() {
  const { t } = useTranslation()
  const [params] = useSearchParams()
  const walletId = params.get('walletId')
  const accountId = params.get('accountId')
  const wallet = useWalletStore(state => state.wallets.find(item => item.id === walletId))
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const account = wallet?.accounts.find(item => item.id === accountId)
  const options = useNetworkOptions(account, params.get('add'))
  if (
    !walletId ||
    !accountId ||
    !account ||
    !wallet ||
    (wallet.keySource !== undefined && wallet.keySource !== 'software')
  ) {
    return (
      <div className="page-container">
        <PageHeader title={t('settings.networks')} showBack />
        <div className="page-content flex items-center justify-center text-sm text-muted">
          {t('account.unavailable')}
        </div>
      </div>
    )
  }
  const guideMode =
    params.get('guide') === 'v1' && isRetainedV1UpgradeAccount(wallet, account, currentNetwork)
  return (
    <ReadyAccountNetworks
      walletId={walletId}
      account={account}
      guideMode={guideMode}
      options={options}
    />
  )
}

function ReadyAccountNetworks({
  walletId,
  account,
  guideMode,
  options
}: {
  walletId: string
  account: AccountData
  guideMode: boolean
  options: ReturnType<typeof useNetworkOptions>
}) {
  const { t } = useTranslation()
  const accountId = account.id
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const previews = useAddressPreviews(walletId, accountId, currentNetwork)
  const selection = useNetworkSelection(
    options,
    { walletId, account, currentNetwork, guideMode, currentWalletId, currentAccountId },
    previews.refreshAddresses
  )
  const needsAccountSwitch = currentWalletId !== walletId || currentAccountId !== accountId

  return (
    <div className="page-container">
      <PageHeader
        title={t('account.addNetworksTitle')}
        showBack
        onBack={selection.leave}
        backDisabled={selection.saving}
      />
      <div className="page-content min-w-0 px-4 pb-4 pt-0">
        <AccountNetworkFamilyChoices
          availableFamilies={options.available}
          selectedFamilies={selection.selected}
          initialSelectedFamilies={options.initial}
          variant="management"
          disabled={selection.saving}
          requireSelection
          addressPreviews={previews.addressPreviews}
          addressesLoading={previews.addressesLoading}
          hideMissingAddressPreviews
          onChange={selection.changeSelected}
        />
        {selection.choosingZcashHistory && (
          <ZcashHistorySection
            history={selection.history}
            date={selection.date}
            height={selection.height}
            recoveryFloor={selection.recoveryFloor}
            saving={selection.saving}
            onHistoryChange={selection.setHistory}
            onDateChange={selection.setDate}
            onHeightChange={selection.setHeight}
          />
        )}
      </div>
      <div className="page-footer space-y-3">
        {selection.error && (
          <p role="alert" className="text-sm text-destructive">
            {selection.error}
          </p>
        )}
        <Button
          className="h-[45px] w-full"
          disabled={
            selection.saving ||
            (selection.changed && selection.selected.length === 0) ||
            (!guideMode && !selection.changed)
          }
          isLoading={selection.saving}
          onClick={() => {
            if (selection.changed) void selection.save()
            else selection.leave()
          }}
        >
          {selection.changed || !guideMode
            ? needsAccountSwitch
              ? t('account.switchAndSave')
              : t('common.save')
            : t('common.done')}
        </Button>
      </div>
    </div>
  )
}

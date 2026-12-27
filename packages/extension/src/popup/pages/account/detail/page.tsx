import { useTranslation } from '@/i18n'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { useNavigate } from '@/popup/provider/Router'
import { openHardwareConnectTab } from '@/lib/hardware-tab'
import { zcashSettingsPath } from '@/services/account/account-network-presentation'
import { Profile } from './components/profile'
import { ActionRow } from './components/action-row'
import { MoreMenu } from './components/more-menu'
import { RenameDialog } from './components/rename-dialog'
import { RemovalDialog } from './components/removal-dialog'
import { useRemoval } from './hooks/use-removal'
import { useScope } from './hooks/use-scope'
import { useAccountRoute } from '../use-account-route'

export function AccountDetail() {
  const route = useAccountRoute()
  return <AccountDetails key={JSON.stringify([route.walletId, route.accountId])} route={route} />
}

function AccountDetails({ route }: { route: ReturnType<typeof useAccountRoute> }) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const removal = useRemoval()
  const scope = useScope(route, removal.removing)

  if (scope.kind === 'missing') {
    return (
      <div className="page-container">
        <PageHeader title={t('account.detailsTitle')} showBack />
        <div className="flex flex-1 items-center justify-center px-5" role="status">
          <p className="text-center text-muted">
            {scope.loading ? t('common.loading') : t('portfolio.noAccount')}
          </p>
        </div>
      </div>
    )
  }
  const { walletId, accountId, accountName } = scope
  const query = new URLSearchParams({ walletId, accountId })
  const addresses = (
    <ActionRow
      icon="lucide:layers-3"
      label={t('portfolio.address')}
      onClick={() => navigate(`/addresses-list?${query}`)}
    />
  )

  return (
    <div className="page-container">
      <PageHeader
        title={t('account.detailsTitle')}
        showBack
        rightContent={scope.kind === 'full' && <MoreMenu scope={scope} />}
      />
      <div className="page-content min-h-0 !px-0 !pt-4">
        <Profile walletId={walletId} name={accountName} />
        {scope.kind === 'fallback' ? (
          addresses
        ) : (
          <div>
            <RenameDialog scope={scope} />
            {addresses}
            {scope.zcashEnabled && (
              <ActionRow
                icon="lucide:settings"
                label={t('portfolio.zcashSettings')}
                onClick={() => navigate(zcashSettingsPath(walletId, accountId))}
              />
            )}
            {scope.isLedgerWallet ? (
              <ActionRow
                icon="lucide:hard-drive"
                label={t('account.addNetworks')}
                onClick={() => openHardwareConnectTab('ledger', { walletId, accountId })}
              />
            ) : (
              scope.hasSeedPhrase && (
                <ActionRow
                  icon="lucide:network"
                  label={t('settings.networks')}
                  onClick={() => navigate(`/account-networks?${query}`)}
                />
              )
            )}
            {scope.canExportViewingKey && (
              <ActionRow
                icon="lucide:key-round"
                label={t('account.exportViewingKey')}
                onClick={() => navigate(`/export-viewing-key?${query}`)}
              />
            )}
            {scope.isHardwareWallet ? (
              <ActionRow
                icon="lucide:hard-drive"
                label={t('account.walletType')}
                value={t('account.hardwareType', {
                  vendor: scope.isLedgerWallet ? 'Ledger' : 'Keystone'
                })}
              />
            ) : (
              scope.hasSeedPhrase && (
                <ActionRow
                  icon="lucide:panel-left"
                  label={t('account.seedPhrase')}
                  onClick={() => navigate(`/view-seed-phrase?${query}`)}
                />
              )
            )}
            {!scope.isHardwareWallet && (
              <ActionRow
                icon="lucide:key-round"
                label={t('account.privateKeyMenu')}
                onClick={() => navigate(`/export-private-key?${query}`)}
              />
            )}
          </div>
        )}
        {scope.kind === 'full' && (
          <ActionRow
            icon="lucide:trash-2"
            label={t('account.deleteAccount')}
            danger
            onClick={() => void removal.startRemoval(scope)}
          />
        )}
      </div>
      {scope.kind === 'full' && <RemovalDialog scope={scope} removal={removal} />}
    </div>
  )
}

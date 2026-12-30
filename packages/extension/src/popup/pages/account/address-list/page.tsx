import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { accountNetworksPath } from '@/lib/wallet-entry'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { InlineError } from '@/popup/components/common/InlineError'
import { CopyToast } from '@/popup/components/common/CopyToast'
import { PrivateAddressWarningDialog } from '@/popup/components/account/PrivateAddressWarningDialog'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { Button } from '@/popup/components/ui/button'
import { SearchInput } from '@/popup/components/ui/input'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { Tooltip } from '@/popup/components/ui/tooltip'
import { useNavigate } from '@/popup/provider/Router'
import {
  addIncognitoNetworkPath,
  zcashSettingsPath
} from '@/services/account/account-network-presentation'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import type { AccountNetworkView } from '@/services/account/account-networks-client'
import { EvmGroup } from './components/evm-group'
import { MissingFamilyRow } from './components/missing-family-row'
import { NetworkGroup } from './components/network-group'
import { OtherChainsBar } from './components/other-chains-bar'
import { QrDialog } from './components/qr-dialog'
import type { ActiveAccountIdentity } from '@/core/accounts/active-account-identity'
import { MissingAccount } from '../missing-account'
import { useActions } from './hooks/use-actions'
import { useCatalog } from './hooks/use-catalog'
import { useIncognito } from './hooks/use-incognito'
import { useScope, type ReadyAddressListScope } from './hooks/use-scope'

export function AddressesList({
  receive = false,
  receiveAccount
}: {
  readonly receive?: boolean
  readonly receiveAccount?: ActiveAccountIdentity
}) {
  const scope = useScope(receive, receiveAccount)
  if (!scope) return <MissingAccount title="portfolio.address" />
  return <ReadyAddressList key={scope.remountKey} scope={scope} />
}

function ReadyAddressList({ scope }: { readonly scope: ReadyAddressListScope }) {
  const actions = useActions(scope)
  const catalog = useCatalog(scope, actions.resetActions)
  const view = useIncognito(scope, catalog, actions.hidePrivateAddresses)

  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const { walletId, accountId, receive, preferredReceiveScheme } = scope
  const { loading, error, catalogAccount, incognito, reload } = catalog
  const { networkQuery, groups, missingFamilies, verification, addressMode } = view
  const AddressLoadError = receive ? TransactionNotice : InlineError

  const renderNetwork = (network: AccountNetworkView) => (
    <NetworkGroup
      key={network.chain.id}
      network={network}
      actions={actions}
      preferredReceiveScheme={network.chain.family === 'zcash' ? preferredReceiveScheme : undefined}
      mode={addressMode}
      onOpenSettings={
        network.chain.family === 'zcash'
          ? () => navigate(zcashSettingsPath(walletId, accountId))
          : undefined
      }
    />
  )

  const addMissingFamily = (family: AccountNetworkFamily) => {
    navigate(
      family !== 'zcash'
        ? addIncognitoNetworkPath(walletId, accountId, family)
        : accountNetworksPath(walletId, accountId)
    )
  }

  return (
    <div className="page-container">
      <CopyToast
        show={actions.showToast}
        error={actions.copyFailed}
        message={t('portfolio.addressCopied')}
      />
      <PageHeader
        title={t('portfolio.address')}
        showBack
        rightContent={
          view.canManageNetworks ? (
            <Tooltip content={t('portfolio.manageNetworks')} side="bottom">
              <button
                type="button"
                aria-label={t('portfolio.manageNetworks')}
                className="wallet-interactive flex size-8 shrink-0 items-center justify-center rounded-md text-muted hover:bg-white/5 hover:text-foreground active:bg-white/10 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
                onClick={() => navigate(accountNetworksPath(walletId, accountId))}
              >
                <Icon icon="lucide:settings-2" width={16} height={16} />
              </button>
            </Tooltip>
          ) : undefined
        }
      />

      <div className="page-content min-h-0 !px-4 !pt-2">
        <SearchInput
          value={networkQuery}
          onChange={event => view.setNetworkQuery(event.target.value)}
          placeholder={t('portfolio.searchNetwork')}
          aria-label={t('portfolio.searchNetwork')}
          className="h-[46px] rounded-lg text-sm font-normal leading-[18px]"
          iconSize={18}
        />

        {loading ? (
          <ListSkeleton rows={4} label={t('portfolio.loadingAddresses')} className="mt-5" card />
        ) : error ? (
          <AddressLoadError
            message={t(`portfolio.${error}`)}
            retryLabel={t(receive ? 'portfolio.tryAgain' : 'common.retry')}
            onRetry={error === 'loadAccountAddressesFailed' ? reload : undefined}
            className="mt-5"
          />
        ) : groups.filtered.length === 0 && missingFamilies.length === 0 ? (
          <p role="status" className="py-10 text-center text-sm leading-5 text-muted">
            {t('portfolio.noMatchingNetworks')}
          </p>
        ) : (
          <div
            role="region"
            className="mt-3 pb-4"
            aria-label={t('portfolio.accountNetworkAddresses')}
          >
            {!receive && incognito.canExtend && !networkQuery.trim() && (
              <>
                <Button
                  className="w-full"
                  variant="outline"
                  disabled={verification === 'pending'}
                  onClick={view.extendIncognito}
                >
                  <Icon icon="lucide:shield-check" width={16} />
                  {t('hardware.extendIncognito')}
                </Button>
                {verification === 'failed' && (
                  <p role="alert" className="mt-2 text-sm text-danger">
                    {t('hardware.walletCheckFailed')}
                  </p>
                )}
              </>
            )}
            {missingFamilies.includes('zcash') && (
              <MissingFamilyRow family="zcash" onAdd={() => addMissingFamily('zcash')} />
            )}
            {groups.zcash.map(renderNetwork)}
            {missingFamilies
              .filter(family => family !== 'zcash' && family !== 'near')
              .map(family => (
                <MissingFamilyRow
                  key={family}
                  family={family}
                  onAdd={() => addMissingFamily(family)}
                />
              ))}
            {groups.showOtherChains && <OtherChainsBar view={view} />}
            {groups.evm.length > 0 && (
              <EvmGroup network={groups.evm[0]} mode={addressMode} actions={actions}>
                {groups.evm.map(renderNetwork)}
              </EvmGroup>
            )}
            {groups.otherChains.map(renderNetwork)}
            {missingFamilies.includes('near') && (
              <MissingFamilyRow family="near" onAdd={() => addMissingFamily('near')} />
            )}
          </div>
        )}
      </div>

      <QrDialog scope={scope} catalogAccount={catalogAccount} actions={actions} />

      <PrivateAddressWarningDialog
        address={actions.privateAddressAction?.address ?? null}
        showQr={Boolean(actions.privateAddressAction?.qrTarget)}
        onClose={actions.closePrivateAddress}
        onConfirm={actions.confirmPrivateAddress}
      />
    </div>
  )
}

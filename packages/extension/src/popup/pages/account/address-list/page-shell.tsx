import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { InlineError } from '@/popup/components/common/InlineError'
import { CopyToast } from '@/popup/components/common/CopyToast'
import { PrivateAddressWarningDialog } from '@/popup/components/account/PrivateAddressWarningDialog'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { Button } from '@/popup/components/ui/button'
import { SearchInput } from '@/popup/components/ui/input'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { useNavigate } from '@/popup/provider/Router'
import {
  addIncognitoNetworkPath,
  zcashSettingsPath
} from '@/services/account/account-network-presentation'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import type { AccountNetworkView } from '@/services/account/account-networks-client'
import type { useActions } from './hooks/use-actions'
import type { useCatalog } from './hooks/use-catalog'
import type { useIncognito } from './hooks/use-incognito'
import type { ReadyAddressListScope } from './utils/scope'
import { EvmGroup } from './components/evm-group'
import { MissingFamilyRow } from './components/missing-family-row'
import { NetworkGroup } from './components/network-group'
import { OtherChainsBar } from './components/other-chains-bar'
import { QrDialog } from './components/qr-dialog'

export function PageShell({
  scope,
  catalog,
  view,
  actions
}: {
  readonly scope: ReadyAddressListScope
  readonly catalog: ReturnType<typeof useCatalog>
  readonly view: ReturnType<typeof useIncognito>
  readonly actions: ReturnType<typeof useActions>
}) {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const { walletId, accountId, receive, preferredReceiveScheme } = scope
  const { loading, error, canRetry, catalogAccount } = catalog
  const {
    networkQuery,
    setNetworkQuery,
    groups,
    missingFamilies,
    incognito,
    verification,
    extendIncognito,
    showAddresses,
    addressMode,
    setMode,
    canStartSetup,
    incognitoSetup,
    resumeIncognitoSetup,
    reload
  } = view
  const AddressLoadError = receive ? TransactionNotice : InlineError

  const renderNetwork = (network: AccountNetworkView) => (
    <NetworkGroup
      key={network.chain.id}
      network={network}
      bonsai={network.chain.family === 'zcash' ? actions.bonsai : undefined}
      preferredReceiveScheme={network.chain.family === 'zcash' ? preferredReceiveScheme : undefined}
      mode={addressMode}
      onCopy={actions.copyAddress}
      isCopied={actions.isCopied}
      onCopyPrivateExecution={actions.copyPrivateExecution}
      onShowQr={actions.showQr}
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
        : `/account-networks?walletId=${encodeURIComponent(walletId)}&accountId=${encodeURIComponent(accountId)}`
    )
  }

  return (
    <div className="page-container">
      <CopyToast
        show={actions.showToast}
        error={actions.copyFailed}
        message={t('portfolio.addressCopied')}
      />
      <PageHeader title={t('portfolio.address')} showBack />

      <div className="page-content min-h-0 !px-4 !pt-2">
        <SearchInput
          value={networkQuery}
          onChange={event => setNetworkQuery(event.target.value)}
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
            onRetry={canRetry ? reload : undefined}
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
                  onClick={() => void extendIncognito()}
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
            {groups.showOtherChains && (
              <OtherChainsBar
                showAddresses={showAddresses}
                addressMode={addressMode}
                canSetup={incognito.canSetup}
                canStartSetup={canStartSetup}
                setupStatus={incognitoSetup.status}
                resumeSetup={resumeIncognitoSetup}
                requiresBinding={incognito.requiresBinding}
                onModeChange={setMode}
                onRetrySetup={incognitoSetup.retry}
                completeSetup={incognitoSetup.complete}
                onSetupCompleted={reload}
              />
            )}
            {groups.firstEvm && (
              <EvmGroup
                networks={groups.evm}
                address={groups.evmAddress}
                expanded={actions.evmExpanded}
                mode={addressMode}
                bonsai={actions.bonsai}
                preferredReceiveScheme={preferredReceiveScheme}
                copied={actions.isCopied('evm-header')}
                onToggle={actions.setEvmExpanded}
                onCopy={actions.copyAddress}
                isCopied={actions.isCopied}
                onCopyPrivateExecution={actions.copyPrivateExecution}
                onShowQr={actions.showQr}
                onCopyHeader={() =>
                  groups.evmAddress && actions.copyEvmHeader(groups.evmAddress, addressMode)
                }
                onShowHeaderQr={() =>
                  groups.evmAddress &&
                  actions.showEvmQr(groups.firstEvm!, groups.evmAddress, addressMode)
                }
              />
            )}
            {groups.otherChains.map(renderNetwork)}
            {missingFamilies.includes('near') && (
              <MissingFamilyRow family="near" onAdd={() => addMissingFamily('near')} />
            )}
          </div>
        )}
      </div>

      <QrDialog
        walletId={walletId}
        accountId={accountId}
        catalogAccount={catalogAccount}
        qrTarget={actions.qrTarget}
        bonsai={actions.bonsai}
        preferredReceiveScheme={preferredReceiveScheme}
        copied={actions.isCopied('qr-address')}
        onClose={actions.closeQr}
        onCopy={actions.copyQrAddress}
      />

      <PrivateAddressWarningDialog
        address={actions.privateAddressAction?.address ?? null}
        showQr={Boolean(actions.privateAddressAction?.qrTarget)}
        onClose={actions.closePrivateAddress}
        onConfirm={actions.confirmPrivateAddress}
      />
    </div>
  )
}

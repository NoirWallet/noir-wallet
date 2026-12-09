import { SendCopyScope, useSendCopy } from '@/popup/i18n/send-scope'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { homeActivityPath } from '@/popup/services/home-navigation'
import { useSendAssetSelection } from '../hooks/use-send-asset-selection'
import { useSendDestinations } from '../hooks/use-send-destinations'
import { useSendDomainSession } from '../hooks/use-send-domain-session'
import { useSendEntry } from '../hooks/use-send-entry'
import { isRequestedZcashShieldProvider } from '../utils/send-domain-session'
import { SendAssetPicker } from './send-asset-picker'
import { SendConfidentialSlot } from './send-confidential-slot'
import { SendCrossChainScreen } from './send-cross-chain-screen'
import { SendNetworkForms } from './send-network-forms'
import { SendPageHeader } from './send-page-header'
import { SendResultScreen } from './send-result-screen'
import { SendSourcePicker } from './send-source-picker'
import { ZcashSendForm } from './zcash-send-form'

export function SendAssetFlow() {
  const entry = useSendEntry()
  const domain = useSendDomainSession(entry)
  const selection = useSendAssetSelection(entry, domain)
  const destinations = useSendDestinations(entry, domain, selection)
  const localizedPublicSend = !domain.shieldActive && !domain.currentAssetPicker?.resumeCrossChain
  const { t } = useSendCopy(localizedPublicSend)
  const returnToEntry = entry.returnToEntry(domain.shieldActive)
  const loadingSendAssets = entry.accountLoading || entry.loadStatus === 'loading'
  const preparingRequestedAsset = Boolean(
    !domain.assetPickerOpen && entry.requestedAssetId && !selection.selection && loadingSendAssets
  )
  const showPublicAssetPicker =
    !domain.shieldActive &&
    !domain.sourcePicker &&
    (domain.assetPickerOpen ||
      (!selection.selection && !domain.currentSession.publicZcash && !preparingRequestedAsset))
  const dismissAssetPicker = () => {
    if (domain.currentAssetPicker?.resumeCrossChain) {
      destinations.startCrossChainSend(domain.currentAssetPicker.resumeCrossChain)
    } else if (selection.selection || domain.currentSession.publicZcash) {
      domain.setAssetPickerOpen(false)
    } else {
      returnToEntry()
    }
  }
  const dismissSourcePicker = () => {
    if (domain.sourcePicker?.initial) returnToEntry()
    else domain.setSourcePicker(null)
  }
  const requestedZcashProvider = isRequestedZcashShieldProvider({
    entryScopeValid: entry.entryScopeValid,
    zcashEnabled: entry.zcashEnabled,
    provider: entry.searchParams.get('provider')
  })

  if (
    destinations.submission &&
    selection.selection &&
    destinations.submission.family === selection.selection.chain.chain.family
  ) {
    return (
      <SendResultScreen
        selection={selection.selection}
        submission={destinations.submission}
        onDone={destinations.leaveOnchainResult}
        onViewActivity={transactionId =>
          destinations.leaveOnchainResult(homeActivityPath('public', transactionId), true)
        }
      />
    )
  }

  if (destinations.activeCrossChainSend) {
    return <SendCrossChainScreen entry={entry} destinations={destinations} onBack={returnToEntry} />
  }

  const screen = (
    <>
      {!(domain.nearActive && domain.shieldReviewing) &&
        !(domain.zcashActive && domain.zcashReviewing) && (
          <SendPageHeader
            shieldActive={domain.shieldActive}
            shieldProviders={domain.availableShieldProviders}
            onSwitchMode={domain.switchMode}
            disabled={
              domain.shieldBusy ||
              domain.shieldReviewing ||
              domain.zcashBusy ||
              domain.zcashReviewing
            }
            backDisabled={domain.shieldBusy || domain.zcashBusy}
            onBack={returnToEntry}
          />
        )}
      <SendSourcePicker
        sendEntryKey={entry.sendEntryKey}
        domain={domain}
        assets={selection.assets}
        onDismiss={dismissSourcePicker}
        onSelectPublicAsset={destinations.selectAssetFromPublicZcash}
      />
      <SendConfidentialSlot
        entry={entry}
        domain={domain}
        selection={selection}
        startCrossChainSend={destinations.startCrossChainSend}
      />
      {domain.currentSession.zcashVisited && (
        <ZcashSendForm
          key={entry.sendEntryKey}
          active={domain.zcashActive}
          initialFundingSource={domain.currentSession.zcashInitialFundingSource}
          fundingSourceSelection={domain.activeZcashFundingSelection}
          onStateChange={domain.handleZcashStateChange}
          destinationNetworks={
            !domain.shieldActive && destinations.zcashNetworkOption
              ? destinations.zcashDestinationNetworks
              : []
          }
          onSelectDestinationNetwork={destinations.selectNativePublicNetwork}
          onSelectAsset={fundingSource =>
            domain.openSourcePicker(fundingSource === 'shielded' ? 'shield' : 'zcash-public')
          }
        />
      )}
      {domain.shieldActive &&
        !domain.sourcePicker &&
        !entry.accountLoading &&
        !entry.contextChanging &&
        domain.currentSession.shieldProvider === 'zcash-shield' &&
        !domain.currentSession.zcashVisited && (
          <div className="page-content px-4 pt-4">
            <TransactionNotice
              message={
                requestedZcashProvider
                  ? 'Shielded ZEC is unavailable for this account.'
                  : 'Shield is unavailable for this account.'
              }
            />
          </div>
        )}
      <SendNetworkForms
        entry={entry}
        domain={domain}
        selection={selection.selection}
        destinations={destinations}
      />
      <SendAssetPicker
        open={showPublicAssetPicker}
        sendEntryKey={entry.sendEntryKey}
        publicZcash={domain.currentSession.publicZcash}
        selectedAssetId={
          domain.currentSession.publicZcash ? undefined : selection.selection?.asset.asset.id
        }
        assets={selection.assets}
        onDismiss={dismissAssetPicker}
        onSelect={destinations.selectReturnedSource}
      />
      {!domain.shieldActive && preparingRequestedAsset && (
        <div className="page-content !px-4 pt-4">
          <ListSkeleton label={t('loadingAsset')} />
        </div>
      )}
    </>
  )
  return <SendCopyScope enabled={localizedPublicSend}>{screen}</SendCopyScope>
}

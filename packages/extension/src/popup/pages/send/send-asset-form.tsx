import { TokenSelectorDialog } from '@/popup/components/tokens/TokenSelectorDialog'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import {
  sendModeLabels,
  TransactionModeDropdown
} from '@/popup/components/transaction/TransactionModeDropdown'
import { ShieldTokenPicker } from '@/popup/components/tokens/ShieldTokenPicker'
import { ConfidentialSendForm } from '@/popup/components/transaction/ConfidentialSendForm'
import { NetworkSendForm } from '@/popup/components/transaction/NetworkSendForm'
import { SwapSettingsButton } from '@/popup/components/swap/SwapSettings'
import { useSettingsStore } from '@/store/settings-store'
import type { useSendAssetFlow } from './hooks/use-send-asset-flow'
import { AssetSelection } from '@/popup/pages/send/components/asset-selection'
import { ZcashSendForm } from '@/popup/pages/send/components/zcash-send-form'

export function SendAssetForm({ flow }: { readonly flow: ReturnType<typeof useSendAssetFlow> }) {
  const { formSelection } = flow
  return (
    <>
      {!(flow.nearActive && flow.shieldReviewing) && !(flow.zcashActive && flow.zcashReviewing) && (
        <PageHeader
          title={
            <TransactionModeDropdown
              action="Send"
              labels={sendModeLabels}
              value={flow.shieldActive ? 'shield' : 'public'}
              options={flow.availableShieldProviders.length > 0 ? ['public', 'shield'] : ['public']}
              onChange={flow.switchMode}
              disabled={
                flow.shieldBusy || flow.shieldReviewing || flow.zcashBusy || flow.zcashReviewing
              }
            />
          }
          showBack
          backDisabled={flow.shieldBusy || flow.zcashBusy}
          rightContent={
            (flow.shieldActive || !flow.zcashActive) && (
              <SwapSettingsButton disabled={flow.shieldBusy || flow.zcashBusy} />
            )
          }
          onBack={flow.returnToEntry}
        />
      )}
      {flow.sourcePicker && (
        <TokenSelectorDialog open onOpenChange={open => !open && flow.dismissSourcePicker()}>
          <div className="flex h-full min-h-0 flex-col pt-2">
            <ShieldTokenPicker
              key={flow.sendEntryKey}
              rows={flow.shieldPickerRows}
              policy={flow.zecShieldEntry ? 'all' : 'funded'}
              balancesHidden={flow.nearPicker?.balancesHidden ?? false}
              selectedKey={
                flow.currentSession.shieldProvider === 'zcash-shield'
                  ? 'zcash:shielded'
                  : flow.nearPicker?.selectedAssetId
              }
              onSelect={item => {
                if (item.zcashFundingSource) flow.selectZcash(item.zcashFundingSource)
                else {
                  if (!flow.nearPicker) return
                  flow.nearPicker.onSelect(item.assetId)
                  flow.setDomainSession({
                    ...flow.currentSession,
                    source: 'shield',
                    shieldProvider: 'near-confidential'
                  })
                }
                if (flow.preferenceScope && item.assetId === flow.zecAssetId) {
                  useSettingsStore
                    .getState()
                    .setConfidentialZecSend(flow.preferenceScope, !item.zcashFundingSource)
                }
                flow.setSourcePicker(null)
              }}
              emptyMessage={flow.t('common.noTokens')}
              loading={flow.loadingSendAssets}
            />
          </div>
        </TokenSelectorDialog>
      )}
      {flow.currentSession.shieldEntry && (
        <div
          hidden={!flow.nearActive}
          className={flow.nearActive ? 'flex min-h-0 flex-1 flex-col' : undefined}
        >
          <ConfidentialSendForm
            key={flow.sendEntryKey}
            active={flow.nearActive}
            entry={flow.currentSession.shieldEntry}
            model={flow.visibleModel ?? null}
            initialAsset={
              flow.assets.find(
                item => item.asset.asset.id === flow.currentSession.shieldEntry?.assetId
              )?.asset ?? null
            }
            onStateChange={flow.handleShieldStateChange}
            publicModeRequest={flow.publicModeRequest}
            onSelectPublic={(assetId, recipient, amount, destinationAssetId) => {
              if (
                assetId &&
                destinationAssetId &&
                assetId !== destinationAssetId &&
                flow.effectiveWalletId &&
                flow.effectiveAccountId
              ) {
                flow.switchSource('main', assetId, recipient, undefined, amount)
                flow.startCrossChainSend({
                  sourceAssetId: assetId,
                  destinationAssetId,
                  destinationChainId: destinationAssetId.split('/')[0],
                  recipient,
                  amount
                })
              } else flow.switchSource('main', assetId, recipient, undefined, amount)
            }}
            onOpenSourcePicker={() => flow.setSourcePicker({})}
            onSourcePickerState={flow.handleNearSourceOptions}
            sourceSelectorActive={Boolean(flow.sourcePicker) && flow.confidentialEnabled}
          />
        </div>
      )}
      {flow.currentSession.zcashVisited && (
        <ZcashSendForm
          key={flow.sendEntryKey}
          active={flow.zcashActive}
          onOpenSourcePicker={
            flow.shieldActive && flow.zecShieldEntry && flow.confidentialEnabled
              ? () => flow.setSourcePicker({})
              : undefined
          }
          initialFundingSource={flow.currentSession.zcashInitialFundingSource}
          fundingSourceSelection={
            flow.zcashFundingSelection?.key === flow.sendEntryKey
              ? flow.zcashFundingSelection
              : null
          }
          onStateChange={flow.handleZcashStateChange}
          destinationNetworks={
            !flow.shieldActive && flow.zcashNetworkOption ? flow.zcashDestinationNetworks : []
          }
          onSelectDestinationNetwork={flow.selectNativePublicNetwork}
          renderAssets={(receiverControl, close, selectFundingSource) => (
            <AssetSelection
              {...flow.assetSelectionProps}
              toolbar={receiverControl || undefined}
              onSelectZcash={source => {
                if (flow.shieldActive || source === 'shielded') flow.selectZcash(source)
                else selectFundingSource(source)
                close()
              }}
              onSelect={asset => {
                flow.selectAssetFromPublicZcash(asset)
                close()
              }}
            />
          )}
        />
      )}
      {flow.shieldActive &&
        !flow.sourcePicker &&
        !flow.accountLoading &&
        !flow.contextChanging &&
        flow.currentSession.shieldProvider === 'zcash-shield' &&
        !flow.currentSession.zcashVisited && (
          <div className="page-content px-4 pt-4">
            <TransactionNotice
              message={
                flow.requestedZcashProvider
                  ? flow.t('send.shieldZecUnavailable')
                  : flow.t('send.shieldUnavailable')
              }
            />
          </div>
        )}
      {flow.currentSession.publicVisited && formSelection && !flow.currentSession.publicZcash && (
        <div className={flow.shieldActive || flow.assetPickerOpen ? 'hidden' : 'contents'}>
          <NetworkSendForm key={flow.onchainFormKey} flow={flow} selection={formSelection} />
        </div>
      )}
      {flow.showPublicAssetPicker && (
        <TokenSelectorDialog open onOpenChange={open => !open && flow.dismissAssetPicker()}>
          <AssetSelection
            key={flow.sendEntryKey}
            {...flow.assetSelectionProps}
            onSelectZcash={source => flow.selectReturnedSource(null, source)}
            onSelect={asset => flow.selectReturnedSource(asset)}
          />
        </TokenSelectorDialog>
      )}
      {!flow.shieldActive && flow.preparingRequestedAsset && (
        <div className="page-content !px-4 pt-4">
          <ListSkeleton label={flow.t('send.loadingAsset')} />
        </div>
      )}
    </>
  )
}

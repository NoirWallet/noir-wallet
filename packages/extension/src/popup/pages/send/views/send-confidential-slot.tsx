import { SendCopyScope } from '@/popup/i18n/send-scope'
import { ConfidentialSendForm } from '@/popup/components/transaction/ConfidentialSendForm'
import type { SendAssetSelectionState } from '../hooks/use-send-asset-selection'
import type { SendDomainSessionState } from '../hooks/use-send-domain-session'
import type { useSendDestinations } from '../hooks/use-send-destinations'
import type { SendEntry } from '../hooks/use-send-entry'

export function SendConfidentialSlot({
  entry,
  domain,
  selection,
  startCrossChainSend
}: {
  readonly entry: SendEntry
  readonly domain: SendDomainSessionState
  readonly selection: SendAssetSelectionState
  readonly startCrossChainSend: ReturnType<typeof useSendDestinations>['startCrossChainSend']
}) {
  if (!domain.currentSession.shieldEntry) return null
  return (
    <SendCopyScope enabled={false}>
      <div
        hidden={!domain.nearActive}
        className={domain.nearActive ? 'flex min-h-0 flex-1 flex-col' : undefined}
      >
        <ConfidentialSendForm
          key={entry.sendEntryKey}
          active={domain.nearActive}
          entry={domain.currentSession.shieldEntry}
          model={entry.model ?? null}
          initialAsset={
            selection.assets.find(
              item => item.asset.asset.id === domain.currentSession.shieldEntry?.assetId
            )?.asset ?? null
          }
          onStateChange={domain.handleShieldStateChange}
          publicModeRequest={domain.publicModeRequest}
          onSelectPublic={(assetId, recipient, amount, destinationAssetId) => {
            if (
              assetId &&
              destinationAssetId &&
              assetId !== destinationAssetId &&
              entry.effectiveWalletId &&
              entry.effectiveAccountId
            ) {
              domain.switchSource('main', assetId, recipient, undefined, amount)
              startCrossChainSend({
                sourceAssetId: assetId,
                destinationAssetId,
                destinationChainId: destinationAssetId.split('/')[0],
                recipient,
                amount
              })
            } else domain.switchSource('main', assetId, recipient, undefined, amount)
          }}
          onOpenSourcePicker={() => domain.openSourcePicker('shield')}
          onSourcePickerState={domain.handleNearSourceOptions}
          sourceSelectorActive={domain.sourcePicker?.mode === 'shield' && entry.confidentialEnabled}
        />
      </div>
    </SendCopyScope>
  )
}

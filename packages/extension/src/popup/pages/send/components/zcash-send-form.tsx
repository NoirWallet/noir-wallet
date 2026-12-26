import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'
import { useState } from 'react'
import type { ReactNode } from 'react'
import { formatSortAddress } from '@/lib/format'
import { TokenSelectorDialog } from '@/popup/components/tokens/TokenSelectorDialog'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { ChainSelector, type ChainSelectorOption } from '@/popup/components/common/ChainSelector'
import { TransactionModeDropdown } from '@/popup/components/transaction/TransactionModeDropdown'
import {
  useZcashFundingLabels,
  ZcashFundingLabel
} from '@/popup/components/zcash/ZcashFundingBadge'
import type { FundingSource } from '@/types'
import {
  ZcashTransferReview,
  ZcashTransferRoute,
  ZcashTransferSyncStatus
} from '@/popup/components/zcash/ZcashTransferDetails'
import { NearConfidentialFeeChoice } from '@/popup/components/transaction/NearConfidentialFeeChoice'
import { RecipientSelector } from '@/popup/components/transaction/RecipientSelector'
import { SendFormSlot } from '@/popup/components/transaction/SendFormLayout'
import { SendFormActions } from '@/popup/components/transaction/SendInputCards'
import { openModal } from '@/popup/provider/ModalManager'
import { useZcashTransfer } from '@/popup/hooks/useZcashTransfer'
import { SwapSettingsButton } from '@/popup/components/swap/SwapSettings'

export function ZcashSendForm({
  standalone = false,
  active = true,
  renderAssets,
  onOpenSourcePicker,
  destinationNetworks = [],
  onSelectDestinationNetwork,
  ...options
}: Omit<NonNullable<Parameters<typeof useZcashTransfer>[0]>, 'shieldReceive'> & {
  readonly standalone?: boolean
  readonly onOpenSourcePicker?: () => void
  readonly renderAssets?: (
    receiverControl: ReactNode,
    close: () => void,
    selectFundingSource: (source: FundingSource) => void
  ) => ReactNode
  readonly destinationNetworks?: readonly ChainSelectorOption[]
  readonly onSelectDestinationNetwork?: (chainId: string) => void | Promise<void>
}) {
  const transfer = useZcashTransfer({ ...options, active })
  const zcashFundingLabels = useZcashFundingLabels()
  const { funding, recipient, memoField, route, action } = transfer
  const { t } = useTranslation()
  const [destinationPickerOpen, setDestinationPickerOpen] = useState(false)
  const [assetPickerOpen, setAssetPickerOpen] = useState(false)
  const closeAssetPicker = () => setAssetPickerOpen(false)
  const receivers = funding.receivers ?? []
  const receiverControl = receivers.length > 1 && (
    <label className="mt-3 flex min-w-0 items-center gap-2 text-xs text-wallet-field-label">
      <span className="shrink-0">{t('send.sendFrom')}</span>
      <select
        className="h-9 min-w-0 flex-1 truncate rounded-lg border border-white/10 bg-wallet-surface px-2 text-foreground"
        value={funding.selectedReceiver}
        onChange={event => {
          funding.onSelectReceiver(event.target.value)
          closeAssetPicker()
        }}
        disabled={funding.disabled}
      >
        {receivers.map(receiver => (
          <option key={receiver.address} value={receiver.address}>
            {formatSortAddress(receiver.address)} · {receiver.available} ZEC
          </option>
        ))}
      </select>
    </label>
  )
  const canSelectDestination =
    !recipient.restrictedRecipient &&
    funding.source !== 'shielded' &&
    destinationNetworks.length > 1 &&
    onSelectDestinationNetwork
  const recipientError = (recipient.znsInput && recipient.zns.error) || recipient.formatError
  const memoError = !transfer.privacy?.checked && memoField.invalid
  const showRouteNotices =
    !recipientError &&
    !recipient.fundingError &&
    !transfer.amountError &&
    !memoError &&
    !transfer.balanceError
  const globalNotice = transfer.balanceError ?? (showRouteNotices ? route.error : null)
  if (!active) return null

  const selectRecipient = async () => {
    await openModal<string>({
      title: t('send.selectRecipient'),
      showCloseButton: true,
      scroll: 'body',
      fixedHeight: true,
      body: (resolve, close) => (
        <RecipientSelector
          chainId={recipient.chainId}
          sendingAddress={recipient.fromAddress}
          onSelect={(address, name) => {
            recipient.setRecipient(address, name)
            close()
            resolve(address)
          }}
        />
      )
    })
  }

  return (
    <>
      {standalone && (
        <PageHeader
          title={
            transfer.available ? (
              <TransactionModeDropdown
                action="Send"
                labels={zcashFundingLabels}
                value={funding.source}
                options={funding.options
                  .filter(option => !option.disabledReason)
                  .map(option => option.type)}
                onChange={funding.onSelect}
                disabled={funding.disabled}
              />
            ) : (
              t('common.send')
            )
          }
          showBack
          onBack={transfer.available ? transfer.leaveSend : undefined}
          rightContent={
            (!transfer.available || funding.source === 'shielded') && (
              <SwapSettingsButton disabled={funding.disabled} />
            )
          }
        />
      )}
      {transfer.available ? (
        <SendFormSlot
          adapter={{
            recipient: {
              id: 'zcash-send-recipient',
              value: recipient.address,
              onChange: recipient.setRecipient,
              placeholder: t('send.recipientAddress'),
              invalid: Boolean(recipient.fundingError || recipientError),
              onSelectRecipient: selectRecipient,
              network: {
                name: transfer.networkName,
                icon: 'zcash',
                onSelect: canSelectDestination ? () => setDestinationPickerOpen(true) : undefined,
                disabled: funding.disabled
              },
              notice: recipient.fundingError
                ? { message: recipient.fundingError, tone: 'warning' }
                : recipientError
                  ? {
                      message: recipientError,
                      onRetry:
                        recipient.znsInput && recipient.zns.retryable
                          ? recipient.zns.retry
                          : undefined,
                      retrying: recipient.zns.loading
                    }
                  : null,
              feedback: (
                <>
                  {recipient.znsInput && recipient.zns.loading && (
                    <div
                      role="status"
                      aria-label={t('send.resolvingName')}
                      className="mt-1.5 px-1 text-muted"
                    >
                      <Icon
                        icon="lucide:loader-2"
                        width={12}
                        height={12}
                        className="animate-spin"
                        aria-hidden
                      />
                    </div>
                  )}
                  {recipient.znsInput && recipient.zns.address && (
                    <p className="text-primary text-xs mt-1.5 px-1 flex items-center gap-1.5">
                      <Icon icon="lucide:check-circle" width={12} height={12} />
                      {formatSortAddress(recipient.zns.address)}
                    </p>
                  )}
                </>
              )
            },
            amount: {
              testId: 'zcash-amount-card',
              ariaLabel: t('send.assetAmount', { symbol: 'ZEC' }),
              ...transfer.amountField,
              notice: transfer.amountError
                ? { message: transfer.amountError, tone: 'warning' }
                : showRouteNotices
                  ? route.maximumError
                  : null
            },
            memo: recipient.memoAllowed
              ? {
                  id: 'zcash-send-memo',
                  ...memoField,
                  notice: memoError ? { message: t('send.noMemo'), tone: 'warning' } : null
                }
              : undefined,
            asset: {
              symbol: 'ZEC',
              sourceLabel: <ZcashFundingLabel source={funding.source} />,
              networkName: transfer.networkName,
              nativeChain: 'zcash',
              blockchain: 'zec',
              onSelectAsset:
                onOpenSourcePicker ??
                (renderAssets || receiverControl ? () => setAssetPickerOpen(true) : undefined),
              disabled: funding.disabled,
              ariaLabel: t('send.selectZecSource', {
                source: zcashFundingLabels[funding.source],
                network: transfer.networkName
              })
            },
            balance: { value: transfer.balance },
            maximum: transfer.maximum
          }}
          globalNotice={globalNotice}
          footer={
            <>
              <ZcashTransferSyncStatus progress={transfer.sync.progress} />
              <SendFormActions
                {...action}
                privacy={
                  transfer.privacy && {
                    ...transfer.privacy,
                    label: t('send.sendPrivately')
                  }
                }
              />
            </>
          }
        >
          {transfer.feeCoverage ? (
            <NearConfidentialFeeChoice showProvider={false} {...transfer.feeCoverage} />
          ) : null}
          <ZcashTransferRoute
            route={route}
            networkFeeNotice={showRouteNotices ? route.feeError : null}
          />
        </SendFormSlot>
      ) : (
        <div className="flex-1 flex items-center justify-center px-5">
          <p className="text-muted text-center">{t('send.noAccount')}</p>
        </div>
      )}
      {assetPickerOpen && transfer.available && (
        <TokenSelectorDialog
          open
          onOpenChange={open => !open && closeAssetPicker()}
          title={renderAssets ? undefined : t('send.sendFrom')}
        >
          {renderAssets
            ? renderAssets(receiverControl, closeAssetPicker, funding.onSelect)
            : receiverControl}
        </TokenSelectorDialog>
      )}
      {transfer.available && <ZcashTransferReview transfer={transfer} />}
      {transfer.available && canSelectDestination && (
        <ChainSelector
          open={destinationPickerOpen}
          onOpenChange={setDestinationPickerOpen}
          options={destinationNetworks}
          selectedId={recipient.chainId}
          onSelect={onSelectDestinationNetwork}
        />
      )}
    </>
  )
}

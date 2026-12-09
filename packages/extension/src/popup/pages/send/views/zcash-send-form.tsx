import { Icon } from '@iconify/react'
import { useState } from 'react'
import { formatSortAddress } from '@/lib/format'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { ChainSelector, type ChainSelectorOption } from '@/popup/components/common/ChainSelector'
import { RecipientSelector } from '@/popup/components/transaction/RecipientSelector'
import { SendFormActions } from '@/popup/components/transaction/SendInputCards'
import { SendFormSlot } from '@/popup/components/transaction/SendFormLayout'
import { TransactionModeDropdown } from '@/popup/components/transaction/TransactionModeDropdown'
import {
  ZcashTransferReview,
  ZcashTransferRoute,
  ZcashTransferSyncStatus
} from '@/popup/components/zcash/ZcashTransferDetails'
import { SwapSettingsButton } from '@/popup/components/swap/SwapSettings'
import { SendCopyScope, useSendCopy } from '@/popup/i18n/send-scope'
import { useZcashTransfer } from '@/popup/hooks/useZcashTransfer'
import { openModal } from '@/popup/provider/ModalManager'
import type { FundingSource } from '@/types'

export function ZcashSendForm({
  standalone = false,
  active = true,
  onSelectAsset,
  destinationNetworks = [],
  onSelectDestinationNetwork,
  ...options
}: Omit<NonNullable<Parameters<typeof useZcashTransfer>[0]>, 'shieldReceive'> & {
  readonly standalone?: boolean
  readonly onSelectAsset?: (fundingSource: FundingSource) => void
  readonly destinationNetworks?: readonly ChainSelectorOption[]
  readonly onSelectDestinationNetwork?: (chainId: string) => void | Promise<void>
}) {
  const transfer = useZcashTransfer({ ...options, active })
  const { funding, recipient, memoField, route, action } = transfer
  const localized = funding.source === 'transparent' && !transfer.privacy?.checked
  const { t, copy } = useSendCopy(localized)
  const [destinationPickerOpen, setDestinationPickerOpen] = useState(false)
  const canSelectDestination =
    !recipient.transparentOnly &&
    funding.source === 'transparent' &&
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
  const globalNotice =
    transfer.balanceError ??
    (showRouteNotices
      ? (route.error ??
        (!route.maximumError && !route.feeError && !transfer.sync.progress
          ? transfer.sync.error
          : null))
      : null)
  if (!active) return null

  const selectRecipient = async () => {
    await openModal<string>({
      title: t('selectRecipient'),
      showCloseButton: true,
      scroll: 'body',
      fixedHeight: true,
      body: (resolve, close) => (
        <SendCopyScope enabled={localized}>
          <RecipientSelector
            chainId={recipient.chainId}
            excludeAddresses={recipient.fromAddress ? [recipient.fromAddress] : []}
            onSelect={(address, name) => {
              recipient.setRecipient(address, name)
              close()
              resolve(address)
            }}
          />
        </SendCopyScope>
      )
    })
  }

  const form = (
    <>
      {standalone && (
        <PageHeader
          title={
            transfer.available ? (
              <TransactionModeDropdown
                action="Send"
                value={funding.source === 'shielded' ? 'shield' : 'public'}
                options={(['public', 'shield'] as const).filter(mode =>
                  funding.options.some(
                    option =>
                      !option.disabledReason &&
                      option.type === (mode === 'public' ? 'transparent' : 'shielded')
                  )
                )}
                onChange={mode => funding.onSelect(mode === 'shield' ? 'shielded' : 'transparent')}
                disabled={funding.disabled}
              />
            ) : (
              t('send')
            )
          }
          showBack
          onBack={transfer.available ? transfer.leaveSend : undefined}
          rightContent={<SwapSettingsButton disabled={funding.disabled} />}
        />
      )}
      {transfer.available ? (
        <SendFormSlot
          adapter={{
            recipient: {
              id: 'zcash-send-recipient',
              value: recipient.address,
              onChange: recipient.setRecipient,
              placeholder: 'Recipient address',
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
                      aria-label={copy('Resolving name')}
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
              ariaLabel: t('assetAmount', { symbol: 'ZEC' }),
              ...transfer.amountField,
              notice: transfer.amountError
                ? { message: transfer.amountError, tone: 'warning' }
                : showRouteNotices
                  ? route.maximumError
                  : null
            },
            memo:
              !recipient.transparentOnly && !transfer.privacy?.checked
                ? {
                    id: 'zcash-send-memo',
                    ...memoField,
                    notice: memoError
                      ? { message: 'This recipient cannot receive a memo.', tone: 'warning' }
                      : null
                  }
                : undefined,
            asset: {
              symbol: 'ZEC',
              networkName: transfer.networkName,
              nativeChain: 'zcash',
              blockchain: 'zec',
              onSelectAsset: onSelectAsset ? () => onSelectAsset(funding.source) : undefined
            },
            balance: { value: transfer.balance },
            maximum: transfer.maximum
          }}
          globalNotice={globalNotice}
          footer={
            <>
              <ZcashTransferSyncStatus progress={transfer.sync.progress} />
              <SendFormActions {...action} privacy={transfer.privacy} />
            </>
          }
        >
          <ZcashTransferRoute
            route={route}
            networkFeeNotice={showRouteNotices ? route.feeError : null}
          />
        </SendFormSlot>
      ) : (
        <div className="flex-1 flex items-center justify-center px-5">
          <p className="text-muted text-center">{t('noAccount')}</p>
        </div>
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
  return <SendCopyScope enabled={localized}>{form}</SendCopyScope>
}

import { useTranslation } from '@/i18n'
import { Button } from '../ui/button'
import { TransactionResult, TransactionResultDetailRow } from './TransactionResult'
import { formatSortAddress } from '@/lib/format'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { getZcashChainId } from '@/core/chains/registry'
import { formatChainTransactionExplorerUrl } from '@/popup/services/chain-explorer'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { useAddressBookStore } from '@/store/address-book-store'
import type { TransactionStep } from '@/popup/hooks/useTransaction'
import {
  getStandardTransactionResultCopy,
  type TransactionResultCopy
} from '@/lib/transaction-status-copy'
import { TransactionNotice } from './TransactionNotice'
import { TransactionReferenceValue } from './TransactionReferenceValue'
import { ActivityTransactionBody } from './ActivityTransactionBody'
import type { ActivityTransactionView } from '@/popup/services/activity-transaction-model'

export interface StandardTransactionResultProps {
  activityView?: ActivityTransactionView | null
  resultCopy?: TransactionResultCopy
  step: TransactionStep
  operation?: 'send' | 'move'
  phaseLayout?: boolean
  amount: string

  fromAddress?: string
  toAddress?: string
  txHash?: string
  timestamp?: number
  error?: string | null
  shield?: boolean

  customTitle?: string
  customDescription?: string

  showFrom?: boolean
  showTo?: boolean
  showTxHash?: boolean
  showTime?: boolean
  extraDetails?: Array<{ label: string; value: string }>

  failureAction?: {
    label: string
    onClick: () => void
    retry?: boolean
  }
  onDone: () => void
  onCancel?: () => void
}

export function StandardTransactionResult({
  activityView,
  resultCopy,
  step,
  operation = 'send',
  phaseLayout = false,
  amount,
  fromAddress,
  toAddress,
  txHash,
  timestamp,
  error,
  shield,
  customTitle,
  customDescription,
  showFrom = false,
  showTo = true,
  showTxHash = true,
  showTime = true,
  extraDetails,
  failureAction,
  onDone,
  onCancel
}: StandardTransactionResultProps) {
  const { t } = useTranslation()
  const zcashChainId = getZcashChainId(DEFAULT_NETWORK)
  const toContact = useAddressBookStore(state =>
    toAddress ? state.getContact(zcashChainId, toAddress) : undefined
  )
  const baseConfig = getStandardTransactionResultCopy(step, { error, shield })
  const title = resultCopy?.title ?? (customTitle || baseConfig.title)
  const description = resultCopy?.description ?? (customDescription || baseConfig.description)
  const showStatusDetail =
    phaseLayout && (step === 'submitted' || step === 'confirming' || step === 'success')

  const footer =
    step === 'success' ||
    step === 'submitted' ||
    step === 'confirming' ||
    (step === 'pending' && error) ? (
      <Button onClick={onDone} className="w-full h-[45px]">
        {t('send.done')}
      </Button>
    ) : step === 'failed' ? (
      <div className="space-y-3">
        {failureAction && !failureAction.retry && (
          <Button onClick={failureAction.onClick} className="w-full h-[45px]">
            {failureAction.label}
          </Button>
        )}
        {onCancel && (
          <Button variant="outline" onClick={onCancel} className="w-full h-[45px]">
            {t('common.cancel')}
          </Button>
        )}
      </div>
    ) : undefined

  return (
    <TransactionResult
      status={resultCopy?.resultStatus ?? baseConfig.resultStatus}
      title={title}
      description={step === 'failed' ? undefined : description}
      layout="single-asset"
      onClose={onDone}
      footer={footer}
    >
      {step === 'failed' && (description || error || failureAction?.retry) && (
        <TransactionNotice
          message={description || error || title}
          tone="muted"
          role="alert"
          onRetry={failureAction?.retry ? failureAction.onClick : undefined}
          retryLabel={failureAction?.label}
        />
      )}
      {activityView ? (
        <ActivityTransactionBody view={activityView} showDate={showTime} showAmountsAsDetails />
      ) : (
        step !== 'failed' && (
          <div className="w-full">
            <TransactionResultDetailRow label={t('send.amount')}>
              <AmountDisplay value={amount} symbol="ZEC" />
            </TransactionResultDetailRow>

            {showFrom && fromAddress && (
              <TransactionResultDetailRow
                label={t(operation === 'send' ? 'send.sendFrom' : 'send.from')}
              >
                <span className="font-mono" title={fromAddress}>
                  {formatSortAddress(fromAddress)}
                </span>
              </TransactionResultDetailRow>
            )}

            {showTo && toAddress && (
              <TransactionResultDetailRow
                label={t(operation === 'send' ? 'send.recipient' : 'send.to')}
              >
                <span className="flex flex-col items-end">
                  {toContact?.znsName && (
                    <span className="text-xs text-primary">{toContact.znsName}</span>
                  )}
                  <span className="font-mono" title={toAddress}>
                    {formatSortAddress(toAddress)}
                  </span>
                </span>
              </TransactionResultDetailRow>
            )}

            <TransactionResultDetailRow label={t('send.network')}>
              {DEFAULT_NETWORK === 'testnet' ? 'Zcash Testnet' : 'Zcash'}
            </TransactionResultDetailRow>

            {showStatusDetail && (
              <TransactionResultDetailRow label={t('send.status')}>
                {step === 'success'
                  ? t('send.confirmedStatus')
                  : step === 'confirming'
                    ? t('send.confirmingStatus')
                    : t('send.submittedStatus')}
              </TransactionResultDetailRow>
            )}

            {extraDetails?.map(detail => (
              <TransactionResultDetailRow key={detail.label} label={detail.label}>
                {detail.value}
              </TransactionResultDetailRow>
            ))}

            {(step === 'success' || step === 'submitted' || step === 'confirming') &&
              showTime &&
              timestamp && (
                <TransactionResultDetailRow label={t('send.time')}>
                  <span className="text-muted">{new Date(timestamp).toLocaleString()}</span>
                </TransactionResultDetailRow>
              )}

            {showTxHash && txHash && (
              <TransactionResultDetailRow label={t('send.txHash')}>
                <TransactionReferenceValue
                  hash={txHash}
                  url={formatChainTransactionExplorerUrl(zcashChainId, txHash, DEFAULT_NETWORK)}
                />
              </TransactionResultDetailRow>
            )}
          </div>
        )
      )}
    </TransactionResult>
  )
}

import type { ReactNode } from 'react'
import { useTranslation } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { InlineError } from '@/popup/components/common/InlineError'
import { ExecutionAccountBadge } from '@/popup/components/account/ExecutionAccountSelector'
import {
  ApprovalDetailCard,
  DAppNetworkCard,
  DAppRequestHeader
} from '@/popup/components/dapp/ApprovalRequestPresentation'
import { WarningBox } from '@/popup/components/ui/WarningBox'
import type { EvmPrivateTransferApprovalSummary } from '@/services/dapp/dapp-approval-summary'
import type { DAppSite } from '@/services/dapp/dapp-site'
import { ApprovalFrame } from './approval-footer'

export function PrivateTransferReview({
  site,
  transfer,
  privacyNow,
  privacyError,
  privacyUpdateError,
  privateTransferReady,
  isLoading,
  privacyControl,
  onReject,
  onConfirm,
  onRetryPrivacy
}: {
  readonly site: DAppSite
  readonly transfer: EvmPrivateTransferApprovalSummary | null
  readonly privacyNow: number
  readonly privacyError: ReactNode
  readonly privacyUpdateError: string
  readonly privateTransferReady: boolean
  readonly isLoading: boolean
  readonly privacyControl: ReactNode
  readonly onReject: () => void
  readonly onConfirm: () => void
  readonly onRetryPrivacy: () => void
}) {
  const { t } = useTranslation()
  const formatAsset = (raw: string) =>
    transfer ? formatBaseUnitDecimalAmount(raw, transfer.asset.decimals) : ''

  return (
    <ApprovalFrame
      isLoading={isLoading}
      rejectLabel={t('dapp.reject')}
      confirmLabel={t('common.confirm')}
      confirmDisabled={!privateTransferReady || isLoading || !!privacyUpdateError}
      onReject={onReject}
      onConfirm={onConfirm}
    >
      <div className="space-y-4">
        <DAppRequestHeader {...site} action={t('dapp.confidentialTransfer')} />
        {privacyControl}
        {transfer?.exactOutput &&
        transfer.nativeCurrency &&
        transfer.networkFeeRaw !== undefined ? (
          <>
            <DAppNetworkCard
              chain={transfer.iconChain}
              network={transfer.chainName}
              chainId={String(transfer.chainId)}
            />
            <ApprovalDetailCard title={t('activity.transfer')}>
              <div className="space-y-3 text-sm">
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{t('activity.recipientReceives')}</span>
                  <span className="font-sans font-medium tabular-nums">
                    <AmountDisplay
                      value={formatAsset(transfer.estimatedOutputRaw)}
                      symbol={transfer.asset.symbol}
                    />
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{t('dapp.totalSent')}</span>
                  <span className="font-sans font-medium tabular-nums">
                    <AmountDisplay
                      value={formatAsset(transfer.amountRaw)}
                      symbol={transfer.asset.symbol}
                    />
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{t('send.from')}</span>
                  <span
                    className="flex min-w-0 flex-col items-end gap-1 font-mono"
                    title={transfer.sourceAddress}
                  >
                    {formatSortAddress(transfer.sourceAddress)}
                    <ExecutionAccountBadge mode="private" />
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{t('send.to')}</span>
                  <span className="font-mono" title={transfer.recipient}>
                    {formatSortAddress(transfer.recipient)}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{t('send.networkFee')}</span>
                  <span className="font-sans tabular-nums">
                    <AmountDisplay
                      value={formatBaseUnitDecimalAmount(
                        transfer.networkFeeRaw,
                        transfer.nativeCurrency.decimals
                      )}
                      symbol={transfer.nativeCurrency.symbol}
                    />
                  </span>
                </div>
              </div>
            </ApprovalDetailCard>
          </>
        ) : !privacyError && !privacyUpdateError ? (
          <WarningBox>{t('dapp.privateReviewUnavailable')}</WarningBox>
        ) : null}
        {transfer && transfer.expiresAt <= privacyNow && !privacyError && !privacyUpdateError && (
          <InlineError
            message={t('dapp.privateQuoteExpired')}
            onRetry={onRetryPrivacy}
            retrying={isLoading}
          />
        )}
      </div>
    </ApprovalFrame>
  )
}

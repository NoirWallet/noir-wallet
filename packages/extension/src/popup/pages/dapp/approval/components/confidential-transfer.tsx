import { useTranslation } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import {
  ApprovalDetailCard,
  DAppNetworkCard,
  DAppRequestHeader
} from '@/popup/components/dapp/ApprovalRequestPresentation'
import { WarningBox } from '@/popup/components/ui/WarningBox'
import type { EvmPrivateTransferApprovalSummary } from '@/services/dapp/dapp-approval-summary'
import type { DAppSite } from '@/services/dapp/dapp-site'
import { ApprovalFrame } from './approval-footer'

export function ConfidentialTransferReview({
  site,
  transfer,
  isLoading,
  onReject,
  onConfirm
}: {
  readonly site: DAppSite
  readonly transfer: EvmPrivateTransferApprovalSummary | null
  readonly isLoading: boolean
  readonly onReject: () => void
  readonly onConfirm: () => void
}) {
  const { t } = useTranslation()
  const valid = transfer !== null && transfer.expiresAt > Date.now()
  const formatAsset = (raw: string) =>
    transfer ? formatBaseUnitDecimalAmount(raw, transfer.asset.decimals) : '—'

  return (
    <ApprovalFrame
      isLoading={isLoading}
      rejectLabel={t('dapp.reject')}
      confirmLabel={t('send.sendPrivately')}
      confirmDisabled={!valid || isLoading}
      onReject={onReject}
      onConfirm={onConfirm}
    >
      <div className="space-y-4">
        <DAppRequestHeader {...site} action={t('dapp.confidentialTransfer')} />
        {transfer ? (
          <>
            <DAppNetworkCard
              chain={transfer.iconChain}
              network={transfer.chainName}
              chainId={String(transfer.chainId)}
            />
            <ApprovalDetailCard title={t('activity.transfer')}>
              <div className="space-y-3 text-sm">
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{t('send.amount')}</span>
                  <span className="font-sans font-medium tabular-nums">
                    <AmountDisplay
                      value={formatAsset(transfer.amountRaw)}
                      symbol={transfer.asset.symbol}
                    />
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{t('send.from')}</span>
                  <span className="font-mono" title={transfer.sourceAddress}>
                    {formatSortAddress(transfer.sourceAddress)}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{t('send.to')}</span>
                  <span className="font-mono" title={transfer.recipient}>
                    {formatSortAddress(transfer.recipient)}
                  </span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{t('activity.route')}</span>
                  <span>{t('dapp.confidentialRoute')}</span>
                </div>
                <div className="flex justify-between gap-3">
                  <span className="text-muted">{t('dapp.minimumReceived')}</span>
                  <span className="font-sans tabular-nums">
                    <AmountDisplay
                      value={formatAsset(transfer.minimumOutputRaw)}
                      symbol={transfer.asset.symbol}
                    />
                  </span>
                </div>
              </div>
            </ApprovalDetailCard>
            {transfer.approvalRequired && <WarningBox>{t('dapp.exactApproval')}</WarningBox>}
          </>
        ) : (
          <WarningBox>{t('dapp.confidentialInvalid')}</WarningBox>
        )}
      </div>
    </ApprovalFrame>
  )
}

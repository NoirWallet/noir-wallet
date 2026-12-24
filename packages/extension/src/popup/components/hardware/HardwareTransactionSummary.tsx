import { useTranslation } from '@/i18n'
import { TokenIcon } from '../tokens/TokenIcon'
import { DetailRow } from '../common/DetailRow'
import { AmountDisplay } from '../common/AmountDisplay'
import { TransactionReviewParty } from '../transaction/TransactionReviewParty'
import type { HardwareSignRequest } from '@/lib/hardware-tab'
import { dappSiteLabel, presentDAppSite } from '@/popup/services/dapp-site'
import { Skeleton } from '../ui/skeleton'

/** Read-only summary of a pending hardware signing request. */
export function HardwareTransactionSummary({
  request,
  feeZec,
  ledgerDisplayAddress,
  amountPending = false
}: {
  request: HardwareSignRequest
  feeZec?: string
  ledgerDisplayAddress?: string
  amountPending?: boolean
}) {
  const { t } = useTranslation()
  const site = presentDAppSite(request.origin)
  const subtitle =
    request.kind === 'shield'
      ? t('hardware.shieldFunds')
      : request.kind === 'unshield'
        ? t('hardware.unshieldFunds')
        : request.kind === 'swap'
          ? request.monitorParams
            ? t('hardware.swapPair', {
                from: request.monitorParams.tokenInSymbol,
                to: request.monitorParams.tokenOutSymbol
              })
            : t('portfolio.swap')
          : t('common.send')

  return (
    <div>
      <div className="flex flex-col items-center pb-4">
        <TokenIcon symbol="ZEC" nativeChain="zcash" size="xl" />
        {amountPending ? (
          <Skeleton className="mt-3 h-8 w-32" />
        ) : (
          <div className="mt-3 max-w-full text-center text-2xl font-bold">
            <AmountDisplay value={request.amount} symbol="ZEC" profile="exact" />
          </div>
        )}
        <p className="text-xs text-muted mt-0.5">{subtitle}</p>
      </div>
      <div className="bg-card rounded-xl p-4 space-y-3">
        {site && (
          <DetailRow label={t('hardware.requestedBy')}>
            <span className="max-w-[180px] text-right text-xs wrap-anywhere text-muted">
              {site.embeddingHost ? dappSiteLabel(site, t) : site.origin}
            </span>
          </DetailRow>
        )}
        {request.to && (
          <DetailRow label={request.kind === 'swap' ? t('hardware.depositAddress') : t('send.to')}>
            <TransactionReviewParty address={request.to} />
          </DetailRow>
        )}
        {ledgerDisplayAddress && ledgerDisplayAddress !== request.to && (
          <DetailRow label={t('hardware.onLedger')}>
            <span className="font-mono text-xs text-muted break-all">{ledgerDisplayAddress}</span>
          </DetailRow>
        )}
        {request.kind === 'swap' && request.displayTo && (
          <DetailRow label={t('send.recipient')}>
            <TransactionReviewParty address={request.displayTo} />
          </DetailRow>
        )}
        <DetailRow label={t('send.networkFee')}>
          {feeZec ? (
            <span className="text-sm">
              ≈ <AmountDisplay value={feeZec} symbol="ZEC" profile="fee" />
            </span>
          ) : (
            <Skeleton className="h-4 w-20" />
          )}
        </DetailRow>
      </div>
    </div>
  )
}

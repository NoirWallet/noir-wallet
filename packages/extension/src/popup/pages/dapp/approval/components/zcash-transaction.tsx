import { useTranslation } from '@/i18n'
import { formatSortAddress } from '@/lib/format'
import { AmountDisplay } from '@/popup/components/common/AmountDisplay'
import { InlineError } from '@/popup/components/common/InlineError'
import {
  ApprovalDetailCard,
  DAppNetworkCard,
  DAppRequestHeader
} from '@/popup/components/dapp/ApprovalRequestPresentation'
import { NetworkFeeTierPicker } from '@/popup/components/transaction/NetworkFeeTierPicker'
import { WarningBox } from '@/popup/components/ui/WarningBox'
import { ZcashFundingBadge } from '@/popup/components/zcash/ZcashFundingBadge'
import { NETWORKS } from '@/config/networks'
import type { FeeTier } from '@/config/fee'
import type { AddressType } from '@/types/wallet'
import type { Network } from '@/types'
import { minimumShieldMessage } from '@/popup/services/zcash-send-validation'
import type { DAppSite } from '@/popup/services/dapp-site'
import type { FeeEstimateState } from '@/popup/hooks/useFeeEstimate'

export function ZcashTransactionReview({
  site,
  data,
  isSend,
  isShield,
  isBonsai,
  fundingSource,
  currentNetwork,
  bonsaiFee,
  feeTier,
  onFeeTierChange,
  feeEstimate,
  preparationError,
  hasEnoughShieldingBalance
}: {
  readonly site: DAppSite
  readonly data: any
  readonly isSend: boolean
  readonly isShield: boolean
  readonly isBonsai: boolean
  readonly fundingSource: AddressType
  readonly currentNetwork: Network
  readonly bonsaiFee: { readonly feeZec: string } | null
  readonly feeTier: FeeTier
  readonly onFeeTierChange: (tier: FeeTier) => void
  readonly feeEstimate: FeeEstimateState
  readonly preparationError: string | null
  readonly hasEnoughShieldingBalance: boolean
}) {
  const { t } = useTranslation()
  return (
    <div className="space-y-5">
      <DAppRequestHeader {...site} action={t('dapp.reviewTransaction')} />
      <ApprovalDetailCard title={t('dapp.transaction')}>
        <div className="space-y-3">
          <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3">
            <span className="text-xs text-muted">{t('send.amount')}</span>
            <span className="text-right font-sans text-xs tabular-nums text-foreground/90">
              <AmountDisplay value={data.amount} symbol="ZEC" />
            </span>
          </div>
          <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3">
            <span className="text-xs text-muted">
              {t(isShield ? 'dapp.destination' : 'send.recipient')}
            </span>
            {isShield ? (
              <span className="text-right text-xs text-foreground/90">
                {t('dapp.shieldedPool')}
              </span>
            ) : (
              <span className="break-all text-right font-mono text-xs text-foreground/90">
                {data.to}
              </span>
            )}
          </div>
          {(isSend || isBonsai) && (
            <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3">
              <span className="text-xs text-muted">{t('dapp.fundingSource')}</span>
              <span className="flex flex-wrap items-center justify-end gap-2 text-xs text-foreground/90">
                <ZcashFundingBadge source={fundingSource} />
                {isBonsai && data.sourceAddress && (
                  <span className="font-mono">{formatSortAddress(data.sourceAddress)}</span>
                )}
              </span>
            </div>
          )}
        </div>
      </ApprovalDetailCard>
      {isSend && data.memo && (
        <ApprovalDetailCard title={t('activity.memo')}>
          <p className="whitespace-pre-wrap break-words font-mono text-xs leading-5 text-foreground/90">
            {data.memo}
          </p>
        </ApprovalDetailCard>
      )}
      {isBonsai && <WarningBox>{t('portfolio.publicAddressWarning')}</WarningBox>}
      {isSend && fundingSource === 'transparent' && (
        <WarningBox>{t('dapp.transparentRisk')}</WarningBox>
      )}
      <DAppNetworkCard
        chain="Zcash"
        network={NETWORKS[currentNetwork].name}
        fee={
          isBonsai ? (
            bonsaiFee && (
              <span className="font-sans text-sm tabular-nums">{bonsaiFee.feeZec} ZEC</span>
            )
          ) : (
            <NetworkFeeTierPicker
              chainFamily="zcash"
              tier={feeTier}
              onTierChange={onFeeTierChange}
              feeByTier={feeEstimate.feeByTier}
              loadingByTier={feeEstimate.loadingByTier}
              loading={feeEstimate.loading}
              hideLabel
            />
          )
        }
      />
      {isBonsai && !bonsaiFee && <InlineError message={t('dapp.invalidFeeReview')} />}
      {preparationError && <InlineError message={preparationError} />}
      {!hasEnoughShieldingBalance && (
        <p className="text-xs text-destructive text-center">{minimumShieldMessage(t)}</p>
      )}
    </div>
  )
}

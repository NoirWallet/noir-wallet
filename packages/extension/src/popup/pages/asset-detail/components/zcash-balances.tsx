import { useTranslation } from '@/i18n'
import { formatDisplayTokenAmount } from '@/services/portfolio/portfolio-format'
import { getAssetDetailBalanceFiat } from '@/services/portfolio/asset-detail-balance'
import { BalanceSkeleton } from '@/popup/components/ui/skeleton'
import type { PortfolioAssetView } from '@/core/portfolio'
import { AssetDetailBalanceRow } from './balance-row'
import { BalanceAddress } from './balance-address'
import { formatBalanceFiat } from '../utils/display'
import type { AssetDetailActions } from '../hooks/use-actions'
import type { AssetDetailBalances } from '../hooks/use-balances'
import type { AssetDetailScope } from '../hooks/use-scope'

export function PublicZcashBalanceRows({
  balances,
  actions,
  isTotalDetail,
  onCopy
}: {
  readonly balances: AssetDetailBalances
  readonly actions: AssetDetailActions
  readonly isTotalDetail: boolean
  readonly onCopy: (address: string, label: string) => void
}) {
  const { t } = useTranslation()
  return balances.publicZcashBalances.map(({ source, address, amount, fiat, pending }) => {
    const label = balances.zcashFundingLabels[source]
    return (
      <AssetDetailBalanceRow
        key={source}
        label={label}
        subtitle={
          <BalanceAddress
            address={address}
            label={label}
            copied={actions.isCopied(label)}
            onCopy={() => {
              if (address) onCopy(address, label)
            }}
          />
        }
        balance={amount === null ? '—' : `${amount} ZEC`}
        fiat={formatBalanceFiat(fiat)}
        pending={
          pending ? t('portfolio.pendingAssetAmount', { amount: `${pending} ZEC` }) : undefined
        }
        actions={address ? actions.publicZcashActions(source, address) : undefined}
        onSelect={isTotalDetail ? () => actions.selectDetailMode('public') : undefined}
      />
    )
  })
}

export function ZcashBalances({
  asset,
  scope,
  balances,
  actions,
  shieldedAddress,
  onCopy
}: {
  readonly asset: PortfolioAssetView
  readonly scope: AssetDetailScope
  readonly balances: AssetDetailBalances
  readonly actions: AssetDetailActions
  readonly shieldedAddress: string | undefined
  readonly onCopy: (address: string, label: string) => void
}) {
  const { t } = useTranslation()
  return (
    <section className="py-2" aria-label={t('portfolio.zcashBalanceBreakdown')}>
      {!scope.confidentialOnlyDetail && (
        <AssetDetailBalanceRow
          label="Zcash Shield"
          shielded
          onSelect={balances.isTotalDetail ? () => actions.selectDetailMode('shield') : undefined}
          actions={[
            ...(balances.isTotalDetail ? actions.nativeShieldActions() : []),
            ...actions.migrationActions('shielded')
          ]}
          subtitle={
            <BalanceAddress
              address={shieldedAddress}
              label="Zcash Shield"
              copied={actions.isCopied('Zcash Shield')}
              onCopy={() => {
                if (shieldedAddress) onCopy(shieldedAddress, 'Zcash Shield')
              }}
            />
          }
          balance={
            balances.categories?.raw.shield != null && balances.zcashDisplay
              ? `${balances.zcashDisplay.shielded} ZEC`
              : '—'
          }
          fiat={formatBalanceFiat(balances.categories?.fiat.shield)}
          pending={
            balances.zcashDisplay?.shieldedPending
              ? t('portfolio.pendingAssetAmount', {
                  amount: `${balances.zcashDisplay.shieldedPending} ZEC`
                })
              : undefined
          }
        />
      )}
      {(scope.canUseNearConfidential || scope.confidentialOnlyDetail) && (
        <AssetDetailBalanceRow
          label="NEAR Confidential"
          shielded
          onSelect={balances.isTotalDetail ? () => actions.selectDetailMode('shield') : undefined}
          actions={balances.isTotalDetail ? actions.confidentialActions() : undefined}
          balance={
            scope.nearConfidentialZec ? (
              `${formatDisplayTokenAmount(scope.nearConfidentialZec.availableRaw, asset.metadata.decimals)} ZEC`
            ) : scope.loadingConfidentialBalance ? (
              <BalanceSkeleton className="h-4 w-20" />
            ) : (
              '—'
            )
          }
          fiat={formatBalanceFiat(
            getAssetDetailBalanceFiat(
              scope.nearConfidentialZec?.availableRaw ?? null,
              asset.metadata.decimals,
              balances.quote?.priceUsd
            )
          )}
        />
      )}
      {balances.isTotalDetail &&
        !scope.confidentialOnlyDetail &&
        (balances.showSplitPublicZcashBalances ? (
          <PublicZcashBalanceRows
            balances={balances}
            actions={actions}
            isTotalDetail={balances.isTotalDetail}
            onCopy={onCopy}
          />
        ) : (
          <AssetDetailBalanceRow
            label={balances.zcashFundingLabels.transparent}
            onSelect={() => actions.selectDetailMode('public')}
            actions={actions.publicZcashActions('transparent', balances.publicAddress)}
            subtitle={
              <BalanceAddress
                address={balances.publicAddress}
                label={balances.zcashFundingLabels.transparent}
                copied={actions.isCopied(balances.zcashFundingLabels.transparent)}
                onCopy={() => {
                  if (balances.publicAddress)
                    onCopy(balances.publicAddress, balances.zcashFundingLabels.transparent)
                }}
              />
            }
            balance={
              balances.categories?.raw.public == null
                ? '—'
                : `${formatDisplayTokenAmount(balances.categories.raw.public, asset.metadata.decimals)} ZEC`
            }
            fiat={formatBalanceFiat(balances.categories?.fiat.public)}
            pending={
              balances.zcashDisplay?.transparentPending
                ? t('portfolio.pendingAssetAmount', {
                    amount: `${balances.zcashDisplay.transparentPending} ZEC`
                  })
                : undefined
            }
          />
        ))}
    </section>
  )
}

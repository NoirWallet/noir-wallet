import { useTranslation } from '@/i18n'
import { formatDisplayTokenAmount } from '@/services/portfolio/portfolio-format'
import { getAssetDetailBalanceFiat } from '@/services/portfolio/asset-detail-balance'
import { BalanceSkeleton } from '@/popup/components/ui/skeleton'
import { AssetDetailBalanceRow } from './balance-row'
import { BalanceAddress } from './balance-address'
import { formatBalanceFiat } from '../utils/display'
import type { AssetDetailActions } from '../hooks/use-actions'
import type { AssetDetailBalances } from '../hooks/use-balances'
import type { ReadyAssetDetailScope } from '../hooks/use-scope'

export function PublicZcashBalanceRows({
  balances,
  actions
}: {
  readonly balances: AssetDetailBalances
  readonly actions: AssetDetailActions
}) {
  const { t } = useTranslation()
  return balances.publicZcashBalances.map(({ source, address, amount, fiat, pending }) => {
    const label = balances.zcashFundingLabels[source]
    return (
      <AssetDetailBalanceRow
        key={source}
        label={label}
        subtitle={<BalanceAddress address={address} label={label} actions={actions} />}
        balance={amount === null ? '—' : `${amount} ZEC`}
        fiat={formatBalanceFiat(fiat)}
        pending={
          pending ? t('portfolio.pendingAssetAmount', { amount: `${pending} ZEC` }) : undefined
        }
        actions={address ? actions.publicZcashActions(source, address) : undefined}
        onSelect={balances.isTotalDetail ? () => actions.selectDetailMode('public') : undefined}
      />
    )
  })
}

export function ZcashBalances({
  scope,
  balances,
  actions
}: {
  readonly scope: ReadyAssetDetailScope
  readonly balances: AssetDetailBalances
  readonly actions: AssetDetailActions
}) {
  const { t } = useTranslation()
  const { asset } = scope
  const selectShield = balances.isTotalDetail ? () => actions.selectDetailMode('shield') : undefined
  return (
    <section className="py-2" aria-label={t('portfolio.zcashBalanceBreakdown')}>
      {!scope.confidentialOnlyDetail && (
        <AssetDetailBalanceRow
          label="Zcash Shield"
          shielded
          onSelect={selectShield}
          actions={[
            ...(balances.isTotalDetail ? actions.nativeShieldActions() : []),
            ...actions.migrationActions('shielded')
          ]}
          subtitle={
            <BalanceAddress
              address={balances.shieldedAddress}
              label="Zcash Shield"
              actions={actions}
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
          onSelect={selectShield}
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
              balances.market.quote?.priceUsd
            )
          )}
        />
      )}
      {balances.isTotalDetail &&
        !scope.confidentialOnlyDetail &&
        (balances.showSplitPublicZcashBalances ? (
          <PublicZcashBalanceRows balances={balances} actions={actions} />
        ) : (
          <AssetDetailBalanceRow
            label={balances.zcashFundingLabels.transparent}
            onSelect={() => actions.selectDetailMode('public')}
            actions={actions.publicZcashActions('transparent', balances.publicAddress)}
            subtitle={
              <BalanceAddress
                address={balances.publicAddress}
                label={balances.zcashFundingLabels.transparent}
                actions={actions}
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

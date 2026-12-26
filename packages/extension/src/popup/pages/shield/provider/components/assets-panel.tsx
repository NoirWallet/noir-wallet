import { useTranslation } from '@/i18n'
import { NearConfidentialHoldingRow } from '@/popup/components/portfolio/NearConfidentialHoldingRow'
import { PortfolioChainAssetRow } from '@/popup/components/portfolio/PortfolioAssetGroupCard'
import { SHIELD_PROVIDERS } from '@/popup/components/portfolio/shield-providers'
import { Button } from '@/popup/components/ui/button'
import { BalanceSkeleton } from '@/popup/components/ui/skeleton'
import { getConfidentialWalletDetailAssetId } from '@/core/portfolio/near-confidential-holdings'
import { formatShieldProviderFiat } from '@/services/confidential/shield-provider-presentation'
import { matchManagedNearAsset } from '../utils/holdings'
import type { ReadyShieldProviderScope } from '../hooks/use-scope'
import type { ShieldProviderDetailState } from '../hooks/use-detail'

export function AssetsPanel({
  scope,
  detail,
  onOpenAssetDetail,
  onRefreshHardwareBalances,
  onEnableZcash
}: {
  readonly scope: ReadyShieldProviderScope
  readonly detail: ShieldProviderDetailState
  readonly onOpenAssetDetail: (assetId: string) => void
  readonly onRefreshHardwareBalances: () => void
  readonly onEnableZcash: () => void
}) {
  const { t } = useTranslation()
  const info = SHIELD_PROVIDERS[scope.provider]

  return (
    <section aria-label={t('portfolio.namedBalance', { name: info.name })}>
      <div className="py-5 text-center">
        <div className="break-all px-4 text-[26px] font-semibold leading-[37.4px]">
          {!detail.balancesHidden && detail.providerFiat == null && detail.providerLoading ? (
            <BalanceSkeleton className="h-7 w-28" />
          ) : (
            formatShieldProviderFiat(detail.providerFiat, detail.balancesHidden)
          )}
        </div>
        <div className="mt-0.5 text-sm text-[var(--color-wallet-secondary)]">
          {t(
            scope.provider === 'near-confidential'
              ? 'portfolio.totalBalance'
              : 'portfolio.shieldBalance'
          )}
        </div>
        {detail.needsHardwareAuthorization && (
          <button
            type="button"
            onClick={onRefreshHardwareBalances}
            disabled={detail.connecting}
            className="wallet-interactive mt-2 rounded-md text-sm font-medium text-primary enabled:hover:bg-primary/10 enabled:active:bg-primary/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2 disabled:opacity-50"
          >
            {t('dapp.connect')}
          </button>
        )}
      </div>
      {scope.provider === 'near-confidential' && detail.hasNearHoldings ? (
        <div className="py-1">
          {detail.near.entries.map(entry => {
            const matchedAsset = matchManagedNearAsset(detail.managedAssets, entry)
            const assetId = getConfidentialWalletDetailAssetId(
              detail.model,
              entry.asset,
              matchedAsset?.assetId
            )
            return (
              <NearConfidentialHoldingRow
                key={entry.asset.tokenId}
                entry={entry}
                iconChain={matchedAsset?.blockchain}
                balancesHidden={detail.balancesHidden}
                showQuantitySymbol={false}
                onClick={assetId ? () => onOpenAssetDetail(assetId) : undefined}
              />
            )
          })}
        </div>
      ) : scope.provider === 'zcash-shield' && detail.hasZcashHoldings && detail.group ? (
        <div className="divide-y divide-white/[0.08]">
          {detail.group.entries.map(entry => (
            <PortfolioChainAssetRow
              key={entry.asset.asset.id}
              entry={entry}
              domain="shield"
              prices={detail.prices}
              pricesLoading={detail.pricesLoading}
              balancesHidden={detail.balancesHidden}
              onSelectAsset={assetId => onOpenAssetDetail(assetId)}
            />
          ))}
        </div>
      ) : !detail.providerLoading && !detail.needsHardwareAuthorization ? (
        <p className="px-4 pb-6 pt-7 text-center text-sm text-muted">
          {t('portfolio.noShieldAssets')}
        </p>
      ) : null}
      {scope.provider === 'zcash-shield' &&
        !detail.hasZcashAccount &&
        detail.zcashVaultEntry.canEnableZcash &&
        scope.currentWalletId &&
        scope.currentAccountId && (
          <div className="px-4 pb-8 pt-6 text-center">
            <Button type="button" variant="secondary" className="h-10 px-4" onClick={onEnableZcash}>
              {t('portfolio.enableZcash')}
            </Button>
          </div>
        )}
    </section>
  )
}

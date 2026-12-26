import { useTranslation } from '@/i18n'
import { formatSymbol } from '@/lib/format'
import { formatDisplayTokenAmount } from '@/services/portfolio/portfolio-format'
import { BalanceSkeleton } from '@/popup/components/ui/skeleton'
import type { PortfolioAssetView } from '@/core/portfolio'
import { AssetDetailBalanceRow } from './balance-row'
import { BalanceAddress } from './balance-address'
import { formatBalanceFiat } from '../utils/display'
import type { AssetDetailActions } from '../hooks/use-actions'
import type { AssetDetailBalances } from '../hooks/use-balances'

export function AccountBalances({
  asset,
  balances,
  actions,
  privateAddress,
  loadingConfidentialBalance,
  onCopy
}: {
  readonly asset: PortfolioAssetView
  readonly balances: AssetDetailBalances
  readonly actions: AssetDetailActions
  readonly privateAddress: string | undefined
  readonly loadingConfidentialBalance: boolean
  readonly onCopy: (address: string, label: string, privateAddress?: boolean) => void
}) {
  const { t } = useTranslation()
  return (
    <section className="py-2" aria-label={t('portfolio.accountBalances')}>
      {balances.detailModes
        .map(({ value }) => value)
        .filter(
          (domain): domain is 'public' | 'private' | 'shield' =>
            domain !== 'all' && Boolean(balances.categories?.domains.includes(domain))
        )
        .map(domain => {
          const raw = balances.categories?.raw[domain] ?? null
          return (
            <AssetDetailBalanceRow
              key={domain}
              shielded={domain === 'shield'}
              onSelect={() => actions.selectDetailMode(domain)}
              label={
                domain === 'shield'
                  ? 'Shield'
                  : domain === 'private'
                    ? 'Incognito'
                    : t('portfolio.public')
              }
              subtitle={
                domain === 'shield' ? (
                  balances.evmIntentsAddress ? (
                    <BalanceAddress
                      address={balances.evmIntentsAddress}
                      label="Shield"
                      copied={actions.isCopied('Shield')}
                      onCopy={() => onCopy(balances.evmIntentsAddress!, 'Shield')}
                    />
                  ) : (
                    'NEAR Confidential Intents'
                  )
                ) : domain === 'private' ? (
                  <BalanceAddress
                    address={privateAddress}
                    label="Incognito"
                    copied={actions.isCopied('Incognito')}
                    onCopy={() => {
                      if (privateAddress) onCopy(privateAddress, 'Incognito', true)
                    }}
                  />
                ) : (
                  <BalanceAddress
                    address={balances.publicAddress}
                    label={t('portfolio.public')}
                    copied={actions.isCopied(t('portfolio.public'))}
                    onCopy={() => {
                      if (balances.publicAddress)
                        onCopy(balances.publicAddress, t('portfolio.public'))
                    }}
                  />
                )
              }
              balance={
                domain === 'shield' && raw === null && loadingConfidentialBalance ? (
                  <BalanceSkeleton className="h-4 w-20" />
                ) : raw === null ? (
                  '—'
                ) : (
                  `${formatDisplayTokenAmount(raw, asset.metadata.decimals)} ${formatSymbol(asset.metadata.symbol)}`
                )
              }
              fiat={formatBalanceFiat(balances.categories?.fiat[domain])}
              actions={
                domain === 'shield' ? actions.confidentialActions() : actions.accountActions(domain)
              }
            />
          )
        })}
    </section>
  )
}

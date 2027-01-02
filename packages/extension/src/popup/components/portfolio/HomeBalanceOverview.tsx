import { useState } from 'react'
import { Icon } from '@iconify/react'
import { formatFiatAmount } from '@/lib/number-format'
import type {
  getHomePublicZecValues,
  HomeAssetDomainDisplay
} from '@/services/portfolio/home-asset-breakdown'
import type { HomeAssetDomain } from '@/core/portfolio/domain-balance-policy'
import { BalanceSkeleton } from '../ui/skeleton'
import { IncognitoSetupButton } from '../account/IncognitoSetupButton'
import { useZcashFundingLabels } from '../zcash/ZcashFundingBadge'
import { useTranslation } from '@/i18n'

const balanceCards = [
  { domain: 'shield', label: 'Shield', icon: 'lucide:shield-check' },
  { domain: 'public', label: 'Public', icon: 'lucide:eye' },
  { domain: 'private', label: 'Incognito', icon: 'noir:private-assets' }
] as const

export interface HomeBalanceOverviewProps {
  readonly domain: HomeAssetDomain
  readonly display: HomeAssetDomainDisplay
  readonly publicZecValues: ReturnType<typeof getHomePublicZecValues>
  readonly showIncognito: boolean
  readonly incognitoEnabled: boolean
  readonly onEnableIncognito?: () => Promise<boolean>
  readonly onAddIncognitoNetwork?: () => void
  readonly autoOpenIncognitoSetup?: boolean
  readonly hidden: boolean
  readonly modeSelectionDisabled: boolean
  readonly quickShieldLabel?: string
  readonly onQuickShield?: (trigger: HTMLButtonElement) => void
  readonly shieldEmpty: boolean
  readonly onExploreShieldProviders: () => void
  readonly onToggleHidden: () => void
  readonly onSelect: (domain: HomeAssetDomain) => void
}

export function HomeBalanceOverview({
  domain,
  display,
  publicZecValues,
  showIncognito,
  incognitoEnabled,
  onEnableIncognito,
  onAddIncognitoNetwork,
  autoOpenIncognitoSetup,
  hidden,
  modeSelectionDisabled,
  quickShieldLabel,
  onQuickShield,
  shieldEmpty,
  onExploreShieldProviders,
  onToggleHidden,
  onSelect
}: HomeBalanceOverviewProps) {
  const labels = useZcashFundingLabels()
  const { t } = useTranslation()
  const [collapsedDomain, setCollapsedDomain] = useState<HomeAssetDomain | null>(null)
  const expandedDomain = collapsedDomain === domain ? null : domain
  const selectCard = (cardDomain: HomeAssetDomain) => {
    setCollapsedDomain(cardDomain === expandedDomain ? cardDomain : null)
    onSelect(cardDomain)
  }
  const canSetUpIncognito = showIncognito && !incognitoEnabled
  const cards = balanceCards.filter(
    card => card.domain !== 'private' || (showIncognito && incognitoEnabled)
  )

  function balance(cardDomain: HomeAssetDomain | 'all', skeleton: string) {
    if (hidden) return <span aria-label={t('portfolio.balanceHidden')}>••••</span>
    if (display.loading[cardDomain]) return <BalanceSkeleton className={skeleton} />
    if (cardDomain === 'shield' && shieldEmpty) return <span className="tabular-nums">$0.00</span>
    return (
      <span
        className="tabular-nums wrap-anywhere"
        title={
          display.partial[cardDomain] && display.totals[cardDomain] !== null
            ? t('portfolio.partialBalance')
            : undefined
        }
      >
        {formatFiatAmount(display.totals[cardDomain], { showSign: true })}
      </span>
    )
  }

  return (
    <section aria-label={t('portfolio.walletBalances')} className="shrink-0 px-4">
      <div className="mb-1.5 flex h-[27px] items-center gap-1">
        <div data-testid="home-total-assets" className="flex min-w-0 items-baseline gap-1.5">
          <span className="text-sm text-[#bcbcc8]">{t('portfolio.total')}</span>
          <div className="min-w-0 text-sm leading-5">{balance('all', 'h-4 w-20')}</div>
        </div>
        <button
          type="button"
          aria-label={t(hidden ? 'portfolio.showBalances' : 'portfolio.hideBalances')}
          aria-pressed={hidden}
          onClick={onToggleHidden}
          className="wallet-interactive flex size-7 shrink-0 items-center justify-center rounded-md text-muted hover:bg-accent hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
        >
          <Icon icon={hidden ? 'lucide:eye-off' : 'lucide:eye'} width={15} />
        </button>
      </div>

      <div
        role="group"
        aria-label={t('portfolio.walletBalanceMode')}
        className="home-balance-stack relative isolate"
        data-active-domain={expandedDomain ?? undefined}
      >
        {cards.map(({ domain: cardDomain, label, icon }) => {
          const selected = cardDomain === domain
          const expanded = cardDomain === expandedDomain
          return (
            <div
              key={cardDomain}
              className="home-balance-card home-balance-stack-card relative isolate min-h-0 min-w-0 rounded-t-2xl"
              data-balance-domain={cardDomain}
              data-expanded={expanded || undefined}
            >
              <div className="h-full overflow-hidden rounded-t-[inherit]">
                <button
                  type="button"
                  aria-label={t('portfolio.namedBalance', {
                    name: cardDomain === 'public' ? t('portfolio.public') : label
                  })}
                  aria-pressed={selected}
                  aria-expanded={expanded}
                  disabled={modeSelectionDisabled}
                  onClick={() => selectCard(cardDomain)}
                  className="wallet-interactive home-balance-card-button flex w-full min-w-0 items-baseline justify-between gap-2 rounded-t-2xl px-3.5 text-left enabled:hover:brightness-110 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                >
                  <span className="home-balance-card-label flex shrink-0 items-center gap-2">
                    <span className="home-balance-indicator size-2 shrink-0 rounded-full" />
                    {cardDomain === 'public' ? t('portfolio.public') : label}
                  </span>
                  <span className="home-balance-card-amount min-w-0 text-right">
                    {balance(
                      cardDomain,
                      expanded ? 'h-5 w-20 bg-current/15' : 'h-3.5 w-14 bg-current/15'
                    )}
                  </span>
                </button>
                <div
                  className="home-balance-card-body cursor-pointer"
                  inert={!expanded}
                  onClick={event => {
                    if (
                      !modeSelectionDisabled &&
                      event.target instanceof Element &&
                      !event.target.closest('button, a')
                    ) {
                      setCollapsedDomain(cardDomain)
                    }
                  }}
                >
                  <div className="min-h-0 overflow-hidden">
                    <div className="relative flex min-h-[84px] items-start gap-3 px-3.5 pb-1.5">
                      <Icon
                        icon={icon}
                        className={`home-balance-watermark size-[60px] shrink-0 ${cardDomain === 'public' ? 'absolute top-0 left-3.5' : ''}`}
                        aria-hidden="true"
                      />
                      {cardDomain === 'public' && (
                        <div className="relative flex min-w-0 flex-1 flex-col gap-1">
                          {publicZecValues && (
                            <dl data-public-zec-balance className="grid gap-1 text-xs leading-4">
                              {publicZecValues.map(({ source, value, muted }) => (
                                <div
                                  key={source}
                                  className={`flex items-baseline justify-between gap-2 ${muted ? 'opacity-70' : ''}`}
                                >
                                  <dt className="flex items-center gap-2">
                                    <span
                                      className={`size-2 shrink-0 rounded-full ${muted ? 'bg-muted' : 'bg-indigo-400'}`}
                                      aria-hidden="true"
                                    />
                                    {labels[source]}
                                  </dt>
                                  <dd className="min-w-0 text-right tabular-nums wrap-anywhere">
                                    {hidden ? (
                                      <span aria-label={t('portfolio.balanceHidden')}>••••</span>
                                    ) : (
                                      formatFiatAmount(value, { showSign: true })
                                    )}
                                  </dd>
                                </div>
                              ))}
                            </dl>
                          )}
                          {canSetUpIncognito && (onEnableIncognito || onAddIncognitoNetwork) && (
                            <IncognitoSetupButton
                              disabled={modeSelectionDisabled}
                              complete={onEnableIncognito}
                              onAddEvmNetwork={onAddIncognitoNetwork}
                              onCompleted={() => selectCard('private')}
                              autoOpen={autoOpenIncognitoSetup}
                              className="ml-auto"
                            />
                          )}
                        </div>
                      )}
                      {cardDomain === 'shield' && (
                        <div className="min-w-0 flex-1 pt-2 text-[13px] leading-[17px]">
                          {shieldEmpty ? (
                            <>
                              <p className="home-balance-description">
                                {t('portfolio.shieldBalanceInfo')}
                              </p>
                              <button
                                type="button"
                                className="wallet-interactive mt-1 inline-flex items-center gap-1 rounded text-[#28f4af] hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                                onClick={onExploreShieldProviders}
                              >
                                {t('portfolio.exploreProviders')}
                                <Icon icon="lucide:arrow-right" width={13} aria-hidden="true" />
                              </button>
                            </>
                          ) : (
                            <p className="home-balance-description">
                              {t('portfolio.providersTotal')}
                            </p>
                          )}
                          {quickShieldLabel && onQuickShield && (
                            <div className="mt-1 flex flex-wrap items-center justify-between gap-x-2">
                              <span className="min-w-0 wrap-anywhere">
                                {t('portfolio.unshieldedAmount', { amount: quickShieldLabel })}
                              </span>
                              <button
                                type="button"
                                aria-haspopup="dialog"
                                className="wallet-interactive inline-flex min-h-8 shrink-0 items-center gap-1 rounded text-[#28f4af] hover:underline focus-visible:outline-2 focus-visible:outline-ring"
                                onClick={event => onQuickShield(event.currentTarget)}
                              >
                                Shield{' '}
                                <Icon icon="lucide:arrow-right" width={13} aria-hidden="true" />
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

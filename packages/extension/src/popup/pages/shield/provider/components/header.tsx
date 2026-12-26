import { useTranslation } from '@/i18n'
import { Icon } from '@iconify/react'
import { WalletActionIcon } from '@/popup/components/portfolio/WalletActionIcon'
import { WalletActionButton } from '@/popup/components/portfolio/WalletActionButton'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import {
  ShieldProviderSupport,
  ShieldProviderLogo,
  SHIELD_PROVIDERS
} from '@/popup/components/portfolio/shield-providers'
import { SHIELD_ACTIONS } from '@/services/confidential/shield-action-selection'
import type { PortfolioChainView } from '@/core/portfolio'
import {
  isShieldProviderActionDisabled,
  shouldUseIronwoodDescription,
  type ShieldProviderAction
} from '../utils/availability'
import type { ReadyShieldProviderScope } from '../hooks/use-scope'
import type { ShieldProviderDetailState } from '../hooks/use-detail'

export function Header({
  scope,
  detail,
  onBack,
  onAction
}: {
  readonly scope: ReadyShieldProviderScope
  readonly detail: ShieldProviderDetailState
  readonly onBack: () => void
  readonly onAction: (action: ShieldProviderAction) => void
}) {
  const { t } = useTranslation()
  const info = SHIELD_PROVIDERS[scope.provider]
  const description = shouldUseIronwoodDescription(
    scope.provider,
    scope.currentNetwork,
    detail.zcashHeight
  )
    ? t('portfolio.ironwoodDescription')
    : t(info.descriptionKey)

  return (
    <header
      className="relative px-4 pb-5 pt-[63px] text-center"
      style={{
        backgroundImage: `radial-gradient(ellipse 75% 120px at 50% 0%, ${info.tint}66, transparent)`
      }}
    >
      <button
        type="button"
        aria-label={t('common.back')}
        onClick={onBack}
        className="wallet-interactive absolute left-4 top-4 flex size-7 items-center justify-center rounded-md text-white hover:bg-white/10 active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
      >
        <Icon icon="lucide:chevron-left" width={22} height={22} />
      </button>
      <div className="flex justify-center">
        <ShieldProviderLogo provider={scope.provider} size={49} />
      </div>
      <h1 className="mt-5 text-lg font-bold">{info.detailName}</h1>
      <p className="mx-auto mt-2 max-w-[343px] text-xs leading-4 text-wallet-secondary">
        {description}
      </p>
      {scope.provider === 'near-confidential' ? (
        <div className="mt-5">
          <ShieldProviderSupport provider={scope.provider} {...detail.nearSupport} />
        </div>
      ) : (
        <SupportedNetworks networks={detail.networks} />
      )}
      <div className="mt-5 grid grid-cols-3 gap-2.5">
        {SHIELD_ACTIONS.map(({ action, labelKey }) => (
          <WalletActionButton
            key={action}
            icon={<WalletActionIcon action={action} shielded />}
            label={t(labelKey)}
            disabled={isShieldProviderActionDisabled({
              hasAccount: Boolean(scope.account),
              provider: scope.provider,
              action,
              canManageNear: detail.canManageNear,
              canSpendNativeZec: detail.canSpendNativeZec,
              hasZcashAccount: detail.hasZcashAccount,
              canSwapNativeZec: detail.canSwapNativeZec
            })}
            onClick={() => onAction(action)}
          />
        ))}
      </div>
    </header>
  )
}

function SupportedNetworks({ networks }: { readonly networks: readonly PortfolioChainView[] }) {
  const { t } = useTranslation()
  return (
    <div className="mt-5 flex min-h-5 items-center justify-between gap-3 text-left">
      <span className="shrink-0 text-xs text-wallet-secondary">
        {t('portfolio.supportedNetworks')}
      </span>
      <span className="flex min-w-0 flex-wrap justify-end gap-1.5">
        {networks.map(chain => (
          <ChainIcon
            key={chain.chain.id}
            chain={resolveChainIconAlias(
              chain.chain.family,
              chain.chain.displayName,
              chain.chain.id
            )}
            width={16}
            height={16}
            className="shrink-0"
          />
        ))}
      </span>
    </div>
  )
}

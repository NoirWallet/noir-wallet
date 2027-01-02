import type { useAccountSwitch } from '../../../hooks/useAccountSwitch'
import type { useDappMode } from '../hooks/use-dapp-mode'
import type { useIncognito } from '../hooks/use-incognito'
import type { HomePortfolio } from '../hooks/use-portfolio'
import type { useScope } from '../hooks/use-scope'
import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { AccountTotalValue } from '../../../components/account/AccountTotalValue'
import { resolveAccountPortfolioValue } from '@/services/account/account-list-model'
import { selectZcashUsdPrice } from '../../../hooks/useAssetPrices'
import { AccountSwitcher } from '../../../components/account/AccountSwitcher'
import { Popover, PopoverContent, PopoverTrigger } from '../../../components/ui/popover'
import { SidebarModeToggle } from '../../../components/shell/SidebarModeToggle'
import { useNavigate } from '../../../provider/Router'
import { GasStationEntry } from '../../gas-station/entry'

export function Header({
  switchingTo,
  onSwitchAccount,
  scope,
  incognito,
  portfolio: { balanceDisplay, portfolioValues, assets },
  dappMode: { modeActionsReady, modeSwitchPending, handleDAppClick }
}: Pick<ReturnType<typeof useAccountSwitch>, 'switchingTo' | 'onSwitchAccount'> & {
  readonly scope: ReturnType<typeof useScope>
  readonly incognito: Pick<ReturnType<typeof useIncognito>, 'balances' | 'walletMode'>
  readonly portfolio: Pick<HomePortfolio, 'balanceDisplay' | 'portfolioValues' | 'assets'>
  readonly dappMode: Pick<
    ReturnType<typeof useDappMode>,
    'modeActionsReady' | 'modeSwitchPending' | 'handleDAppClick'
  >
}) {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const switching = Boolean(switchingTo)
  const total = balanceDisplay.totals.all

  return (
    <header className="home-wallet-header flex h-14 shrink-0 items-center justify-between gap-3 px-4">
      <AccountSwitcher
        key={scope.modeScopeKey}
        switching={switching}
        onSwitchAccount={onSwitchAccount}
        accountName={scope.accountDisplayName}
        accountIdentity={scope.effectiveAccount}
        accountCatalog={switchingTo ? null : scope.accountCatalog}
        publicAccountCatalog={switchingTo?.catalog ?? scope.publicAccountCatalog}
        accountCatalogError={scope.accountNetworksError}
        defaultEvmMode={incognito.walletMode}
        className="min-w-0"
        renderAccountTotal={account => (
          <AccountTotalValue
            snapshot={
              account.active && total !== null
                ? { totalUsd: total, complete: !balanceDisplay.partial.all }
                : resolveAccountPortfolioValue(
                    account.walletId,
                    account.accountId,
                    scope.currentNetwork,
                    portfolioValues,
                    incognito.balances,
                    selectZcashUsdPrice(assets.prices, scope.currentNetwork)
                  )
            }
            hidden={assets.balancesHidden}
            className="max-w-[65%] shrink-0 truncate text-right text-sm font-semibold"
          />
        )}
      />
      <div
        data-testid="home-header-actions"
        inert={switching}
        className="flex items-center justify-end gap-3"
      >
        {scope.showGasStationEntry ? (
          <GasStationEntry
            switching={switching}
            onClick={() => navigate.navigate('/gas-station')}
          />
        ) : null}
        <Popover>
          <PopoverTrigger asChild>
            <button
              type="button"
              aria-label={t('portfolio.openMenu')}
              title={t('portfolio.menu')}
              className="wallet-interactive flex size-7 items-center justify-center rounded-md hover:bg-white/10 active:bg-white/15 focus-visible:outline-2 focus-visible:outline-primary focus-visible:outline-offset-2"
            >
              <Icon icon="lucide:menu" width={21} height={21} />
            </button>
          </PopoverTrigger>
          <PopoverContent align="end" sideOffset={8} className="w-48 border-white/10 p-1">
            <SidebarModeToggle compact />
            {(
              [
                ['accounts', 'lucide:wallet', '/account-list'],
                ['dappConnections', 'lucide:plug', '/dapp-connections'],
                ['settings', 'lucide:settings', '/settings']
              ] as const
            ).map(([label, icon, path]) => (
              <button
                key={path}
                type="button"
                onClick={() =>
                  path === '/dapp-connections' ? void handleDAppClick() : navigate.navigate(path)
                }
                disabled={path === '/dapp-connections' && (!modeActionsReady || modeSwitchPending)}
                className="wallet-interactive flex h-10 w-full items-center gap-3 rounded-md px-3 text-left text-sm hover:bg-white/5 active:bg-white/10 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-45"
              >
                <Icon icon={icon} width={16} height={16} />
                {t(`portfolio.${label}`)}
              </button>
            ))}
          </PopoverContent>
        </Popover>
      </div>
    </header>
  )
}

import { useTranslation } from '@/i18n'
import { WalletActionButton } from '@/popup/components/portfolio/WalletActionButton'
import { WalletActionIcon } from '@/popup/components/portfolio/WalletActionIcon'
import type { HomeAssetDomain } from '@/core/portfolio/domain-balance-policy'
import type { useActions } from '../hooks/use-actions'
import type { HomePortfolio } from '../hooks/use-portfolio'
import type { useScope } from '../hooks/use-scope'

export function ActionRow({
  assetDomain,
  scope: { homeActions, moveAndSwapActions, supportsSwap },
  availability,
  actions
}: {
  readonly assetDomain: HomeAssetDomain
  readonly scope: Pick<
    ReturnType<typeof useScope>,
    'homeActions' | 'moveAndSwapActions' | 'supportsSwap'
  >
  readonly availability: HomePortfolio['availability']
  readonly actions: ReturnType<typeof useActions>['wallet']
}) {
  const { t } = useTranslation()
  const isShieldView = assetDomain === 'shield'
  const { accountActionsReady, shieldSendProviders, shieldReceiveProviders } = availability
  const moveDisabled = !accountActionsReady || !moveAndSwapActions.canDepositWithdraw

  return (
    <div
      data-testid="home-actions"
      data-wallet-action-domain={assetDomain}
      className={`wallet-action-row mb-6 grid auto-cols-fr grid-flow-col items-start gap-2 ${assetDomain === 'private' ? 'px-3' : 'px-2'}`}
    >
      {assetDomain === 'private' ? (
        <>
          <WalletActionButton
            icon={<WalletActionIcon action="deposit" />}
            label={t('portfolio.deposit')}
            disabled={moveDisabled}
            onClick={actions.onDeposit}
          />
          <WalletActionButton
            icon={<WalletActionIcon action="withdraw" />}
            label={t('portfolio.withdraw')}
            disabled={moveDisabled}
            onClick={actions.onWithdraw}
          />
        </>
      ) : (
        <>
          <WalletActionButton
            icon={<WalletActionIcon action="send" shielded={isShieldView} />}
            label={t('common.send')}
            disabled={
              !accountActionsReady ||
              (isShieldView
                ? shieldSendProviders.length === 0
                : !homeActions.canSendPublic && !homeActions.sendFromNativeShield)
            }
            onClick={actions.onSend}
          />
          <WalletActionButton
            icon={<WalletActionIcon action="receive" shielded={isShieldView} />}
            label={t('portfolio.receive')}
            disabled={
              !accountActionsReady ||
              (isShieldView ? shieldReceiveProviders.length === 0 : !homeActions.canReceivePublic)
            }
            onClick={actions.onReceive}
          />
        </>
      )}
      {assetDomain !== 'private' && (
        <WalletActionButton
          icon={<WalletActionIcon action="shield" />}
          label={t('portfolio.shield')}
          disabled={!accountActionsReady || !homeActions.canShield}
          onClick={actions.onShield}
        />
      )}
      {isShieldView && (
        <WalletActionButton
          icon={<WalletActionIcon action="unshield" />}
          label={t('portfolio.unshield')}
          disabled={!accountActionsReady || !homeActions.canUnshield}
          onClick={actions.onUnshield}
        />
      )}
      <WalletActionButton
        icon={<WalletActionIcon action="swap" />}
        label={t('portfolio.swap')}
        disabled={
          !supportsSwap ||
          !accountActionsReady ||
          (assetDomain === 'public' && !moveAndSwapActions.canSwapPublic) ||
          (assetDomain === 'private' && !moveAndSwapActions.canSwapPrivate) ||
          (isShieldView && !availability.canSwapShield && !availability.canSwapNativeZec)
        }
        onClick={actions.onSwap}
      />
    </div>
  )
}

import { useTranslation } from '@/i18n'
import { WalletActionButton } from '@/popup/components/portfolio/WalletActionButton'
import { WalletActionIcon } from '@/popup/components/portfolio/WalletActionIcon'
import type { HomeAssetDomain } from '../../../services/home-navigation'
import type { ShieldProvider } from '../../../services/asset-domains'

export function ActionRow({
  assetDomain,
  isShieldView,
  accountActionsReady,
  canDepositWithdraw,
  canSendPublic,
  sendFromNativeShield,
  canReceivePublic,
  canShield,
  canUnshield,
  supportsSwap,
  canSwapPublic,
  canSwapPrivate,
  canSwapShield,
  canSwapNativeZec,
  shieldSendProviders,
  shieldReceiveProviders,
  onDeposit,
  onWithdraw,
  onSend,
  onReceive,
  onShield,
  onUnshield,
  onSwap
}: {
  readonly assetDomain: HomeAssetDomain
  readonly isShieldView: boolean
  readonly accountActionsReady: boolean
  readonly canDepositWithdraw: boolean
  readonly canSendPublic: boolean
  readonly sendFromNativeShield: boolean
  readonly canReceivePublic: boolean
  readonly canShield: boolean
  readonly canUnshield: boolean
  readonly supportsSwap: boolean
  readonly canSwapPublic: boolean
  readonly canSwapPrivate: boolean
  readonly canSwapShield: boolean
  readonly canSwapNativeZec: boolean
  readonly shieldSendProviders: readonly ShieldProvider[]
  readonly shieldReceiveProviders: readonly ShieldProvider[]
  readonly onDeposit: () => void
  readonly onWithdraw: () => void
  readonly onSend: () => void
  readonly onReceive: () => void
  readonly onShield: () => void
  readonly onUnshield: () => void
  readonly onSwap: () => void
}) {
  const { t } = useTranslation()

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
            disabled={!accountActionsReady || !canDepositWithdraw}
            onClick={onDeposit}
          />
          <WalletActionButton
            icon={<WalletActionIcon action="withdraw" />}
            label={t('portfolio.withdraw')}
            disabled={!accountActionsReady || !canDepositWithdraw}
            onClick={onWithdraw}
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
                : !canSendPublic && !sendFromNativeShield)
            }
            onClick={onSend}
          />
          <WalletActionButton
            icon={<WalletActionIcon action="receive" shielded={isShieldView} />}
            label={t('portfolio.receive')}
            disabled={
              !accountActionsReady ||
              (isShieldView ? shieldReceiveProviders.length === 0 : !canReceivePublic)
            }
            onClick={onReceive}
          />
        </>
      )}
      {assetDomain !== 'private' && (
        <WalletActionButton
          icon={<WalletActionIcon action="shield" />}
          label={t('portfolio.shield')}
          disabled={!accountActionsReady || !canShield}
          onClick={onShield}
        />
      )}
      {isShieldView && (
        <WalletActionButton
          icon={<WalletActionIcon action="unshield" />}
          label={t('portfolio.unshield')}
          disabled={!accountActionsReady || !canUnshield}
          onClick={onUnshield}
        />
      )}
      <WalletActionButton
        icon={<WalletActionIcon action="swap" />}
        label={t('portfolio.swap')}
        disabled={
          !supportsSwap ||
          !accountActionsReady ||
          (assetDomain === 'public' && !canSwapPublic) ||
          (assetDomain === 'private' && !canSwapPrivate) ||
          (isShieldView && !canSwapShield && !canSwapNativeZec)
        }
        onClick={onSwap}
      />
    </div>
  )
}

import { useTranslation } from '@/i18n'
import { WalletActionIcon } from '@/popup/components/portfolio/WalletActionIcon'
import { WalletActionButton } from '@/popup/components/portfolio/WalletActionButton'
import { NearKeyUnsupportedHint } from '@/popup/components/near/NearKeyUnsupportedHint'
import type { AssetDomain } from '@/services/portfolio/asset-domains'
import type { PublicZcashSource } from '../utils/display'

export function ActionRow({
  detailMode,
  canMovePrivate,
  canSwapPrivate,
  canUseNearConfidential,
  confidentialOnly,
  nativeCanSendShield,
  nativeCanReceive,
  nativeCanShield,
  canSwapNativeZec,
  canSend,
  canReceive,
  canSwap,
  publicSourceUnavailable,
  hasConfidentialCapability,
  nearConfidentialAuthorized,
  chainFamily,
  isZcashAsset,
  hasFundingSource,
  publicSource,
  nearKeyUnsupported,
  walletId,
  accountId,
  hasEd25519Key,
  onPrivateTransfer,
  onSwap,
  onShieldAction,
  onSend,
  onReceive,
  onShieldFunds
}: {
  readonly detailMode: AssetDomain
  readonly canMovePrivate: boolean
  readonly canSwapPrivate: boolean
  readonly canUseNearConfidential: boolean
  readonly confidentialOnly: boolean
  readonly nativeCanSendShield: boolean
  readonly nativeCanReceive: boolean
  readonly nativeCanShield: boolean
  readonly canSwapNativeZec: boolean
  readonly canSend: boolean
  readonly canReceive: boolean
  readonly canSwap: boolean
  readonly publicSourceUnavailable: boolean
  readonly hasConfidentialCapability: boolean
  readonly nearConfidentialAuthorized: boolean
  readonly chainFamily: string
  readonly isZcashAsset: boolean
  readonly hasFundingSource: boolean
  readonly publicSource: PublicZcashSource
  readonly nearKeyUnsupported: boolean
  readonly walletId: string | null
  readonly accountId: string | null
  readonly hasEd25519Key: boolean
  readonly onPrivateTransfer: (intent: 'deposit' | 'withdraw') => void
  readonly onSwap: (domain: 'public' | 'private', fundingSource?: PublicZcashSource) => void
  readonly onShieldAction: (action: 'send' | 'receive' | 'swap') => void
  readonly onSend: (source: PublicZcashSource) => void
  readonly onReceive: (source?: PublicZcashSource) => void
  readonly onShieldFunds: (direction: 'shield' | 'unshield') => void
}) {
  const { t } = useTranslation()
  if (detailMode === 'all') return null
  return (
    <>
      <div
        data-wallet-action-domain={detailMode}
        className="wallet-action-row grid auto-cols-fr grid-flow-col items-start gap-2 pb-3"
      >
        {detailMode === 'private' ? (
          <>
            <WalletActionButton
              icon={<WalletActionIcon action="deposit" />}
              label={t('portfolio.deposit')}
              disabled={!canMovePrivate}
              onClick={() => onPrivateTransfer('deposit')}
            />
            <WalletActionButton
              icon={<WalletActionIcon action="withdraw" />}
              label={t('portfolio.withdraw')}
              disabled={!canMovePrivate}
              onClick={() => onPrivateTransfer('withdraw')}
            />
            <WalletActionButton
              icon={<WalletActionIcon action="swap" />}
              label={t('portfolio.swap')}
              disabled={!canSwapPrivate}
              onClick={() => onSwap('private')}
            />
          </>
        ) : (
          <>
            <WalletActionButton
              icon={<WalletActionIcon action="send" shielded={detailMode === 'shield'} />}
              label={t('common.send')}
              disabled={
                detailMode === 'shield'
                  ? !canUseNearConfidential && (confidentialOnly || !nativeCanSendShield)
                  : !canSend || publicSourceUnavailable
              }
              onClick={() => {
                if (detailMode === 'shield') onShieldAction('send')
                else onSend(publicSource)
              }}
            />
            <WalletActionButton
              icon={<WalletActionIcon action="receive" shielded={detailMode === 'shield'} />}
              label={t('portfolio.receive')}
              disabled={
                detailMode === 'public'
                  ? !canReceive
                  : !canUseNearConfidential && (confidentialOnly || !nativeCanReceive)
              }
              onClick={() =>
                detailMode === 'shield'
                  ? onShieldAction('receive')
                  : onReceive(isZcashAsset && hasFundingSource ? publicSource : undefined)
              }
            />
            <WalletActionButton
              icon={<WalletActionIcon action="shield" />}
              label="Shield"
              disabled={
                !hasConfidentialCapability &&
                !nativeCanShield &&
                !(nearConfidentialAuthorized && chainFamily === 'near')
              }
              onClick={() => onShieldFunds('shield')}
            />
            {detailMode === 'shield' && (
              <WalletActionButton
                icon={<WalletActionIcon action="unshield" />}
                label="Unshield"
                disabled={!canUseNearConfidential && !nativeCanSendShield}
                onClick={() => onShieldFunds('unshield')}
              />
            )}
            <WalletActionButton
              icon={<WalletActionIcon action="swap" />}
              label={t('portfolio.swap')}
              disabled={
                detailMode === 'shield'
                  ? !canUseNearConfidential && !canSwapNativeZec
                  : !canSwap || publicSourceUnavailable
              }
              onClick={() =>
                detailMode === 'shield' ? onShieldAction('swap') : onSwap('public', publicSource)
              }
            />
          </>
        )}
      </div>
      {nearKeyUnsupported ? (
        <NearKeyUnsupportedHint
          className="pb-3"
          walletId={walletId}
          accountId={accountId}
          hasEd25519Key={hasEd25519Key}
        />
      ) : null}
    </>
  )
}

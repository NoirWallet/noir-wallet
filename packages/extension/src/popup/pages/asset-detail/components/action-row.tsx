import { useTranslation } from '@/i18n'
import { WalletActionIcon } from '@/popup/components/portfolio/WalletActionIcon'
import { WalletActionButton } from '@/popup/components/portfolio/WalletActionButton'
import { NearKeyUnsupportedHint } from '@/popup/components/near/NearKeyUnsupportedHint'
import type { AssetDetailActions } from '../hooks/use-actions'
import type { AssetDetailBalances } from '../hooks/use-balances'
import type { ReadyAssetDetailScope } from '../hooks/use-scope'

export function ActionRow({
  scope,
  balances,
  actions
}: {
  readonly scope: ReadyAssetDetailScope
  readonly balances: AssetDetailBalances
  readonly actions: AssetDetailActions
}) {
  const { t } = useTranslation()
  const { detailMode, nativeZcash, publicSource, publicSourceUnavailable } = balances
  if (detailMode === 'all') return null
  const shielded = detailMode === 'shield'
  const confidentialOnly = Boolean(scope.confidentialOnlyDetail)
  const receiveSource =
    balances.isZcashAsset && scope.route.fundingSource !== null ? publicSource : undefined
  return (
    <>
      <div
        data-wallet-action-domain={detailMode}
        className="wallet-action-row grid auto-cols-fr grid-flow-col items-start gap-2 pb-3"
      >
        {detailMode === 'private' ? (
          actions
            .accountActions('private')
            .map(({ action, ...button }) => (
              <WalletActionButton
                key={action}
                icon={<WalletActionIcon action={action} />}
                {...button}
              />
            ))
        ) : (
          <>
            <WalletActionButton
              icon={<WalletActionIcon action="send" shielded={shielded} />}
              label={t('common.send')}
              disabled={
                shielded
                  ? !scope.canUseNearConfidential &&
                    (confidentialOnly || !nativeZcash.canSendShield)
                  : !balances.canSend || publicSourceUnavailable
              }
              onClick={() => {
                if (shielded) actions.handleShieldAction('send')
                else actions.handleSend('public', publicSource)
              }}
            />
            <WalletActionButton
              icon={<WalletActionIcon action="receive" shielded={shielded} />}
              label={t('portfolio.receive')}
              disabled={
                shielded
                  ? !scope.canUseNearConfidential && (confidentialOnly || !nativeZcash.canReceive)
                  : !balances.canReceive
              }
              onClick={() =>
                shielded
                  ? actions.handleShieldAction('receive')
                  : actions.handleReceive(receiveSource)
              }
            />
            <WalletActionButton
              icon={<WalletActionIcon action="shield" />}
              label="Shield"
              disabled={
                !scope.hasConfidentialCapability &&
                !nativeZcash.canShield &&
                !(scope.nearConfidentialAuthorized && scope.chain.chain.family === 'near')
              }
              onClick={() => actions.handleShieldFunds('shield')}
            />
            {shielded && (
              <WalletActionButton
                icon={<WalletActionIcon action="unshield" />}
                label="Unshield"
                disabled={!scope.canUseNearConfidential && !nativeZcash.canSendShield}
                onClick={() => actions.handleShieldFunds('unshield')}
              />
            )}
            <WalletActionButton
              icon={<WalletActionIcon action="swap" />}
              label={t('portfolio.swap')}
              disabled={
                shielded
                  ? !scope.canUseNearConfidential && !balances.canSwapNativeZec
                  : !balances.canSwap || publicSourceUnavailable
              }
              onClick={() =>
                shielded
                  ? actions.handleShieldAction('swap')
                  : actions.handleSwap('public', publicSource)
              }
            />
          </>
        )}
      </div>
      {scope.nearKeyUnsupported ? (
        <NearKeyUnsupportedHint
          className="pb-3"
          walletId={scope.effectiveWalletId}
          accountId={scope.effectiveAccountId}
          hasEd25519Key={scope.nearMessageKey?.ed25519KeyOnDevice === true}
        />
      ) : null}
    </>
  )
}

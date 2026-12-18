import { useTranslation } from '@/i18n'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import type { EvmAddNetworkApprovalSummary } from '@/popup/services/dapp-approval-summary'
import { ApprovalDetailCard } from './ApprovalRequestPresentation'

export function EvmAddNetworkDetails({
  network
}: {
  readonly network: EvmAddNetworkApprovalSummary
}) {
  const { t } = useTranslation()
  return (
    <ApprovalDetailCard ariaLabel={t('send.network')} className="space-y-4">
      <div className="flex items-center gap-3">
        <ChainIcon
          chain={network.iconChain}
          alt={t('dapp.networkIcon', { network: network.chainName })}
          className="size-10 shrink-0 rounded-full"
          showTooltip={false}
        />
        <h2 className="min-w-0 break-words text-lg font-semibold">{network.chainName}</h2>
      </div>
      <dl className="space-y-4 border-t border-border pt-4 text-sm leading-5">
        <div className="flex items-center justify-between gap-3">
          <dt className="text-muted">{t('networks.chainId')}</dt>
          <dd className="font-mono">{network.numericChainId}</dd>
        </div>
        <div className="flex items-start justify-between gap-3">
          <dt className="shrink-0 text-muted">{t('dapp.currencySymbol')}</dt>
          <dd className="min-w-0 break-all text-right">{network.nativeCurrency.symbol}</dd>
        </div>
        <div>
          <dt className="text-muted">{t('dapp.rpcUrl')}</dt>
          <dd className="mt-1 break-all font-mono text-xs leading-5">{network.rpcUrl}</dd>
        </div>
        {network.explorerUrl && (
          <div>
            <dt className="text-muted">{t('dapp.explorer')}</dt>
            <dd className="mt-1 break-all font-mono text-xs leading-5">{network.explorerUrl}</dd>
          </div>
        )}
      </dl>
    </ApprovalDetailCard>
  )
}

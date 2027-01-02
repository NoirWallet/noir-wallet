import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { ChainIcon } from '@/popup/components/common/ChainIcon'
import { cn } from '@/lib/utils'
import { formatSortAddress, formatSymbol } from '@/lib/format'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { CopyFeedbackIcon, CopyToast } from '@/popup/components/common/CopyToast'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import type { AssetDetailActions } from '../hooks/use-actions'
import type { AssetDetailBalances } from '../hooks/use-balances'

export function TokenDetails({
  asset,
  chain,
  contractAddress,
  actions,
  isInfoView = false
}: {
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly contractAddress: AssetDetailBalances['tokenInfo']['contractAddress']
  readonly actions: Pick<AssetDetailActions, 'copyAddress' | 'isCopied'>
  readonly isInfoView?: boolean
}) {
  const { t } = useTranslation()
  return (
    <dl className="space-y-1 text-sm">
      <div className="flex min-h-8 items-center justify-between gap-3">
        <dt className="shrink-0 text-muted">{t('portfolio.network')}</dt>
        <dd className="flex min-w-0 items-center gap-2 text-right">
          <ChainIcon
            chain={resolveChainIconAlias(
              chain.chain.family,
              chain.chain.displayName,
              chain.chain.id
            )}
            width={18}
            height={18}
            className="shrink-0"
            showTooltip={false}
            aria-hidden="true"
          />
          <span className="min-w-0 wrap-anywhere">{chain.chain.displayName}</span>
        </dd>
      </div>
      {contractAddress && (
        <div className={isInfoView ? 'space-y-1 py-1' : 'flex items-center justify-between gap-3'}>
          <dt className="shrink-0 text-muted">{t('portfolio.contractAddress')}</dt>
          <dd className="min-w-0">
            <button
              type="button"
              aria-label={t('portfolio.copyContractAddress')}
              title={contractAddress}
              onClick={() => actions.copyAddress(contractAddress, 'contract-address')}
              className={cn(
                'wallet-interactive flex min-h-8 max-w-full items-center gap-1.5 focus-visible:outline-2 focus-visible:outline-primary',
                isInfoView
                  ? 'text-left font-mono hover:text-primary'
                  : 'rounded-full bg-primary/10 px-3 text-primary hover:bg-primary/15'
              )}
            >
              <span className="min-w-0 break-all">
                {isInfoView ? contractAddress : formatSortAddress(contractAddress)}
              </span>
              <CopyFeedbackIcon
                copied={actions.isCopied('contract-address')}
                className="shrink-0"
              />
            </button>
          </dd>
        </div>
      )}
      <div className="flex min-h-8 items-center justify-between gap-3">
        <dt className="text-muted">{t('networks.decimals')}</dt>
        <dd>{asset.metadata.decimals}</dd>
      </div>
    </dl>
  )
}

export function TokenInfo({
  asset,
  chain,
  info: { preferredBitcoinAddress, contractAddress, explorerUrl, canReceive },
  actions
}: {
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly info: AssetDetailBalances['tokenInfo']
  readonly actions: Pick<
    AssetDetailActions,
    'showToast' | 'copyFailed' | 'isCopied' | 'copyAddress' | 'goBack' | 'handleReceive'
  >
}) {
  const { t } = useTranslation()
  return (
    <div className="page-container">
      <CopyToast
        show={actions.showToast}
        error={actions.copyFailed}
        message={t('portfolio.addressCopied')}
      />
      <PageHeader title={t('portfolio.tokenDetails')} showBack onBack={actions.goBack} />
      <div className="page-content">
        <div className="flex items-center gap-3 py-5">
          <TokenIcon
            assetId={asset.asset.id}
            symbol={formatSymbol(asset.metadata.symbol)}
            icon={asset.metadata.iconUrl}
            size={48}
          />
          <div>
            <p className="font-medium">{formatSymbol(asset.metadata.name)}</p>
            <p className="text-sm text-muted">{formatSymbol(asset.metadata.symbol)}</p>
          </div>
        </div>
        <TokenDetails
          asset={asset}
          chain={chain}
          contractAddress={contractAddress}
          actions={actions}
          isInfoView
        />
        {preferredBitcoinAddress && (
          <div className="flex items-center gap-3 py-4">
            <dl className="min-w-0 flex-1">
              <dt className="text-xs text-muted">{t('portfolio.receiveAddress')}</dt>
              <dd className="mt-2 break-all font-mono text-sm">{preferredBitcoinAddress.value}</dd>
            </dl>
            <button
              type="button"
              aria-label={t('portfolio.copyNetworkAddress', { network: 'Bitcoin' })}
              onClick={() => actions.copyAddress(preferredBitcoinAddress.value, 'bitcoin-address')}
              className="wallet-interactive flex size-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-white/10 hover:text-foreground"
            >
              <CopyFeedbackIcon copied={actions.isCopied('bitcoin-address')} />
            </button>
            <button
              type="button"
              aria-label={t('portfolio.receiveBitcoin')}
              onClick={() => actions.handleReceive()}
              disabled={!canReceive}
              className="wallet-interactive flex size-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-white/10 hover:text-foreground"
            >
              <Icon icon="lucide:chevron-right" width={17} height={17} />
            </button>
          </div>
        )}
        {explorerUrl && (
          <a
            href={explorerUrl}
            target="_blank"
            rel="noopener noreferrer"
            referrerPolicy="no-referrer"
            className="mt-3 inline-flex items-center gap-1.5 text-sm text-primary hover:underline"
          >
            {t(contractAddress ? 'portfolio.explorerToken' : 'portfolio.explorerNetwork')}
            <Icon icon="lucide:external-link" width={15} height={15} />
          </a>
        )}
      </div>
    </div>
  )
}

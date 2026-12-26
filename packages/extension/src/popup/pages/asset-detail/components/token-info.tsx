import { Icon } from '@iconify/react'
import { useTranslation } from '@/i18n'
import { formatSymbol } from '@/lib/format'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { CopyFeedbackIcon, CopyToast } from '@/popup/components/common/CopyToast'
import { TokenIcon } from '@/popup/components/tokens/TokenIcon'
import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'

export function TokenInfo({
  asset,
  chain,
  preferredBitcoinAddress,
  contractAddress,
  explorerUrl,
  showToast,
  copyFailed,
  isCopied,
  canReceive,
  onBack,
  onCopyBitcoin,
  onReceive,
  onCopyContract
}: {
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly preferredBitcoinAddress: { readonly value: string } | undefined
  readonly contractAddress: string | null
  readonly explorerUrl: string
  readonly showToast: boolean
  readonly copyFailed: boolean
  readonly isCopied: (label: string) => boolean
  readonly canReceive: boolean
  readonly onBack: () => void
  readonly onCopyBitcoin: (address: string) => void
  readonly onReceive: () => void
  readonly onCopyContract: (address: string) => void
}) {
  const { t } = useTranslation()
  return (
    <div className="page-container">
      <CopyToast show={showToast} error={copyFailed} message={t('portfolio.addressCopied')} />
      <PageHeader title={t('portfolio.tokenDetails')} showBack onBack={onBack} />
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
        <dl className="divide-y divide-border/60">
          <div className="flex justify-between gap-4 py-4 text-sm">
            <dt className="text-muted">{t('portfolio.network')}</dt>
            <dd>{chain.chain.displayName}</dd>
          </div>
          {preferredBitcoinAddress && (
            <div className="flex items-center gap-3 py-4">
              <div className="min-w-0 flex-1">
                <dt className="text-xs text-muted">{t('portfolio.receiveAddress')}</dt>
                <dd className="mt-2 break-all font-mono text-sm">
                  {preferredBitcoinAddress.value}
                </dd>
              </div>
              <button
                type="button"
                aria-label={t('portfolio.copyNetworkAddress', { network: 'Bitcoin' })}
                onClick={() => onCopyBitcoin(preferredBitcoinAddress.value)}
                className="wallet-interactive flex size-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-white/10 hover:text-foreground"
              >
                <CopyFeedbackIcon copied={isCopied('bitcoin-address')} />
              </button>
              <button
                type="button"
                aria-label={t('portfolio.receiveBitcoin')}
                onClick={onReceive}
                disabled={!canReceive}
                className="wallet-interactive flex size-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-white/10 hover:text-foreground"
              >
                <Icon icon="lucide:chevron-right" width={17} height={17} />
              </button>
            </div>
          )}
          {contractAddress && (
            <div className="flex items-center gap-3 py-4">
              <div className="min-w-0 flex-1">
                <dt className="text-xs text-muted">{t('portfolio.contractAddress')}</dt>
                <dd className="mt-2 break-all font-mono text-sm">{contractAddress}</dd>
              </div>
              <button
                type="button"
                aria-label={t('portfolio.copyContractAddress')}
                onClick={() => onCopyContract(contractAddress)}
                className="wallet-interactive flex size-8 shrink-0 items-center justify-center rounded-full text-muted hover:bg-white/10 hover:text-foreground"
              >
                <CopyFeedbackIcon copied={isCopied('contract-address')} />
              </button>
            </div>
          )}
        </dl>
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

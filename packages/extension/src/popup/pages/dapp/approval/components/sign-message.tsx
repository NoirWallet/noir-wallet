import { useTranslation } from '@/i18n'
import {
  CopyFeedbackIcon,
  CopyToast,
  useCopyToClipboard
} from '@/popup/components/common/CopyToast'
import {
  ApprovalContextCard,
  ApprovalDetailCard,
  DAppNetworkCard,
  DAppRequestHeader
} from '@/popup/components/dapp/ApprovalRequestPresentation'
import { NETWORKS } from '@/config/networks'
import type { Network } from '@/types'
import type { DAppSite } from '@/popup/services/dapp-site'

export function SignMessageReview({
  site,
  data,
  currentNetwork
}: {
  readonly site: DAppSite
  readonly data: any
  readonly currentNetwork: Network
}) {
  const { t } = useTranslation()
  const { copyToClipboard, showToast: showCopyToast, isCopied } = useCopyToClipboard()
  return (
    <div className="space-y-5">
      <DAppRequestHeader {...site} action={t('dapp.signMessage')} />
      <CopyToast show={showCopyToast} />
      {data.signingMode === 'bonsai' && (
        <ApprovalContextCard
          rows={[
            { label: 'Account', value: data.accountName },
            {
              label: 'Network',
              value: NETWORKS[data.network === 'testnet' ? 'testnet' : 'mainnet'].name
            },
            { label: 'Signing', value: 'Quantum-Safe' },
            { label: 'Address', value: data.address, code: true }
          ]}
        />
      )}
      <ApprovalDetailCard ariaLabel={t('dapp.message')}>
        <div className="flex items-center justify-between gap-3">
          <h2 className="text-sm text-foreground/80">{t('dapp.message')}</h2>
          <button
            type="button"
            aria-label={t('dapp.copyMessage')}
            title={t('dapp.copyMessage')}
            className="flex size-7 items-center justify-center rounded-lg text-muted transition-colors hover:bg-foreground/10 hover:text-foreground"
            onClick={() => void copyToClipboard(data.message)}
          >
            <CopyFeedbackIcon copied={isCopied()} className="size-4" />
          </button>
        </div>
        <p className="max-h-40 overflow-y-auto whitespace-pre-wrap break-words font-mono text-sm leading-6 text-foreground">
          {data.message}
        </p>
      </ApprovalDetailCard>
      {data.signingMode !== 'bonsai' && (
        <DAppNetworkCard chain="Zcash" network={NETWORKS[currentNetwork].name} />
      )}
    </div>
  )
}

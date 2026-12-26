import { useTranslation } from '@/i18n'
import { EvmAddNetworkDetails } from '@/popup/components/dapp/EvmAddNetworkDetails'
import {
  DAppNetworkCard,
  DAppRequestHeader
} from '@/popup/components/dapp/ApprovalRequestPresentation'
import type { EvmAddNetworkApprovalSummary } from '@/popup/services/dapp-approval-summary'
import type { DAppSite } from '@/popup/services/dapp-site'
import { InvalidSigningRequest } from './invalid-signing'

export function EvmNetworkReview({
  site,
  data,
  evmAddNetwork
}: {
  readonly site: DAppSite
  readonly data: any
  readonly evmAddNetwork: EvmAddNetworkApprovalSummary | null
}) {
  const { t } = useTranslation()
  if (data.action === 'add' && evmAddNetwork === null) {
    return (
      <InvalidSigningRequest
        site={site}
        message={t('dapp.invalidNetwork')}
        messageRequest={false}
      />
    )
  }
  return (
    <div className="space-y-5">
      <DAppRequestHeader
        {...site}
        action={t(data.action === 'add' ? 'dapp.addNetwork' : 'dapp.switchNetwork')}
      />
      {evmAddNetwork ? (
        <EvmAddNetworkDetails network={evmAddNetwork} />
      ) : (
        <DAppNetworkCard
          chain={typeof data.iconChain === 'string' ? data.iconChain : 'custom-evm'}
          network={data.chainName}
          chainId={data.chainId}
        />
      )}
    </div>
  )
}

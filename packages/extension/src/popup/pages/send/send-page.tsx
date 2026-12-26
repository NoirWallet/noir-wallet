import { useSearchParams } from 'react-router-dom'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { ShieldHardwareTabNotice } from '@/popup/components/transaction/ShieldHardwareTabNotice'
import { OnchainTransactionResult } from '@/popup/pages/transactions/onchain-result/page'
import { SendFormLayout } from '@/popup/components/transaction/SendFormLayout'
import { homeActivityPath } from '@/lib/wallet-entry'
import { PrivateWithdrawStatus } from '@/popup/pages/send/components/private-withdraw-status'
import { ZcashSendForm } from '@/popup/pages/send/components/zcash-send-form'
import { CrossChainSendAdapter } from '@/popup/pages/send/cross-chain-send-adapter'
import { SendPageShell } from '@/popup/pages/send/send-page-shell'
import { useSendAssetFlow } from '@/popup/pages/send/hooks/use-send-asset-flow'

export function Send({ multiChainEnabled }: { readonly multiChainEnabled: boolean }) {
  const [searchParams] = useSearchParams()
  const requestedSourceMode = searchParams.get('sourceMode') ?? searchParams.get('mode')
  return (
    <SendFormLayout>
      {multiChainEnabled ? (
        <SendAssetFlow requestedSourceMode={requestedSourceMode} />
      ) : requestedSourceMode === 'private' || searchParams.get('source') === 'incognito' ? (
        <PrivateWithdrawStatus />
      ) : (
        <ZcashSendForm
          standalone
          initialFundingSource={
            searchParams.get('sourceMode') === 'shield' ? 'shielded' : 'transparent'
          }
        />
      )}
    </SendFormLayout>
  )
}

function SendAssetFlow({ requestedSourceMode }: { requestedSourceMode: string | null }) {
  const flow = useSendAssetFlow(requestedSourceMode)

  if (flow.hardwareWalletTab) {
    const query = flow.searchParams.toString()
    return (
      <>
        <PageHeader title={flow.t('common.send')} showBack onBack={flow.returnToEntry} />
        <ShieldHardwareTabNotice
          path={query ? `/send?${query}` : '/send'}
          surface="hardware-wallet"
        />
      </>
    )
  }

  if (flow.showOnchainResult && flow.submission && flow.formSelection) {
    return (
      <OnchainTransactionResult
        key={flow.submission.value.graph.root.id}
        family={flow.submission.family}
        asset={flow.formSelection.asset}
        chain={flow.formSelection.chain}
        submission={flow.submission.value}
        onDone={outcome => flow.leaveOnchainResult(null, outcome !== 'failed')}
        onViewActivity={transactionId =>
          flow.leaveOnchainResult(homeActivityPath('public', transactionId), true)
        }
      />
    )
  }

  if (flow.showPrivateWithdraw) {
    return (
      <PrivateWithdrawStatus
        loading={flow.loadingSendAssets || flow.canWithdrawToShield}
        onBack={flow.returnToEntry}
      />
    )
  }

  if (flow.activeCrossChainSend) {
    return (
      <CrossChainSendAdapter
        draft={flow.activeCrossChainSend.draft}
        originPath={flow.originPath}
        localDestinations={
          flow.zcashNetworkOption
            ? [
                {
                  option: {
                    id: flow.zcashNetworkOption.chainId,
                    name: flow.zcashNetworkOption.name,
                    icon: flow.zcashNetworkOption.icon
                  },
                  onSelect: flow.openPublicZcash
                }
              ]
            : []
        }
        onBack={flow.returnToEntry}
        onReturn={flow.handleCrossChainReturn}
        shieldAvailable={flow.shell.availableShieldProviders.length > 0}
      />
    )
  }

  return <SendPageShell {...flow.shell} />
}

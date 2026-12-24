import { useState } from 'react'
import { useTranslation } from '@/i18n'
import { isDevelopmentBuild } from '@/config/build-channel'
import { parseNearAccountId } from '@/core/chains/near'
import {
  NEAR_MAINNET_CHAIN_ID,
  NEAR_MAINNET_NATIVE_ASSET_ID
} from '@/core/chains/near/near-portfolio-assets'
import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { homeActivityPath } from '@/lib/wallet-entry'
import { PageHeader } from '@/popup/components/common/PageHeader'
import { SendFormLayout } from '@/popup/components/transaction/SendFormLayout'
import { SendTransferView } from '@/popup/components/transaction/SendTransferView'
import { TransactionNotice } from '@/popup/components/transaction/TransactionNotice'
import { ListSkeleton } from '@/popup/components/ui/skeleton'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { useSendTransfer } from '@/popup/hooks/useSendTransfer'
import { useWalletAssets } from '@/popup/hooks/useWalletAssets'
import { OnchainTransactionResult } from '@/popup/pages/transactions/OnchainTransactionResult'
import { useNavigate } from '@/popup/provider/Router'
import { getIncognito } from '@/popup/services/account-networks-client'
import { estimateNearIncognitoDirectMaximum } from '@/popup/services/near-incognito-direct-send'
import { projectNearIncognitoSendAsset } from '@/popup/services/near-quote-asset-execution'
import { selectNearSendCatalogAccount } from '@/popup/services/near-send-receive-page'
import {
  describeNearSendPrepareError,
  getNearSendApprovalError
} from '@/popup/services/near-send-validation'
import { nearWalletClient, type NearTransferSubmission } from '@/popup/services/near-wallet-client'
import { estimateNearSendTime } from '@/popup/services/send-time-estimate'
import {
  matchesNearReview,
  nearTokenRegistrationDepositRaw
} from '@/popup/services/send-transfer-model'
import { approveWalletTransfer, usesWalletSigning } from '@/popup/services/wallet-signing'
import { useWalletStore } from '@/store/wallet-store'

export function IncognitoNearDirectSend() {
  const { t } = useTranslation()
  const { navigate } = useNavigate()
  const currentNetwork = useWalletStore(state => state.currentNetwork)
  const currentWalletId = useWalletStore(state => state.currentWalletId)
  const currentAccountId = useWalletStore(state => state.currentAccountId)
  const { activeAccount, catalog, loading, contextChanging } = useActiveAccountNetworks()
  const { model, status } = useWalletAssets(currentWalletId, currentAccountId, {
    focusedChainId: NEAR_MAINNET_CHAIN_ID,
    refreshConfidential: false
  })
  const [submission, setSubmission] = useState<NearTransferSubmission | null>(null)
  const incognito = getIncognito(activeAccount, currentNetwork)
  const pea = incognito.networks.find(
    network => network.chain.id === NEAR_MAINNET_CHAIN_ID
  )?.privateExecutionAddress
  const chain = model?.chains.find(item => item.chain.id === NEAR_MAINNET_CHAIN_ID)
  const asset = model?.assets.find(item => item.asset.id === NEAR_MAINNET_NATIVE_ASSET_ID)
  const hostedSigning = usesWalletSigning(activeAccount?.walletSource)
  const account =
    catalog && currentWalletId && currentAccountId
      ? selectNearSendCatalogAccount({
          accounts: catalog.accounts,
          walletId: currentWalletId,
          accountId: currentAccountId,
          chainId: NEAR_MAINNET_CHAIN_ID
        })
      : null

  if (!isDevelopmentBuild() || currentNetwork !== 'mainnet') {
    return (
      <div className="page-container">
        <PageHeader title="Incognito NEAR send" showBack />
        <div className="page-content">
          <TransactionNotice message="This developer transfer is unavailable." />
        </div>
      </div>
    )
  }

  if (submission && asset && chain) {
    return (
      <OnchainTransactionResult
        family="near"
        asset={projectNearIncognitoSendAsset(asset)}
        chain={chain}
        submission={submission}
        onDone={() => navigate('/developer-settings', { replace: true })}
        onViewActivity={transactionId =>
          navigate(homeActivityPath('private', transactionId), { replace: true })
        }
      />
    )
  }

  if (loading || contextChanging || status === 'loading' || !model) {
    return (
      <div className="page-container">
        <PageHeader title="Incognito NEAR send" showBack />
        <div className="page-content">
          <ListSkeleton label={t('send.loadingAsset')} />
        </div>
      </div>
    )
  }

  if (!asset || !chain || !pea || !account?.peaImplicitAccountId) {
    return (
      <div className="page-container">
        <PageHeader title="Incognito NEAR send" showBack />
        <div className="page-content">
          <TransactionNotice message="This account has no Incognito NEAR address." />
        </div>
      </div>
    )
  }

  return (
    <SendFormLayout>
      <IncognitoNearDirectSendForm
        asset={projectNearIncognitoSendAsset(asset)}
        chain={chain}
        peaAccountId={pea}
        hostedSigning={hostedSigning}
        onSubmitted={setSubmission}
      />
    </SendFormLayout>
  )
}

function IncognitoNearDirectSendForm({
  asset,
  chain,
  peaAccountId,
  hostedSigning,
  onSubmitted
}: {
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly peaAccountId: string
  readonly hostedSigning: boolean
  readonly onSubmitted: (submission: NearTransferSubmission) => void
}) {
  const { t } = useTranslation()
  const state = useSendTransfer({
    family: 'near',
    selection: { asset, chain },
    onSubmitted,
    parseRecipient: parseNearAccountId,
    recipientPlaceholder: t('transaction.nearAccountExample', { example: 'alice.near' }),
    invalidRecipientMessage: t('transaction.invalidNearAccount'),
    reviewDescription: t('transaction.reviewNear'),
    reviewMismatchMessage: t('transaction.reviewMismatch', { network: 'NEAR' }),
    feeDecimals: 24,
    feeSymbol: 'NEAR',
    totalLabel: t('portfolio.total'),
    prepare: intent => nearWalletClient.prepareIncognitoDirectTransfer(intent),
    approve: (transactionId, payloadFingerprint) =>
      approveWalletTransfer(hostedSigning, () =>
        nearWalletClient.approveTransfer(transactionId, payloadFingerprint)
      ),
    reject: nearWalletClient.rejectTransfer,
    estimateFeeRaw: value =>
      value.graph.root.intent?.networkFee?.amountRaw ?? value.debit.maximumFeeRaw,
    registrationDepositRaw: nearTokenRegistrationDepositRaw,
    matchesReview: matchesNearReview,
    reviewSender: value => value.review.summary.fields.signerId,
    prepareError: (prepareFailure, networkName) => {
      const notice = describeNearSendPrepareError(prepareFailure, networkName)
      if (notice.kind === 'literal') return { message: notice.message }
      return { message: t(`send.${notice.messageKey}`) }
    },
    approvalError: getNearSendApprovalError,
    recipientSelection: {
      sendingAddress: peaAccountId,
      disablePrivateExecutionAddresses: true,
      recipientExecutionMode: 'main'
    },
    estimateNativeMaximum: ({ recipient }) =>
      estimateNearIncognitoDirectMaximum({
        assetId: asset.asset.id,
        recipient,
        availableRaw: asset.balance.availableRaw
      })
  })
  const networkIcon = resolveChainIconAlias(
    chain.chain.family,
    chain.chain.displayName,
    chain.chain.id
  )

  return (
    <SendTransferView
      state={state}
      routeInfo={{ time: estimateNearSendTime() }}
      networkSelection={{
        trigger: {
          icon: networkIcon
        }
      }}
    />
  )
}

import { useTranslation } from '@/i18n'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import { getChainAdapter, requireAccountTransfer } from '@/services/chains'
import { usesWalletSigning } from '@/services/hardware/wallet-signing'
import { formatPortfolioNetworkName } from '@/services/portfolio/portfolio-format'
import { matchesSolanaReview } from '@/services/send/send-transfer-model'
import {
  getSolanaSendApprovalError,
  getSolanaSendPrepareError
} from '@/services/send/solana-send-validation'
import { ConfiguredSendTransfer } from '../transaction/ConfiguredSendTransfer'
import {
  destinationNetworks,
  type RegisteredNetworkSendFormProps
} from '../transaction/network-send-form-shared'

const solanaAdapter = getChainAdapter('solana')

export function SolanaNetworkSendForm({ flow, selection, active }: RegisteredNetworkSendFormProps) {
  const { t } = useTranslation()
  const { activeAccount } = useActiveAccountNetworks()
  const hostedSigning = usesWalletSigning(activeAccount?.walletSource)
  const initialRecipient = flow.returnDraft?.recipient ?? flow.publicPrivateDraft?.recipient
  const initialAmount = flow.returnDraft?.amount ?? flow.publicPrivateDraft?.amount
  const transaction = () =>
    requireAccountTransfer('solana', selection.chain.chain.id, activeAccount)

  return (
    <ConfiguredSendTransfer
      key="solana"
      shareForm={active}
      destinationNetworks={destinationNetworks(flow, selection)}
      onSelectDestinationNetwork={flow.selectDestinationNetwork}
      config={{
        family: 'solana',
        nativeChain: 'solana',
        allowMaximumFallback: true,
        selection,
        initialRecipient,
        initialAmount,
        onSubmitted: value => flow.setSubmission({ family: 'solana', value }),
        parseRecipient: value =>
          solanaAdapter.address.validateAddress(value, selection.chain.chain),
        recipientPlaceholder: t('onboarding.networkAddress', {
          network: formatPortfolioNetworkName(selection.chain)
        }),
        invalidRecipientMessage: t('send.validAddress', { network: 'Solana' }),
        reviewDescription: t('transaction.reviewSolana'),
        reviewMismatchMessage: t('transaction.reviewMismatch', { network: 'Solana' }),
        feeDecimals: 9,
        feeSymbol: 'SOL',
        totalLabel: t('portfolio.total'),
        transaction,
        hostedSigning,
        reject: solanaAdapter.transaction.reject,
        estimateFee: intent => transaction().estimateFee(intent),
        matchesReview: matchesSolanaReview,
        reviewFee: solanaAdapter.transaction.reviewFee,
        reviewSender: value => value.review.summary.fields.feePayer,
        prepareError: getSolanaSendPrepareError,
        approvalError: getSolanaSendApprovalError
      }}
    />
  )
}

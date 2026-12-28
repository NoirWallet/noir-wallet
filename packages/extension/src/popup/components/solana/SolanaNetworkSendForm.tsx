import { addressAdapters } from '@/core/chains/registry/addresses'
import { useTranslation } from '@/i18n'
import { useActiveAccountNetworks } from '@/popup/hooks/useActiveAccountNetworks'
import type { SolanaTransferSubmission } from '@/services/chains/solana/solana-wallet-client'
import { transferAdapters } from '@/services/chains/transfer-adapters'
import { approveWalletTransfer, usesWalletSigning } from '@/services/hardware/wallet-signing'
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

export function SolanaNetworkSendForm({ flow, selection, active }: RegisteredNetworkSendFormProps) {
  const { t } = useTranslation()
  const { activeAccount } = useActiveAccountNetworks()
  const hostedSigning = usesWalletSigning(activeAccount?.walletSource)
  const initialRecipient = flow.returnDraft?.recipient ?? flow.publicPrivateDraft?.recipient
  const initialAmount = flow.returnDraft?.amount ?? flow.publicPrivateDraft?.amount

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
        onSubmitted: (value: SolanaTransferSubmission) =>
          flow.setSubmission({ family: 'solana', value }),
        parseRecipient: value =>
          addressAdapters.solana.validateAddress(value, selection.chain.chain),
        recipientPlaceholder: t('onboarding.networkAddress', {
          network: formatPortfolioNetworkName(selection.chain)
        }),
        invalidRecipientMessage: t('send.validAddress', { network: 'Solana' }),
        reviewDescription: t('transaction.reviewSolana'),
        reviewMismatchMessage: t('transaction.reviewMismatch', { network: 'Solana' }),
        feeDecimals: 9,
        feeSymbol: 'SOL',
        totalLabel: t('portfolio.total'),
        prepare: transferAdapters.solana.buildTransaction,
        approve: review =>
          approveWalletTransfer(hostedSigning, () =>
            transferAdapters.solana.sendTransaction(review)
          ),
        reject: transferAdapters.solana.reject,
        estimateFee: intent =>
          transferAdapters.solana.estimateFee(intent, selection.chain.chain.id),
        matchesReview: matchesSolanaReview,
        reviewFee: transferAdapters.solana.reviewFee,
        reviewSender: value => value.review.summary.fields.feePayer,
        prepareError: getSolanaSendPrepareError,
        approvalError: getSolanaSendApprovalError
      }}
    />
  )
}

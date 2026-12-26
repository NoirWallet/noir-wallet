import { Navigate } from 'react-router-dom'
import { usePublicPrivacySend } from '@/popup/pages/send/hooks/use-public-privacy-send'
import { PublicPrivacySendShell } from '@/popup/pages/send/components/public-privacy-send-shell'
import { useLockedQuoteApproval } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-approval'

export function PublicPrivacySendPage() {
  const send = usePublicPrivacySend()
  const approval = useLockedQuoteApproval(send.flow, { purpose: 'public-private-send' })

  if (send.waitingForResumeRewrite) return null
  if (send.invalidRoute) return <Navigate to="/send" replace />

  return (
    <PublicPrivacySendShell
      send={send}
      onBack={send.returnToSend}
      onReview={() => {
        void send.flow.review(
          send.formFeeEdit
            ? { feeTier: send.feeTier, feeEdit: send.formFeeEdit }
            : { feeTier: send.feeTier }
        )
      }}
      onConfirm={() => {
        void send.flow.confirm()
      }}
      onContinueApproval={() => {
        void approval.continueAfterApproval()
      }}
      onAmountChange={value => send.flow.swap.updateAmountIn(value)}
      onMaxClick={() => send.flow.maximum.selectMaximum()}
      onRecipientChange={value => send.flow.swap.setRecipientAddress(value)}
      quoteExpired={send.flow.quoteExpired}
      quoteAccepted={send.flow.quoteAccepted}
      quoteAcceptanceLabel={send.flow.quoteAcceptanceLabel}
      quoteChanges={send.flow.quoteChanges}
      onAccept={send.flow.acceptQuote}
    />
  )
}

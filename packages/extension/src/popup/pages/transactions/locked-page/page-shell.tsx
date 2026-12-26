import { LockedQuoteShell } from '@/popup/pages/transactions/locked-page/components/shell'
import type { useLockedQuoteApproval } from '@/popup/pages/transactions/locked-page/hooks/use-locked-quote-approval'
import type { useIncognitoTransfer } from './hooks/use-incognito-transfer'

export function PageShell({
  transfer,
  approval,
  onBack
}: {
  readonly transfer: ReturnType<typeof useIncognitoTransfer>
  readonly approval: ReturnType<typeof useLockedQuoteApproval>
  readonly onBack: () => void
}) {
  return (
    <LockedQuoteShell
      title={transfer.title}
      customRecipient={transfer.customRecipient}
      onBack={onBack}
      onReview={() => {
        void transfer.flow.review()
      }}
      onConfirm={() => {
        void transfer.flow.confirm()
      }}
      onContinueApproval={() => {
        void approval.continueAfterApproval()
      }}
      onAmountChange={value => transfer.flow.swap.updateAmountIn(value)}
      onMaxClick={() => transfer.flow.maximum.selectMaximum()}
      onRecipientChange={value => transfer.flow.swap.setRecipientAddress(value)}
      quoteExpired={transfer.flow.quoteExpired}
      quoteAccepted={transfer.flow.quoteAccepted}
      quoteAcceptanceLabel={transfer.flow.quoteAcceptanceLabel}
      quoteChanges={transfer.flow.quoteChanges}
      onAccept={transfer.flow.acceptQuote}
    />
  )
}

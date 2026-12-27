import { StandardTransactionResult } from '@/popup/components/transaction/StandardTransactionResult'
import type { TransactionStep } from '@/core/transactions/transaction-step'
import { finishExtensionPrompt } from '@/services/dapp/extension-prompt-surface'

export function ZcashResult({
  step,
  amount,
  toAddress,
  txHash,
  error,
  showTo,
  onClear
}: {
  readonly step: TransactionStep
  readonly amount: string
  readonly toAddress?: string
  readonly txHash?: string
  readonly error?: string | null
  readonly showTo?: boolean
  readonly onClear: () => void
}) {
  return (
    <div className="page-container">
      <StandardTransactionResult
        step={step}
        amount={amount}
        toAddress={toAddress}
        txHash={txHash}
        error={error}
        showTo={showTo}
        onDone={() => {
          onClear()
          finishExtensionPrompt()
        }}
        onCancel={() => {
          onClear()
          finishExtensionPrompt()
        }}
      />
    </div>
  )
}

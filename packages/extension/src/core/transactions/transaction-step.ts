export type TransactionStep = 'idle' | 'pending' | 'submitted' | 'confirming' | 'success' | 'failed'

export function canTransitionTransactionStep(
  current: TransactionStep,
  next: TransactionStep
): boolean {
  if ((current === 'success' || current === 'failed') && next !== current) return false
  if ((current === 'submitted' || current === 'confirming') && next === 'pending') return false
  return current !== 'confirming' || next !== 'submitted'
}

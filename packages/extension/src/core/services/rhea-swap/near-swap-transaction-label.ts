import type { NearTransactionSummary } from '@/core/keyring/domain'

/** A label for the signed transaction, not for each action within it. */
export function getNearSwapTransactionLabel(summary: NearTransactionSummary): string {
  const actions = Array.isArray(summary.fields.actions) ? summary.fields.actions : []
  const methods = actions
    .filter(action => action.kind === 'function-call')
    .map(action => action.methodName)
  if (methods.includes('ft_transfer_call')) return 'Swap token deposit'
  if (methods.includes('ft_transfer')) return 'Token transfer'
  if (methods.includes('near_withdraw')) return 'Unwrap NEAR'
  if (methods.includes('near_deposit')) return 'Wrap NEAR'
  if (methods.includes('storage_deposit')) return 'Register token storage'
  if (actions.length > 0 && actions.every(action => action.kind === 'transfer')) {
    return 'NEAR transfer'
  }
  return 'NEAR contract transaction'
}

// Chrome does not provide MessageSender.documentId for every extension popup.
const pageId = crypto.randomUUID()
export class WithdrawalCommandError extends Error {
  constructor(
    message: string,
    readonly retryable: boolean
  ) {
    super(message)
  }
}
export async function sendWithdrawalCommand(
  action: 'prepare' | 'recover' | 'confirm' | 'cancel' | 'dismiss',
  fields: Record<string, unknown>
) {
  let response: unknown
  try {
    response = await chrome.runtime.sendMessage({
      type: 'GAS_STATION_WITHDRAWAL',
      pageId,
      action,
      ...fields
    })
  } catch {
    throw new WithdrawalCommandError('Withdrawal result unknown. Retry the same withdrawal.', true)
  }
  if (!response || typeof response !== 'object' || !('result' in response))
    throw new WithdrawalCommandError(
      response &&
        typeof response === 'object' &&
        'error' in response &&
        typeof response.error === 'string'
        ? response.error
        : 'Withdrawal unavailable',
      (!!response &&
        typeof response === 'object' &&
        'retryable' in response &&
        response.retryable === true) ||
        !response
    )
  return response.result
}

export function dismissRecoveredSubmission(recovered: unknown) {
  if (!recovered || typeof recovered !== 'object' || !('submission' in recovered)) return false
  const recoveryId =
    'recoveryId' in recovered && typeof recovered.recoveryId === 'string'
      ? recovered.recoveryId
      : null
  if (recoveryId) void sendWithdrawalCommand('dismiss', { id: recoveryId }).catch(() => {})
  return true
}

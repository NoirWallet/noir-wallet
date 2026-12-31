import { WithdrawalCommandError } from './errors'

// Chrome does not provide MessageSender.documentId for every extension popup.
const pageId = crypto.randomUUID()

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
    throw new WithdrawalCommandError('gasStation.withdrawalUnknown', true)
  }
  if (!response || typeof response !== 'object' || !('result' in response))
    throw new WithdrawalCommandError(
      response &&
        typeof response === 'object' &&
        'error' in response &&
        typeof response.error === 'string'
        ? response.error
        : 'gasStation.withdrawalUnavailable',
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

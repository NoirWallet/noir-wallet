import { getResponseErrorMessage } from '@/lib/errors'

/** Sends what the user confirmed in an approval window; the answer is the Background's `data`. */
export async function submitApprovalWindow(requestId: string, payload: unknown): Promise<unknown> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'DAPP_APPROVAL_SUBMIT',
    requestId,
    payload
  })
  if (typeof response !== 'object' || response === null || !('data' in response)) {
    throw new Error(
      getResponseErrorMessage(response) ?? 'Noir Wallet could not finish the request.'
    )
  }
  return response.data
}

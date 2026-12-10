import { getResponseErrorMessage } from '@/lib/errors'
import type { Transaction } from '@/types/wallet'
import type { ShieldProviderId, ShieldSubmitResult } from './types'

export interface PreparedZcashShield {
  readonly reviewId: string
  readonly payloadFingerprint: string
  readonly transaction: Transaction
}

function failed(response: unknown, fallback: string): Error {
  return new Error(getResponseErrorMessage(response) ?? fallback)
}

export async function prepareZcashShield(
  params: Readonly<Record<string, unknown>>
): Promise<PreparedZcashShield> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'SHIELD_EXTENSION',
    provider: 'zcash-shield',
    method: 'prepare',
    params
  })
  const result =
    typeof response === 'object' &&
    response !== null &&
    'success' in response &&
    response.success === true &&
    'result' in response &&
    typeof response.result === 'object' &&
    response.result !== null
      ? (response.result as Partial<PreparedZcashShield>)
      : null
  if (!result?.transaction || !result.reviewId || !result.payloadFingerprint) {
    throw failed(response, 'Failed to add transaction')
  }
  return {
    reviewId: result.reviewId,
    payloadFingerprint: result.payloadFingerprint,
    transaction: result.transaction
  }
}

export function confirmShield(input: {
  readonly provider: ShieldProviderId
  readonly reviewId: string
  readonly payloadFingerprint: string
}): Promise<ShieldSubmitResult> {
  return chrome.runtime.sendMessage({
    type: 'SHIELD_CONFIRM',
    provider: input.provider,
    reviewId: input.reviewId,
    payloadFingerprint: input.payloadFingerprint
  })
}

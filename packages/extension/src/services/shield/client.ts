import { request } from '@/lib/runtime-request'
import { isRuntimeReply } from '@/background/runtime/response'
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
  const response: unknown = await request({
    type: 'shield/funding',
    action: 'extension',
    provider: 'zcash-shield',
    method: 'prepare',
    params
  })
  const result =
    isRuntimeReply(response) &&
    response.ok &&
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
  return request({
    type: 'shield/account',
    action: 'confirm',
    provider: input.provider,
    reviewId: input.reviewId,
    payloadFingerprint: input.payloadFingerprint
  })
}

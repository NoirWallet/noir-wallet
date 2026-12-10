import { isRecord, oneClickUrl, requestJson, requiredString } from './api'
import type { ConfidentialFundingContext } from './types'
import type { ConfidentialSignedPayload } from '@/core/transactions/confidential-funding'

export async function generateIntent(
  context: ConfidentialFundingContext,
  input: {
    readonly signerId: string
    readonly depositAddress: string
    readonly standard?: 'erc191' | 'nep413'
  }
): Promise<Readonly<{ intent: unknown; correlationId: string }>> {
  const value = await requestJson(oneClickUrl(context, '/generate-intent'), {
    method: 'POST',
    json: {
      type: 'swap_transfer',
      standard: input.standard ?? 'erc191',
      signerId: input.signerId,
      depositAddress: input.depositAddress
    }
  })
  if (!isRecord(value) || !value.intent) throw new Error('Generated confidential intent is invalid')
  return Object.freeze({
    intent: value.intent,
    correlationId: requiredString(value, 'correlationId', 'Confidential correlation ID')
  })
}

export async function submitIntent(
  context: ConfidentialFundingContext,
  signedData: ConfidentialSignedPayload,
  accessToken: string
): Promise<Readonly<{ intentHash: string; correlationId: string }>> {
  const value = await requestJson(
    oneClickUrl(context, '/submit-intent'),
    {
      method: 'POST',
      json: { type: 'swap_transfer', signedData }
    },
    accessToken
  )
  if (!isRecord(value)) throw new Error('Submitted confidential intent response is invalid')
  return Object.freeze({
    intentHash: requiredString(value, 'intentHash', 'Confidential intent hash'),
    correlationId: requiredString(value, 'correlationId', 'Confidential correlation ID')
  })
}

import { readRheaDestinationHash } from '@/core/transactions/rhea-swap/rhea-order-status'
import { isRecord, optionalRaw, optionalString, requestJson, requiredString } from './api'
import type { ConfidentialFundingContext, ConfidentialStatus } from './types'

export async function getStatus(
  context: ConfidentialFundingContext,
  depositAddress: string,
  chainId: string
): Promise<ConfidentialStatus> {
  if (!context.rheaAccessToken) {
    throw new Error('RHEA Swap is unavailable')
  }
  // EVM order-status keeps its numeric chain id. NEAR references and the RHEA
  // catalog id 900001 are not sent on router=nearintents.
  if (chainId.length > 128) throw new Error('Confidential status chain is invalid')
  const query = new URLSearchParams({
    orderId: depositAddress,
    router: 'nearintents'
  })
  if (/^[1-9][0-9]*$/.test(chainId) && chainId !== '900001') query.set('chainId', chainId)
  const value = await requestJson(
    `${context.config.rheaSwapApiUrl}/api/swap/order-status?${query.toString()}`,
    {},
    context.rheaAccessToken
  )
  if (!isRecord(value)) throw new Error('RHEA confidential status response is invalid')
  const details = isRecord(value.swapDetails) ? value.swapDetails : {}
  const transactionHash = readRheaDestinationHash(value)
  const quoteResponse = isRecord(value.quoteResponse) ? value.quoteResponse : {}
  const statusQuote = isRecord(quoteResponse.quote) ? quoteResponse.quote : {}
  const settledAmountOutRaw = optionalRaw(details.amountOut)
  const errorStatus = optionalString(details, 'refundReason')
  const amountOutRaw =
    settledAmountOutRaw ??
    optionalRaw(details.depositedAmount) ??
    optionalRaw(statusQuote.amountOut)
  return Object.freeze({
    status: requiredString(value, 'status', 'Confidential status'),
    ...(transactionHash ? { transactionHash } : {}),
    ...(amountOutRaw ? { amountOutRaw } : {}),
    ...(settledAmountOutRaw ? { settledAmountOutRaw } : {}),
    ...(errorStatus ? { errorStatus } : {})
  })
}

import { isAddress } from 'viem'
import { parseOneClickDepositMemo } from '@/core/transactions/domain/one-click-order'
import { readRheaDestinationHash } from '@/core/transactions/rhea-swap/rhea-order-status'
import { optionalRaw, optionalString, requiredString } from '../confidential/api'
import type { ConfidentialStatus } from '../types'
import { isOneClickResponseRecord } from './response-fields'

export function optionalDepositMemo(record: Record<string, unknown>): string | undefined {
  const value = record.depositMemo ?? record.memo
  if (value === undefined || value === null) return undefined
  const memo = parseOneClickDepositMemo(value, 'Confidential deposit memo')
  if (
    record.depositMemo !== undefined &&
    record.memo !== undefined &&
    record.depositMemo !== record.memo
  ) {
    throw new Error('Confidential deposit memo is ambiguous')
  }
  return memo
}

export function parseConfidentialOneClickStatus(
  value: unknown,
  depositAddress: string,
  depositMemo?: string
): ConfidentialStatus {
  if (!isOneClickResponseRecord(value)) throw new Error('Shield swap status response is invalid')
  const quoteResponse = isOneClickResponseRecord(value.quoteResponse) ? value.quoteResponse : {}
  const statusQuote = isOneClickResponseRecord(quoteResponse.quote) ? quoteResponse.quote : {}
  const echoedAddress = optionalString(statusQuote, 'depositAddress')
  if (
    echoedAddress &&
    (isAddress(depositAddress)
      ? echoedAddress.toLowerCase() !== depositAddress.toLowerCase()
      : echoedAddress !== depositAddress)
  ) {
    throw new Error('Shield swap status does not match its quote')
  }
  const echoedMemo = optionalDepositMemo(statusQuote)
  if (echoedMemo !== undefined && echoedMemo !== depositMemo) {
    throw new Error('Shield swap status memo does not match its quote')
  }
  const details = isOneClickResponseRecord(value.swapDetails) ? value.swapDetails : {}
  const settledAmountOutRaw = optionalRaw(details.amountOut)
  const depositedAmountRaw = optionalRaw(details.depositedAmount)
  const errorStatus = optionalString(details, 'refundReason')
  const transactionHash = readRheaDestinationHash(value)
  return Object.freeze({
    status: requiredString(value, 'status', 'Shield swap status'),
    ...(transactionHash ? { transactionHash } : {}),
    ...(settledAmountOutRaw ? { amountOutRaw: settledAmountOutRaw, settledAmountOutRaw } : {}),
    ...(depositedAmountRaw ? { depositedAmountRaw } : {}),
    ...(errorStatus ? { errorStatus } : {})
  })
}

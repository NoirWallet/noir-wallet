import type { ConfidentialWithdrawRequest } from '@/core/transactions/confidential-funding'
import {
  isRecord,
  optionalRaw,
  optionalString,
  requestJson,
  requiredString,
  swapUrl,
  requireSwapToken
} from './api'
import type { ConfidentialFundingContext, ConfidentialPrivateOrder } from './types'

function optionalTimestamp(value: unknown, label: string): number | undefined {
  if (value === undefined || value === null || value === 0) return undefined
  if (!Number.isSafeInteger(value) || (value as number) < 0) throw new Error(`${label} is invalid`)
  return value as number
}

function positiveRawOrEmpty(value: unknown, label: string, required: boolean): string {
  if (required) return requiredPositive(value, label)
  return optionalRaw(value) ?? ''
}

function requiredPositive(value: unknown, label: string): string {
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) {
    throw new Error(`${label} is invalid`)
  }
  return value
}

function parsePrivateOrder(value: unknown): ConfidentialPrivateOrder {
  if (!isRecord(value)) throw new Error('Private order response is invalid')
  const order = isRecord(value.order) ? value.order : value
  const transactions = value.transactions ?? order.transactions
  if (!Array.isArray(transactions)) throw new Error('Private order transactions are invalid')
  const rows = transactions.map(item => {
    if (!isRecord(item)) throw new Error('Private withdrawal row is invalid')
    const transactionType = requiredString(
      item,
      'transaction_type',
      'Private transaction type'
    ).toUpperCase()
    if (transactionType !== 'WITHDRAW' && transactionType !== 'DEPOSIT') {
      throw new Error('Private transaction type is invalid')
    }
    const withdraw = transactionType === 'WITHDRAW'
    const sequence = item.sequence
    if (
      (withdraw || (sequence !== undefined && sequence !== null)) &&
      (!Number.isSafeInteger(sequence) || (sequence as number) < 0)
    ) {
      throw new Error('Private withdrawal sequence is invalid')
    }
    const executionType = optionalString(item, 'execution_type')
    const scheduledAt = optionalTimestamp(item.scheduled_at, 'Private withdrawal schedule')
    const deadline = optionalTimestamp(item.payload_deadline, 'Private withdrawal deadline')
    const errorStatus = optionalString(item, 'error_status')
    const intentHash = optionalString(item, 'intent_hash')
    const transactionHash = optionalString(item, 'chain_tx_hash')
    return Object.freeze({
      ...(sequence !== undefined && sequence !== null ? { sequence: sequence as number } : {}),
      transactionType,
      ...(executionType ? { executionType } : {}),
      amount: withdraw
        ? requiredPositive(item.amount, 'Private withdrawal amount')
        : positiveRawOrEmpty(item.amount, 'Private withdrawal amount', false),
      depositAddress: withdraw
        ? requiredString(item, 'deposit_address', 'Private withdrawal deposit address')
        : (optionalString(item, 'deposit_address') ?? ''),
      destinationAddress: withdraw
        ? requiredString(item, 'destination_address', 'Private withdrawal destination')
        : (optionalString(item, 'destination_address') ?? ''),
      destinationChain: withdraw
        ? requiredString(item, 'destination_chain', 'Private withdrawal chain')
        : (optionalString(item, 'destination_chain') ?? ''),
      token: withdraw
        ? requiredString(item, 'token', 'Private withdrawal token')
        : (optionalString(item, 'token') ?? ''),
      status: withdraw
        ? requiredString(item, 'status', 'Private withdrawal status')
        : (optionalString(item, 'status') ?? ''),
      ...(scheduledAt !== undefined ? { scheduledAt } : {}),
      ...(deadline !== undefined ? { deadline } : {}),
      ...(errorStatus ? { errorStatus } : {}),
      ...(intentHash ? { intentHash } : {}),
      ...(transactionHash ? { transactionHash } : {})
    })
  })
  const sequenced = rows.filter(row => row.sequence !== undefined)
  if (
    new Set(sequenced.map(row => `${row.transactionType}:${row.sequence}`)).size !==
    sequenced.length
  ) {
    throw new Error('Private withdrawal sequences are duplicated')
  }
  const mode = optionalString(order, 'mode')
  const fromAmount = optionalRaw(order.from_amount)
  const fromChain = optionalString(order, 'from_chain')
  const fromToken = optionalString(order, 'from_token')
  return Object.freeze({
    orderId: requiredString(order, 'order_id', 'Private order ID'),
    signerId: requiredString(order, 'signer_id', 'Private order signer'),
    status: requiredString(order, 'status', 'Private order status'),
    ...(mode ? { mode } : {}),
    ...(fromAmount ? { fromAmount } : {}),
    ...(fromChain ? { fromChain } : {}),
    ...(fromToken ? { fromToken } : {}),
    transactions: Object.freeze(
      rows.sort(
        (left, right) =>
          (left.sequence ?? Number.MAX_SAFE_INTEGER) - (right.sequence ?? Number.MAX_SAFE_INTEGER)
      )
    )
  })
}

function parsePrivateOrders(value: unknown): readonly ConfidentialPrivateOrder[] {
  if (!Array.isArray(value)) throw new Error('Private order list is invalid')
  return Object.freeze(value.map(parsePrivateOrder))
}

export async function submitWithdraws(
  context: ConfidentialFundingContext,
  request: ConfidentialWithdrawRequest,
  signerChainFamily: 'evm' | 'near' = 'evm'
): Promise<Readonly<{ orderId: string }>> {
  if (request.withdraws.length < 1 || request.withdraws.length > 5) {
    throw new Error('Confidential withdrawal count is invalid')
  }
  const value = await requestJson(
    swapUrl(context, '/v3/private/withdraws'),
    {
      method: 'POST',
      json: { ...request, signer_chain_family: signerChainFamily }
    },
    requireSwapToken(context)
  )
  if (!isRecord(value)) throw new Error('Submitted private order response is invalid')
  return Object.freeze({ orderId: requiredString(value, 'order_id', 'Private order ID') })
}

export async function getPrivateOrders(
  context: ConfidentialFundingContext,
  input: {
    readonly walletToken: string
    readonly signerId: string
    readonly limit?: number
    readonly offset?: number
  }
): Promise<Readonly<{ orders: readonly ConfidentialPrivateOrder[]; hasNextPage: boolean }>> {
  const limit = input.limit ?? 50
  const offset = input.offset ?? 0
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > 100 ||
    !Number.isInteger(offset) ||
    offset < 0
  ) {
    throw new Error('Private order pagination is invalid')
  }
  if (!input.walletToken.trim()) throw new Error('Wallet history authorization is missing')
  const query = new URLSearchParams({
    signer_id: input.signerId.trim(),
    limit: String(limit),
    offset: String(offset)
  })
  if (!query.get('signer_id')) throw new Error('Private order signer is missing')
  const value = await requestJson(swapUrl(context, `/v3/private/orders?${query}`), {
    headers: { Authentication: input.walletToken.trim() }
  })
  if (!isRecord(value) || typeof value.has_next_page !== 'boolean') {
    throw new Error('Private order page is invalid')
  }
  const orders = parsePrivateOrders(value.list)
  if (orders.some(order => order.signerId.toLowerCase() !== input.signerId.trim().toLowerCase())) {
    throw new Error('Private order signer does not match request')
  }
  return Object.freeze({ orders, hasNextPage: value.has_next_page })
}

export async function getPrivateOrderDetails(
  context: ConfidentialFundingContext,
  input: {
    readonly walletToken: string
    readonly orderIds: readonly string[]
  }
): Promise<readonly ConfidentialPrivateOrder[]> {
  if (
    input.orderIds.length < 1 ||
    input.orderIds.length > 10 ||
    input.orderIds.some(id => typeof id !== 'string' || !id.trim())
  ) {
    throw new Error('Private order IDs are invalid')
  }
  if (!input.walletToken.trim()) throw new Error('Wallet history authorization is missing')
  const value = await requestJson(swapUrl(context, '/v3/private/orders/details'), {
    method: 'POST',
    headers: { Authentication: input.walletToken.trim() },
    json: { order_ids: input.orderIds }
  })
  if (!isRecord(value)) throw new Error('Private order details are invalid')
  const orders = parsePrivateOrders(value.list)
  const requested = new Set(input.orderIds)
  if (orders.some(order => !requested.has(order.orderId))) {
    throw new Error('Private order details do not match request')
  }
  return orders
}

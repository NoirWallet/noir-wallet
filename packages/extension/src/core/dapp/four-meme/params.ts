import { ShieldProviderError } from '@/core/dapp/shield-provider'
import type { Network } from '@/types'
import { FOUR_MEME_BSC_ZEC, FOUR_MEME_CHAIN_ID } from '@/core/dapp/four-meme/origin'
export type FourMemeDirection = 'shield' | 'unshield'

const FOUR_MEME_TOKEN = `eip155:56/erc20:${FOUR_MEME_BSC_ZEC}`

export interface FourMemeScope {
  readonly network: Network
  readonly keyDomainId: string
  readonly accountId: string
}

export interface FourMemeParams {
  readonly chain: string
  readonly token: { readonly chainId: string; readonly assetId: string }
  readonly referenceId: string
}

function normalizeChain(value: unknown): string {
  if (value === 56 || value === '56' || value === 'eip155:56') return FOUR_MEME_CHAIN_ID
  throw new ShieldProviderError(-32602, 'Shield chain ID is invalid.')
}

export function parseFourMemeParams(value: unknown): FourMemeParams {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ShieldProviderError(-32602, 'four.meme parameters are invalid.')
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length !== 3 || !keys.every(key => ['chain', 'token', 'referenceId'].includes(key))) {
    throw new ShieldProviderError(-32602, 'four.meme parameters are invalid.')
  }
  const chain = normalizeChain(record.chain)
  if (typeof record.token !== 'object' || record.token === null || Array.isArray(record.token)) {
    throw new ShieldProviderError(-32602, 'Shield token is invalid.')
  }
  const token = record.token as Record<string, unknown>
  const tokenChain = normalizeChain(token.chainId)
  if (typeof token.assetId !== 'string') {
    throw new ShieldProviderError(-32602, 'Shield token is invalid.')
  }
  const assetId = token.assetId.toLowerCase()
  if (tokenChain !== chain || assetId !== FOUR_MEME_TOKEN) {
    throw new ShieldProviderError(-32602, 'Shield token is invalid.')
  }
  if (typeof record.referenceId !== 'string') {
    throw new ShieldProviderError(-32602, 'four.meme reference ID is invalid.')
  }
  const referenceId = record.referenceId.trim()
  if (referenceId.length === 0 || referenceId.length > 128) {
    throw new ShieldProviderError(-32602, 'four.meme reference ID is invalid.')
  }
  return Object.freeze({
    chain,
    token: Object.freeze({ chainId: tokenChain, assetId: FOUR_MEME_TOKEN }),
    referenceId
  })
}

function parseRequestId(value: unknown): string {
  if (typeof value !== 'string') {
    throw new ShieldProviderError(-32602, 'Shield request ID is invalid.')
  }
  const requestId = value.trim()
  if (requestId.length === 0 || requestId.length > 128 || requestId !== value) {
    throw new ShieldProviderError(-32602, 'Shield request ID is invalid.')
  }
  return requestId
}

export function parseFourMemeStatusParams(value: unknown): FourMemeParams & {
  readonly requestId?: string
} {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ShieldProviderError(-32602, 'four.meme parameters are invalid.')
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (
    !keys.every(key => ['chain', 'token', 'referenceId', 'requestId'].includes(key)) ||
    !['chain', 'token', 'referenceId'].every(key => keys.includes(key))
  ) {
    throw new ShieldProviderError(-32602, 'four.meme parameters are invalid.')
  }
  const params = parseFourMemeParams({
    chain: record.chain,
    token: record.token,
    referenceId: record.referenceId
  })
  if (!Object.prototype.hasOwnProperty.call(record, 'requestId')) return params
  return Object.freeze({ ...params, requestId: parseRequestId(record.requestId) })
}

function readAmount(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value !== value.trim() ||
    value.length > 128
  ) {
    throw new ShieldProviderError(-32602, 'Shield amount is invalid.')
  }
  return value
}

export function readFourMemeExecution(
  params: unknown,
  direction: FourMemeDirection
): {
  amount: string
  params: FourMemeParams
  requestId: string
  quoteId?: string
} {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    throw new ShieldProviderError(-32602, 'Shield request params must be an object.')
  }
  const record = params as Record<string, unknown>
  const scopeKey = direction === 'unshield' ? 'unshield' : 'fourMeme'
  const forbidden = direction === 'unshield' ? 'fourMeme' : 'unshield'
  const keys = Object.keys(record)
  const required = ['layer', 'amount', scopeKey, 'requestId']
  const allowed = [...required, 'quoteId']
  if (
    record.layer !== 'near-confidential' ||
    Object.prototype.hasOwnProperty.call(record, forbidden) ||
    Object.prototype.hasOwnProperty.call(record, 'source') ||
    Object.prototype.hasOwnProperty.call(record, 'destination') ||
    Object.prototype.hasOwnProperty.call(record, 'build') ||
    Object.prototype.hasOwnProperty.call(record, 'review') ||
    required.some(key => !keys.includes(key)) ||
    keys.some(key => !allowed.includes(key))
  ) {
    throw new ShieldProviderError(
      -32602,
      direction === 'unshield' ? 'Shield transfer is invalid.' : 'Shield receive is invalid.'
    )
  }
  let quoteId: string | undefined
  if (Object.prototype.hasOwnProperty.call(record, 'quoteId')) {
    if (
      typeof record.quoteId !== 'string' ||
      record.quoteId.length === 0 ||
      record.quoteId.length > 128
    ) {
      throw new ShieldProviderError(-32602, 'Shield quote ID is invalid.')
    }
    quoteId = record.quoteId
  }
  return {
    amount: readAmount(record.amount),
    params: parseFourMemeParams(record[scopeKey]),
    requestId: parseRequestId(record.requestId),
    ...(quoteId ? { quoteId } : {})
  }
}

export function readFourMemeQuote(params: unknown): {
  amount: string
  direction: FourMemeDirection
  params: FourMemeParams
} {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    throw new ShieldProviderError(-32602, 'Shield four.meme quote parameters are invalid.')
  }
  const record = params as Record<string, unknown>
  const hasFourMeme = Object.prototype.hasOwnProperty.call(record, 'fourMeme')
  const hasUnshield = Object.prototype.hasOwnProperty.call(record, 'unshield')
  if (hasFourMeme === hasUnshield) {
    throw new ShieldProviderError(-32602, 'Shield four.meme quote parameters are invalid.')
  }
  const scopeKey = hasUnshield ? 'unshield' : 'fourMeme'
  const keys = Object.keys(record)
  const allowed = ['layer', 'amount', scopeKey, 'swapType']
  if (
    record.layer !== 'omni-trade' ||
    keys.some(key => !allowed.includes(key)) ||
    !['layer', 'amount', scopeKey].every(key => keys.includes(key))
  ) {
    throw new ShieldProviderError(-32602, 'Shield four.meme quote parameters are invalid.')
  }
  if (Object.prototype.hasOwnProperty.call(record, 'swapType')) {
    const swapType = record.swapType
    if (swapType !== 'EXACT_INPUT' && swapType !== 'EXACT_OUTPUT' && swapType !== 'FLEX_INPUT') {
      throw new ShieldProviderError(-32602, 'Shield swap type is invalid.')
    }
  }
  return {
    amount: readAmount(record.amount),
    direction: hasUnshield ? 'unshield' : 'shield',
    params: parseFourMemeParams(record[scopeKey])
  }
}

export function readFourMemeMcaSetupQuote(params: unknown): {
  amount: string
  direction: FourMemeDirection
  params: FourMemeParams
  dry: boolean
  paymentAmount: string
  refundTo: string
  customRecipientMsg: string
} {
  const scoped = readFourMemeScopeParams(params)
  const scopeKey = scoped.direction === 'unshield' ? 'unshield' : 'fourMeme'
  requireExactKeys(scoped.record, [
    'layer',
    'amount',
    scopeKey,
    'dry',
    'paymentAmount',
    'refundTo',
    'customRecipientMsg'
  ])
  if (scoped.record.layer !== 'near-confidential' || typeof scoped.record.dry !== 'boolean') {
    throw new ShieldProviderError(-32602, 'MCA setup quote is invalid.')
  }
  if (
    typeof scoped.record.paymentAmount !== 'string' ||
    !/^[1-9][0-9]*$/.test(scoped.record.paymentAmount)
  ) {
    throw new ShieldProviderError(-32602, 'MCA setup quote is invalid.')
  }
  if (
    typeof scoped.record.customRecipientMsg !== 'string' ||
    scoped.record.customRecipientMsg.length === 0 ||
    scoped.record.customRecipientMsg.length > 16_384
  ) {
    throw new ShieldProviderError(-32602, 'MCA setup quote is invalid.')
  }
  return {
    amount: readAmount(scoped.record.amount),
    direction: scoped.direction,
    params: scoped.params,
    dry: scoped.record.dry,
    paymentAmount: scoped.record.paymentAmount,
    refundTo: readEvmAddress(scoped.record.refundTo, 'MCA setup payer address is invalid.'),
    customRecipientMsg: scoped.record.customRecipientMsg
  }
}

export function readFourMemeMcaSetupStatus(params: unknown): {
  direction: FourMemeDirection
  params: FourMemeParams
  depositAddress: string
} {
  const scoped = readFourMemeScopeParams(params)
  const scopeKey = scoped.direction === 'unshield' ? 'unshield' : 'fourMeme'
  requireExactKeys(scoped.record, [scopeKey, 'depositAddress'])
  return {
    direction: scoped.direction,
    params: scoped.params,
    depositAddress: readEvmAddress(
      scoped.record.depositAddress,
      'MCA setup deposit address is invalid.'
    )
  }
}

export function isFourMemeQueryMethod(method: string): boolean {
  return (
    method === 'shield_getReceivingAddress' ||
    method === 'shield_getBalance' ||
    method === 'shield_getShieldStatus' ||
    method === 'shield_getFourMemePayer' ||
    method === 'shield_getFourMemeMcaFunding'
  )
}

export function isFourMemeMcaMethod(method: string): boolean {
  return (
    method === 'shield_approveFourMeme' ||
    method === 'shield_signFourMemeMessage' ||
    method === 'shield_executeFourMemeMcaFunding' ||
    method === 'shield_setFourMemeStatus' ||
    method === 'shield_quoteFourMemeMcaSetup' ||
    method === 'shield_getFourMemeMcaSetupStatus'
  )
}

export function hasFourMemeQuoteScope(method: string, params: unknown): boolean {
  if (
    method !== 'shield_getQuote' ||
    typeof params !== 'object' ||
    params === null ||
    Array.isArray(params)
  ) {
    return false
  }
  const record = params as Record<string, unknown>
  return (
    Object.prototype.hasOwnProperty.call(record, 'fourMeme') ||
    Object.prototype.hasOwnProperty.call(record, 'unshield')
  )
}

function readFourMemeScopeParams(params: unknown): {
  direction: FourMemeDirection
  params: FourMemeParams
  record: Record<string, unknown>
} {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    throw new ShieldProviderError(-32602, 'four.meme parameters are invalid.')
  }
  const record = params as Record<string, unknown>
  const hasFourMeme = Object.prototype.hasOwnProperty.call(record, 'fourMeme')
  const hasUnshield = Object.prototype.hasOwnProperty.call(record, 'unshield')
  if (hasFourMeme === hasUnshield) {
    throw new ShieldProviderError(-32602, 'four.meme parameters are invalid.')
  }
  return {
    direction: hasUnshield ? 'unshield' : 'shield',
    params: parseFourMemeParams(hasUnshield ? record.unshield : record.fourMeme),
    record
  }
}

function requireExactKeys(record: Record<string, unknown>, allowed: readonly string[]): void {
  const keys = Object.keys(record)
  if (keys.length !== allowed.length || keys.some(key => !allowed.includes(key))) {
    throw new ShieldProviderError(-32602, 'four.meme parameters are invalid.')
  }
}

export function readFourMemeApprove(params: unknown): {
  amount: string
  direction: FourMemeDirection
  params: FourMemeParams
  quoteId: string
  review: unknown
} {
  const scoped = readFourMemeScopeParams(params)
  const scopeKey = scoped.direction === 'unshield' ? 'unshield' : 'fourMeme'
  requireExactKeys(scoped.record, ['layer', 'amount', scopeKey, 'quoteId', 'review'])
  if (scoped.record.layer !== 'near-confidential') {
    throw new ShieldProviderError(-32602, 'Shield receive is invalid.')
  }
  if (
    typeof scoped.record.quoteId !== 'string' ||
    scoped.record.quoteId.length === 0 ||
    scoped.record.quoteId.length > 128
  ) {
    throw new ShieldProviderError(-32602, 'Shield quote ID is invalid.')
  }
  return {
    amount: readAmount(scoped.record.amount),
    direction: scoped.direction,
    params: scoped.params,
    quoteId: scoped.record.quoteId,
    review: scoped.record.review
  }
}

export function readFourMemeSignMessage(params: unknown): {
  amount: string
  direction: FourMemeDirection
  params: FourMemeParams
  message: string
} {
  const scoped = readFourMemeScopeParams(params)
  const scopeKey = scoped.direction === 'unshield' ? 'unshield' : 'fourMeme'
  requireExactKeys(scoped.record, ['layer', 'amount', scopeKey, 'message'])
  if (scoped.record.layer !== 'near-confidential') {
    throw new ShieldProviderError(-32602, 'Shield receive is invalid.')
  }
  if (
    typeof scoped.record.message !== 'string' ||
    scoped.record.message.length === 0 ||
    scoped.record.message.length > 16_384
  ) {
    throw new ShieldProviderError(-32602, 'Shield signing message is invalid.')
  }
  return {
    amount: readAmount(scoped.record.amount),
    direction: scoped.direction,
    params: scoped.params,
    message: scoped.record.message
  }
}

function readEvmAddress(value: unknown, message: string): string {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(value)) {
    throw new ShieldProviderError(-32602, message)
  }
  return value
}

function readWeiAmount(value: unknown): string {
  if (typeof value !== 'string' || !/^[1-9][0-9]*$/.test(value)) {
    throw new ShieldProviderError(-32602, 'MCA setup funding amount is invalid.')
  }
  return value
}

export function readFourMemeMcaFunding(params: unknown): {
  amount: string
  direction: FourMemeDirection
  params: FourMemeParams
  nativeTransfer: { to: string; value: string; from: string }
} {
  const scoped = readFourMemeScopeParams(params)
  const scopeKey = scoped.direction === 'unshield' ? 'unshield' : 'fourMeme'
  requireExactKeys(scoped.record, ['layer', 'amount', scopeKey, 'nativeTransfer'])
  if (scoped.record.layer !== 'near-confidential') {
    throw new ShieldProviderError(-32602, 'four.meme parameters are invalid.')
  }
  const transfer = scoped.record.nativeTransfer
  if (typeof transfer !== 'object' || transfer === null || Array.isArray(transfer)) {
    throw new ShieldProviderError(-32602, 'MCA setup funding is unavailable.')
  }
  const record = transfer as Record<string, unknown>
  requireExactKeys(record, ['to', 'value', 'from'])
  return {
    amount: readAmount(scoped.record.amount),
    direction: scoped.direction,
    params: scoped.params,
    nativeTransfer: {
      to: readEvmAddress(record.to, 'MCA setup deposit address is invalid.'),
      value: readWeiAmount(record.value),
      from: readEvmAddress(record.from, 'MCA setup payer address is invalid.')
    }
  }
}

export function readFourMemeStatusUpdate(params: unknown): {
  amount: string
  direction: FourMemeDirection
  params: FourMemeParams
  status: 'setting-up-account'
} {
  const scoped = readFourMemeScopeParams(params)
  const scopeKey = scoped.direction === 'unshield' ? 'unshield' : 'fourMeme'
  requireExactKeys(scoped.record, ['layer', 'amount', scopeKey, 'status'])
  if (
    scoped.record.layer !== 'near-confidential' ||
    scoped.record.status !== 'setting-up-account'
  ) {
    throw new ShieldProviderError(-32602, 'Shield status is invalid.')
  }
  return {
    amount: readAmount(scoped.record.amount),
    direction: scoped.direction,
    params: scoped.params,
    status: 'setting-up-account'
  }
}

export function hasFourMemeExecutionScope(method: string, params: unknown): boolean {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) return false
  const record = params as Record<string, unknown>
  if (method === 'shield_receive') {
    return Object.prototype.hasOwnProperty.call(record, 'fourMeme')
  }
  if (method === 'shield_transfer') {
    return Object.prototype.hasOwnProperty.call(record, 'unshield')
  }
  return false
}

export function readFourMemeQuery(
  method: string,
  params: unknown
): {
  direction: FourMemeDirection
  params: FourMemeParams & { readonly requestId?: string }
} {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    throw new ShieldProviderError(-32602, 'four.meme parameters are invalid.')
  }
  const record = params as Record<string, unknown>
  const hasFourMeme = Object.prototype.hasOwnProperty.call(record, 'fourMeme')
  const hasUnshield = Object.prototype.hasOwnProperty.call(record, 'unshield')
  if (method === 'shield_getShieldStatus') {
    if (hasFourMeme === hasUnshield) {
      throw new ShieldProviderError(-32602, 'four.meme parameters are invalid.')
    }
    const keys = Object.keys(record)
    if (keys.length !== 1) {
      throw new ShieldProviderError(-32602, 'four.meme parameters are invalid.')
    }
    return {
      direction: hasUnshield ? 'unshield' : 'shield',
      params: parseFourMemeStatusParams(hasUnshield ? record.unshield : record.fourMeme)
    }
  }
  if (method === 'shield_getFourMemePayer' || method === 'shield_getFourMemeMcaFunding') {
    if (hasFourMeme === hasUnshield) {
      throw new ShieldProviderError(-32602, 'four.meme parameters are invalid.')
    }
    const keys = Object.keys(record)
    if (keys.length !== 1) {
      throw new ShieldProviderError(-32602, 'four.meme parameters are invalid.')
    }
    return {
      direction: hasUnshield ? 'unshield' : 'shield',
      params: parseFourMemeParams(hasUnshield ? record.unshield : record.fourMeme)
    }
  }
  if (!hasFourMeme || hasUnshield || Object.keys(record).length !== 1) {
    throw new ShieldProviderError(-32602, 'four.meme parameters are invalid.')
  }
  return { direction: 'shield', params: parseFourMemeParams(record.fourMeme) }
}

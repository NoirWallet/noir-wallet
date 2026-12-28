import type { OneClickOrder } from './one-click-order'
import { confidentialPrivateTokenId } from '@/core/portfolio/confidential-balances'

export const CONFIDENTIAL_SESSION_REQUIRED_ERROR = 'Shield authorization is required.'

export interface ConfidentialQuotePayload {
  readonly quoteRequest: Readonly<Record<string, unknown>>
  readonly quote: Readonly<{
    amountIn: string
    minAmountIn?: string
    amountOut: string
    minAmountOut: string
    depositAddress: string
    depositMemo?: string
    deadline: string
    withdrawFee?: string
    refundFee?: string
    timeEstimate?: number
  }>
}

export interface ConfidentialQuote extends ConfidentialQuotePayload {
  readonly correlationId: string
  readonly oneClickOrder?: OneClickOrder
}

export function confidentialQuoteAppFeeBps(
  quote: Pick<ConfidentialQuote, 'quoteRequest'> | undefined
): number {
  const fees = quote?.quoteRequest?.appFees
  if (!Array.isArray(fees)) return 0
  let total = 0
  for (const entry of fees) {
    const fee: unknown = entry?.fee
    if (typeof fee !== 'number' || !Number.isSafeInteger(fee) || fee < 0) return 0
    total += fee
    if (total > 10_000) return 0
  }
  return total
}

export type ConfidentialErc191SignedPayload = Readonly<{
  standard: 'erc191'
  payload: string
  signature: string
}>

export type ConfidentialNep413SignedPayload = Readonly<{
  standard: 'nep413'
  payload: Readonly<{
    recipient: string
    nonce: string
    message: string
  }>
  public_key: string
  signature: string
}>

type ConfidentialSignedPayloadByStandard = {
  readonly erc191: ConfidentialErc191SignedPayload
  readonly nep413: ConfidentialNep413SignedPayload
}

// Discriminant is `standard`. Add a member here to extend the signed payload union.
export type ConfidentialSignedPayload =
  ConfidentialSignedPayloadByStandard[keyof ConfidentialSignedPayloadByStandard]

export type ConfidentialSwapType = 'EXACT_INPUT' | 'EXACT_OUTPUT' | 'FLEX_INPUT'

export type ConfidentialSendSwapType = Exclude<ConfidentialSwapType, 'FLEX_INPUT'>

export interface ConfidentialQuoteBinding {
  readonly originAsset: string
  readonly destinationAsset: string
  readonly amountRaw: string
  readonly signerId: string
  readonly refundTo?: string
  readonly recipient: string
  readonly depositType: 'ORIGIN_CHAIN' | 'CONFIDENTIAL_INTENTS'
  readonly refundType: 'ORIGIN_CHAIN' | 'CONFIDENTIAL_INTENTS'
  readonly recipientType: 'CONFIDENTIAL_INTENTS' | 'DESTINATION_CHAIN'
  readonly slippageBps: number
  /** Defaults to EXACT_INPUT. EXACT_OUTPUT fixes `amountRaw` as the recipient amount. */
  readonly swapType?: ConfidentialSwapType
  /** Public Near Intents quotes omit confidentiality. Every other quote must be basic. */
  readonly requireConfidentiality?: boolean
}

/** Express the same whole-token quantity in another asset's base units. */
export function scaleConfidentialBaseAmount(
  raw: string,
  fromDecimals: number,
  toDecimals: number
): string {
  if (!/^[1-9]\d*$/.test(raw)) throw new Error('Confidential amount is invalid')
  if (
    !Number.isSafeInteger(fromDecimals) ||
    !Number.isSafeInteger(toDecimals) ||
    fromDecimals < 0 ||
    toDecimals < 0 ||
    fromDecimals > 255 ||
    toDecimals > 255
  ) {
    throw new Error('Confidential amount precision is invalid')
  }
  if (fromDecimals === toDecimals) return raw
  if (toDecimals > fromDecimals) {
    const scaled = (BigInt(raw) * 10n ** BigInt(toDecimals - fromDecimals)).toString()
    if (scaled.length > 78) throw new Error('Confidential amount is invalid')
    return scaled
  }
  const scaled = BigInt(raw) / 10n ** BigInt(fromDecimals - toDecimals)
  if (scaled <= 0n) throw new Error('Confidential amount is too small')
  return scaled.toString()
}

export interface ConfidentialWithdrawRequest {
  readonly from_amount: string
  readonly from_chain: string
  readonly from_token: string
  readonly mode: 'TRANSFER' | 'SWAP'
  readonly signer_id: string
  readonly withdraws: readonly Readonly<{
    amount: string
    deposit_address: string
    destination_address: string
    destination_chain: string
    execution_type: 'CONFIDENTIAL_1CLICK'
    sequence: number
    signed_payload: ConfidentialSignedPayload
    token: string
  }>[]
}

export function normalizeConfidentialWithdrawRequest(
  request: ConfidentialWithdrawRequest
): ConfidentialWithdrawRequest {
  // Restore the approved wire order after storage reorders object fields.
  return Object.freeze({
    from_amount: request.from_amount,
    from_chain: request.from_chain,
    from_token: request.from_token,
    mode: request.mode,
    signer_id: request.signer_id,
    withdraws: Object.freeze(
      request.withdraws.map(row =>
        Object.freeze({
          amount: row.amount,
          deposit_address: row.deposit_address,
          destination_address: row.destination_address,
          destination_chain: row.destination_chain,
          execution_type: row.execution_type,
          sequence: row.sequence,
          signed_payload: Object.freeze(
            row.signed_payload.standard === 'nep413'
              ? {
                  standard: row.signed_payload.standard,
                  payload: Object.freeze({
                    recipient: row.signed_payload.payload.recipient,
                    nonce: row.signed_payload.payload.nonce,
                    message: row.signed_payload.payload.message
                  }),
                  public_key: row.signed_payload.public_key,
                  signature: row.signed_payload.signature
                }
              : {
                  standard: row.signed_payload.standard,
                  payload: row.signed_payload.payload,
                  signature: row.signed_payload.signature
                }
          ),
          token: row.token
        })
      )
    )
  })
}

function collectScalarStrings(value: unknown, output: string[]): void {
  if (typeof value === 'string' || typeof value === 'number') {
    output.push(String(value))
    return
  }
  if (Array.isArray(value)) {
    value.forEach(item => collectScalarStrings(item, output))
    return
  }
  if (value && typeof value === 'object') {
    Object.values(value).forEach(item => collectScalarStrings(item, output))
  }
}

function equalAddress(left: unknown, right: string): boolean {
  if (typeof left !== 'string') return false
  return /^0x[0-9a-fA-F]{40}$/.test(right) && /^0x[0-9a-fA-F]{40}$/.test(left)
    ? left.toLowerCase() === right.toLowerCase()
    : left === right
}

function positiveRawAmount(value: string | undefined): boolean {
  return typeof value === 'string' && /^[1-9][0-9]*$/.test(value)
}

function quotedAmountMatches(
  swapType: Exclude<ConfidentialSwapType, 'EXACT_OUTPUT'>,
  quote: ConfidentialQuotePayload['quote'],
  amountRaw: string
): boolean {
  if (!positiveRawAmount(quote.amountIn)) return false
  if (swapType === 'FLEX_INPUT') return positiveRawAmount(quote.minAmountIn)
  return quote.amountIn === amountRaw
}

function exactOutputQuoteCovers(quote: ConfidentialQuotePayload, amountRaw: string): boolean {
  const minimumInput = quote.quote.minAmountIn
  return (
    quote.quote.amountOut === amountRaw &&
    quote.quote.minAmountOut === amountRaw &&
    /^[1-9]\d*$/.test(quote.quote.amountIn) &&
    typeof minimumInput === 'string' &&
    /^[1-9]\d*$/.test(minimumInput) &&
    BigInt(minimumInput) <= BigInt(quote.quote.amountIn)
  )
}

export function assertConfidentialQuoteBinding(
  quote: ConfidentialQuotePayload,
  expected: ConfidentialQuoteBinding,
  now = Date.now()
): number {
  const request = quote.quoteRequest
  const deadline = Date.parse(quote.quote.deadline)
  const swapType = expected.swapType ?? 'EXACT_INPUT'
  const amountMatches =
    swapType === 'EXACT_OUTPUT'
      ? request.swapType === 'EXACT_OUTPUT' && exactOutputQuoteCovers(quote, expected.amountRaw)
      : request.swapType === swapType &&
        quotedAmountMatches(swapType, quote.quote, expected.amountRaw)
  if (
    !amountMatches ||
    (expected.requireConfidentiality !== false && request.confidentiality !== 'basic') ||
    request.originAsset !== expected.originAsset ||
    request.destinationAsset !== expected.destinationAsset ||
    request.amount !== expected.amountRaw ||
    !equalAddress(request.refundTo, expected.refundTo ?? expected.signerId) ||
    request.depositType !== expected.depositType ||
    request.refundType !== expected.refundType ||
    !equalAddress(request.recipient, expected.recipient) ||
    request.recipientType !== expected.recipientType ||
    Number(request.slippageTolerance) !== expected.slippageBps ||
    !Number.isSafeInteger(deadline) ||
    deadline <= now
  ) {
    throw new Error('Confidential quote does not match the requested funding route')
  }
  return deadline
}

export function assertFlexibleExternalDepositQuoteBinding(
  quote: ConfidentialQuotePayload,
  expected: ConfidentialQuoteBinding,
  now = Date.now(),
  dry = false
): void {
  const request = quote.quoteRequest
  const deadline = Date.parse(quote.quote.deadline)
  if (
    request.swapType !== 'FLEX_INPUT' ||
    request.dry !== dry ||
    request.confidentiality !== 'basic' ||
    request.originAsset !== expected.originAsset ||
    request.destinationAsset !== expected.destinationAsset ||
    request.amount !== expected.amountRaw ||
    quote.quote.amountIn !== expected.amountRaw ||
    !/^[1-9][0-9]*$/.test(quote.quote.minAmountIn ?? '') ||
    (!dry && BigInt(quote.quote.minAmountIn!) > BigInt(expected.amountRaw)) ||
    !equalAddress(request.refundTo, expected.refundTo ?? expected.signerId) ||
    request.depositType !== 'ORIGIN_CHAIN' ||
    request.refundType !== 'ORIGIN_CHAIN' ||
    !equalAddress(request.recipient, expected.recipient) ||
    request.recipientType !== 'CONFIDENTIAL_INTENTS' ||
    Number(request.slippageTolerance) !== expected.slippageBps ||
    !Number.isSafeInteger(deadline) ||
    deadline <= now
  ) {
    throw new Error('Flexible external Shield quote does not match the requested route')
  }
}

type ConfidentialIntentBinding = Readonly<{
  standard: 'erc191' | 'nep413'
  payload: string
  deadline: number
}>

function readNep413Envelope(
  intent: unknown,
  label: 'Confidential intent' | 'Shield withdraw intent'
): Readonly<{ message: string; payload: string }> | null {
  if (!intent || typeof intent !== 'object' || Array.isArray(intent)) return null
  const record = intent as Record<string, unknown>
  if (record.standard !== 'nep413') return null
  let envelope: unknown = record.payload
  if (typeof envelope === 'string') {
    try {
      envelope = JSON.parse(envelope)
    } catch {
      return null
    }
  }
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope)) return null
  const fields = envelope as Record<string, unknown>
  // A nep413 standard with an ERC-191 string is rejected by the ERC-191 checker.
  if (typeof fields.message !== 'string') return null
  const recipient =
    fields.recipient === 'intents.near' || fields.recipient === 'intents.far'
      ? fields.recipient
      : null
  if (!recipient) throw new Error(`${label} payload recipient is invalid`)
  const nonce = nep413EnvelopeNonce(fields.nonce)
  if (!nonce) throw new Error(`${label} payload nonce is invalid`)
  return Object.freeze({
    message: fields.message,
    payload: JSON.stringify({ message: fields.message, recipient, nonce })
  })
}

function nep413EnvelopeNonce(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value
  if (!Array.isArray(value) || value.length !== 32) return null
  const bytes = new Uint8Array(32)
  for (let index = 0; index < value.length; index += 1) {
    const byte = value[index]
    if (typeof byte !== 'number' || !Number.isInteger(byte) || byte < 0 || byte > 255) return null
    bytes[index] = byte
  }
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

function bindNep413ConfidentialIntent(input: {
  readonly intent: unknown
  readonly quote: ConfidentialQuotePayload
  readonly signerId: string
  readonly sourceAsset: string
  readonly sourceAmountRaw: string
  readonly destinationAsset: string
  readonly destinationAddress: string
  readonly now?: number
}): ConfidentialIntentBinding {
  const signing = readNep413Envelope(input.intent, 'Confidential intent')
  if (!signing) throw new Error('Confidential intent must use ERC-191')
  let payload: unknown
  try {
    payload = JSON.parse(signing.message)
  } catch {
    throw new Error('Confidential intent payload is invalid')
  }
  const scalars: string[] = []
  collectScalarStrings(payload, scalars)
  const lower = new Set(scalars.map(value => value.toLowerCase()))
  for (const value of [input.signerId, input.quote.quote.depositAddress]) {
    if (!lower.has(value.toLowerCase())) {
      throw new Error('Confidential intent does not match the approved signer or quote')
    }
  }
  const requestScalars: string[] = []
  collectScalarStrings(input.quote.quoteRequest, requestScalars)
  const quoteValues = new Set(requestScalars.map(value => value.toLowerCase()))
  for (const value of [
    input.sourceAsset,
    input.sourceAmountRaw,
    input.destinationAsset,
    input.destinationAddress
  ]) {
    if (!quoteValues.has(value.toLowerCase())) {
      throw new Error('Confidential quote does not match the approved funding plan')
    }
  }
  const payloadRecord = payload as Record<string, unknown>
  const deadline = Date.parse(String(payloadRecord.deadline ?? ''))
  const quoteDeadline = Date.parse(input.quote.quote.deadline)
  if (
    !Number.isSafeInteger(deadline) ||
    !Number.isSafeInteger(quoteDeadline) ||
    deadline !== quoteDeadline ||
    deadline <= (input.now ?? Date.now())
  ) {
    throw new Error('Confidential intent deadline is invalid or expired')
  }
  return Object.freeze({ standard: 'nep413' as const, payload: signing.payload, deadline })
}

function bindNep413WithdrawIntent(input: {
  readonly intent: unknown
  readonly quote: ConfidentialQuotePayload
  readonly signerId: string
  readonly sourceAsset: string
  readonly sourceAmountRaw: string
  readonly destinationAsset: string
  readonly destinationAddress: string
  readonly now?: number
}): ConfidentialIntentBinding {
  const signing = readNep413Envelope(input.intent, 'Shield withdraw intent')
  if (!signing) throw new Error('Shield withdraw intent signing standard is invalid')
  const envelope = JSON.parse(signing.payload) as { recipient?: unknown; nonce?: unknown }
  if (envelope.recipient !== 'intents.far') {
    throw new Error('Shield withdraw intent verifying_contract is invalid')
  }
  let decoded: unknown
  try {
    decoded = JSON.parse(signing.message)
  } catch {
    throw new Error('Shield withdraw intent payload is invalid')
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
    throw new Error('Shield withdraw intent payload is invalid')
  }
  const payload = decoded as Record<string, unknown>
  const allowedKeys = new Set(['deadline', 'intents', 'nonce', 'signer_id', 'verifying_contract'])
  if (
    Object.keys(payload).some(key => !allowedKeys.has(key)) ||
    !equalAddress(payload.signer_id, input.signerId) ||
    (payload.verifying_contract !== undefined && payload.verifying_contract !== 'intents.far') ||
    !Array.isArray(payload.intents) ||
    payload.intents.length !== 1
  ) {
    throw new Error('Shield withdraw intent does not match the approved quote')
  }
  const intentDeadline = Date.parse(String(payload.deadline ?? ''))
  const quoteDeadline = Date.parse(input.quote.quote.deadline)
  if (
    !Number.isSafeInteger(intentDeadline) ||
    !Number.isSafeInteger(quoteDeadline) ||
    intentDeadline !== quoteDeadline ||
    intentDeadline <= (input.now ?? Date.now())
  ) {
    throw new Error('Shield withdraw intent deadline is invalid or expired')
  }
  const action = payload.intents[0]
  if (
    !action ||
    typeof action !== 'object' ||
    Array.isArray(action) ||
    Object.keys(action).sort().join(',') !== 'intent,receiver_id,tokens'
  ) {
    throw new Error('Shield withdraw intent action is invalid')
  }
  const transfer = action as Record<string, unknown>
  const tokens = transfer.tokens
  const tokenId = confidentialPrivateTokenId(input.sourceAsset)
  if (
    transfer.intent !== 'transfer' ||
    !equalAddress(transfer.receiver_id, input.quote.quote.depositAddress) ||
    !tokens ||
    typeof tokens !== 'object' ||
    Array.isArray(tokens) ||
    Object.keys(tokens).length !== 1 ||
    (tokens as Record<string, unknown>)[tokenId] !== input.sourceAmountRaw ||
    input.quote.quote.amountIn !== input.sourceAmountRaw ||
    input.quote.quoteRequest.originAsset !== input.sourceAsset ||
    input.quote.quoteRequest.destinationAsset !== input.destinationAsset ||
    !equalAddress(input.quote.quoteRequest.recipient, input.destinationAddress)
  ) {
    throw new Error('Shield withdraw intent transfer does not match the approved quote')
  }
  return Object.freeze({
    standard: 'nep413' as const,
    payload: signing.payload,
    deadline: quoteDeadline
  })
}

export function assertConfidentialIntentBinding(input: {
  readonly intent: unknown
  readonly quote: ConfidentialQuotePayload
  readonly signerId: string
  readonly sourceAsset: string
  readonly sourceAmountRaw: string
  readonly destinationAsset: string
  readonly destinationAddress: string
  readonly now?: number
}): ConfidentialIntentBinding {
  if (readNep413Envelope(input.intent, 'Confidential intent')) {
    return bindNep413ConfidentialIntent(input)
  }
  if (!input.intent || typeof input.intent !== 'object' || Array.isArray(input.intent)) {
    throw new Error('Confidential intent is invalid')
  }
  const record = input.intent as Record<string, unknown>
  if (record.standard !== 'erc191' || typeof record.payload !== 'string') {
    throw new Error('Confidential intent must use ERC-191')
  }
  let payload: unknown
  try {
    payload = JSON.parse(record.payload)
  } catch {
    throw new Error('Confidential intent payload is invalid')
  }
  const scalars: string[] = []
  collectScalarStrings(payload, scalars)
  const lower = new Set(scalars.map(value => value.toLowerCase()))
  const required = [input.signerId, input.quote.quote.depositAddress]
  for (const value of required) {
    if (!lower.has(value.toLowerCase())) {
      throw new Error('Confidential intent does not match the approved signer or quote')
    }
  }
  const requestScalars: string[] = []
  collectScalarStrings(input.quote.quoteRequest, requestScalars)
  const quoteValues = new Set(requestScalars.map(value => value.toLowerCase()))
  for (const value of [
    input.sourceAsset,
    input.sourceAmountRaw,
    input.destinationAsset,
    input.destinationAddress
  ]) {
    if (!quoteValues.has(value.toLowerCase())) {
      throw new Error('Confidential quote does not match the approved funding plan')
    }
  }
  const payloadRecord = payload as Record<string, unknown>
  const deadline = Date.parse(String(payloadRecord.deadline ?? ''))
  const quoteDeadline = Date.parse(input.quote.quote.deadline)
  if (
    !Number.isSafeInteger(deadline) ||
    !Number.isSafeInteger(quoteDeadline) ||
    deadline !== quoteDeadline ||
    deadline <= (input.now ?? Date.now())
  ) {
    throw new Error('Confidential intent deadline is invalid or expired')
  }
  return Object.freeze({ standard: 'erc191' as const, payload: record.payload, deadline })
}

export function assertDirectConfidentialWithdrawIntentBinding(input: {
  readonly intent: unknown
  readonly quote: ConfidentialQuotePayload
  readonly signerId: string
  readonly sourceAsset: string
  readonly sourceAmountRaw: string
  readonly destinationAsset: string
  readonly destinationAddress: string
  readonly now?: number
}): ConfidentialIntentBinding {
  if (readNep413Envelope(input.intent, 'Shield withdraw intent')) {
    return bindNep413WithdrawIntent(input)
  }
  if (!input.intent || typeof input.intent !== 'object' || Array.isArray(input.intent)) {
    throw new Error('Shield withdraw intent is invalid')
  }
  const generated = input.intent as Record<string, unknown>
  if (generated.standard !== 'erc191' || typeof generated.payload !== 'string') {
    throw new Error('Shield withdraw intent signing standard is invalid')
  }
  let decoded: unknown
  try {
    decoded = JSON.parse(generated.payload)
  } catch {
    throw new Error('Shield withdraw intent payload is invalid')
  }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) {
    throw new Error('Shield withdraw intent payload is invalid')
  }
  const payload = decoded as Record<string, unknown>
  const keys = Object.keys(payload).sort()
  if (
    keys.join(',') !== 'deadline,intents,nonce,signer_id,verifying_contract' ||
    payload.verifying_contract !== 'intents.far' ||
    !equalAddress(payload.signer_id, input.signerId) ||
    payload.deadline !== input.quote.quote.deadline ||
    typeof payload.nonce !== 'string' ||
    !/^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=?$/.test(payload.nonce) ||
    !Array.isArray(payload.intents) ||
    payload.intents.length !== 1
  ) {
    throw new Error('Shield withdraw intent does not match the approved quote')
  }
  let nonce: Uint8Array
  try {
    nonce = Uint8Array.from(atob(payload.nonce), value => value.charCodeAt(0))
  } catch {
    throw new Error('Shield withdraw intent nonce is invalid')
  }
  if (nonce.length !== 32) throw new Error('Shield withdraw intent nonce is invalid')
  const action = payload.intents[0]
  if (
    !action ||
    typeof action !== 'object' ||
    Array.isArray(action) ||
    Object.keys(action).sort().join(',') !== 'intent,receiver_id,tokens'
  ) {
    throw new Error('Shield withdraw intent action is invalid')
  }
  const transfer = action as Record<string, unknown>
  const tokens = transfer.tokens
  const tokenId = confidentialPrivateTokenId(input.sourceAsset)
  if (
    transfer.intent !== 'transfer' ||
    !equalAddress(transfer.receiver_id, input.quote.quote.depositAddress) ||
    !tokens ||
    typeof tokens !== 'object' ||
    Array.isArray(tokens) ||
    Object.keys(tokens).length !== 1 ||
    (tokens as Record<string, unknown>)[tokenId] !== input.sourceAmountRaw ||
    input.quote.quote.amountIn !== input.sourceAmountRaw ||
    input.quote.quoteRequest.originAsset !== input.sourceAsset ||
    input.quote.quoteRequest.destinationAsset !== input.destinationAsset ||
    !equalAddress(input.quote.quoteRequest.recipient, input.destinationAddress)
  ) {
    throw new Error('Shield withdraw intent transfer does not match the approved quote')
  }
  const deadline = Date.parse(input.quote.quote.deadline)
  if (!Number.isSafeInteger(deadline) || deadline <= (input.now ?? Date.now())) {
    throw new Error('Shield withdraw intent deadline is invalid or expired')
  }
  return Object.freeze({ standard: 'erc191' as const, payload: generated.payload, deadline })
}

export async function fingerprintConfidentialValue(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value))
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('')
}

function canonicalConfidentialValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalConfidentialValue)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .filter(([, child]) => child !== undefined)
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([key, child]) => [key, canonicalConfidentialValue(child)])
    )
  }
  return value
}

export function fingerprintDirectConfidentialApproval(value: unknown): Promise<string> {
  return fingerprintConfidentialValue(canonicalConfidentialValue(value))
}

export function isPositiveRaw(value: string): boolean {
  return /^[1-9][0-9]*$/.test(value)
}

export function isRawAmount(value: string): boolean {
  return /^(0|[1-9]\d*)$/.test(value)
}

export const CONFIDENTIAL_WITHDRAW_MIN_COUNT = 2

const CONFIDENTIAL_WITHDRAW_MAX_COUNT = 5

export const CONFIDENTIAL_WITHDRAW_DEFAULT_COUNT = 3

function requirePositiveRaw(value: string, field: string): bigint {
  if (!/^[1-9][0-9]*$/.test(value)) throw new Error(`${field} must be a positive raw amount`)
  return BigInt(value)
}

function randomFraction(index: number, values?: readonly number[]): number {
  if (values?.length) {
    const value = values[index % values.length]
    return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0.5
  }
  const random = new Uint32Array(1)
  crypto.getRandomValues(random)
  return random[0] / 0xffffffff
}

function between(low: bigint, high: bigint, fraction: number): bigint {
  if (high <= low) return low
  const precision = 1_000_000n
  const scaled = BigInt(Math.floor(fraction * Number(precision)))
  return low + ((high - low) * scaled) / precision
}

export function splitConfidentialFundingAmount(
  totalRaw: string,
  count: number,
  randomValues?: readonly number[]
): readonly string[] {
  if (
    !Number.isInteger(count) ||
    count < CONFIDENTIAL_WITHDRAW_MIN_COUNT ||
    count > CONFIDENTIAL_WITHDRAW_MAX_COUNT
  ) {
    throw new Error('A confidential batch requires two to five withdraws')
  }
  const total = requirePositiveRaw(totalRaw, 'Confidential amount')
  if (total < BigInt(count)) throw new Error('Confidential amount is too small to split')

  const denominator = 100n * BigInt(count)
  const minimum = (total * 80n) / denominator || 1n
  const maximum = (total * 120n) / denominator
  const shares: bigint[] = []
  let remaining = total
  for (let index = 0; index < count - 1; index += 1) {
    const remainingCount = BigInt(count - index - 1)
    const low = [minimum, remaining - maximum * remainingCount].reduce((a, b) => (a > b ? a : b))
    const high = [maximum, remaining - minimum * remainingCount].reduce((a, b) => (a < b ? a : b))
    if (low > high) throw new Error('Confidential amount cannot be split safely')
    const share = between(low, high, randomFraction(index, randomValues))
    shares.push(share)
    remaining -= share
  }
  if (remaining < minimum || remaining > maximum) {
    throw new Error('Confidential amount cannot be split safely')
  }
  shares.push(remaining)
  return Object.freeze(shares.map(String))
}

export async function validatedFrozenRequest(
  plan: { frozenRequest?: ConfidentialWithdrawRequest; requestFingerprint?: string },
  unavailableError = 'Frozen private withdraw request is unavailable',
  modifiedError = 'Frozen private withdraw request was modified'
) {
  if (!plan.frozenRequest || !plan.requestFingerprint) {
    throw new Error(unavailableError)
  }
  const frozenRequest = normalizeConfidentialWithdrawRequest(plan.frozenRequest)
  if ((await fingerprintConfidentialValue(frozenRequest)) !== plan.requestFingerprint) {
    throw new Error(modifiedError)
  }
  return frozenRequest
}

import { isAddress } from 'viem'
import { ShieldProviderError } from '@/core/dapp/shield-provider'

export const NEAR_CONFIDENTIAL_LAYER = 'near-confidential'

export function readParams(params: unknown): Record<string, unknown> {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    throw new ShieldProviderError(-32602, 'Shield request params must be an object.')
  }
  return params as Record<string, unknown>
}

const DECIMAL_CHAIN = /^[1-9]\d*$/
const CAIP2 = /^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/

function normalizeShieldChainId(value: unknown): string {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new ShieldProviderError(-32602, 'Shield chain ID is invalid.')
    }
    return `eip155:${value}`
  }
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value !== value.trim() ||
    value.length > 128
  ) {
    throw new ShieldProviderError(-32602, 'Shield chain ID is invalid.')
  }
  if (DECIMAL_CHAIN.test(value) || value.startsWith('eip155:') || /^0x[0-9a-fA-F]+$/.test(value)) {
    const reference = DECIMAL_CHAIN.test(value)
      ? value
      : value.startsWith('eip155:')
        ? value.slice('eip155:'.length)
        : String(Number.parseInt(value.slice(2), 16))
    if (value.startsWith('0x') || value.startsWith('0X')) {
      const body = value.slice(2)
      if (body.length > 1 && body.startsWith('0')) {
        throw new ShieldProviderError(-32602, 'Shield chain ID is invalid.')
      }
      const parsed = Number.parseInt(body, 16)
      if (
        !Number.isSafeInteger(parsed) ||
        parsed <= 0 ||
        body.toLowerCase() !== parsed.toString(16)
      ) {
        throw new ShieldProviderError(-32602, 'Shield chain ID is invalid.')
      }
      return `eip155:${parsed}`
    }
    if (!DECIMAL_CHAIN.test(reference)) {
      throw new ShieldProviderError(-32602, 'Shield chain ID is invalid.')
    }
    const parsed = Number(reference)
    if (!Number.isSafeInteger(parsed) || String(parsed) !== reference) {
      throw new ShieldProviderError(-32602, 'Shield chain ID is invalid.')
    }
    return `eip155:${parsed}`
  }
  if (!CAIP2.test(value)) {
    throw new ShieldProviderError(-32602, 'Shield chain ID is invalid.')
  }
  return value
}

function readTokenRef(
  value: unknown,
  label: string
): Readonly<{ chainId: string; assetId: string }> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ShieldProviderError(-32602, `${label} is invalid.`)
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (
    keys.length === 0 ||
    keys.some(key => key !== 'chainId' && key !== 'assetId' && key !== 'symbol') ||
    !Object.prototype.hasOwnProperty.call(record, 'chainId') ||
    !Object.prototype.hasOwnProperty.call(record, 'assetId')
  ) {
    throw new ShieldProviderError(-32602, `${label} is invalid.`)
  }
  const chainId = normalizeShieldChainId(record.chainId)
  const assetId = record.assetId
  if (
    typeof assetId !== 'string' ||
    assetId.length === 0 ||
    assetId.length > 256 ||
    assetId !== assetId.trim() ||
    !assetId.startsWith(`${chainId}/`)
  ) {
    throw new ShieldProviderError(-32602, `${label} does not match its chain.`)
  }
  return Object.freeze({ chainId, assetId })
}

function readQuoteAmount(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 128 ||
    value !== value.trim()
  ) {
    throw new ShieldProviderError(-32602, 'Shield amount is invalid.')
  }
  return value
}

function readOptionalSwapType(
  record: Record<string, unknown>
): 'EXACT_INPUT' | 'EXACT_OUTPUT' | 'FLEX_INPUT' | undefined {
  if (!Object.prototype.hasOwnProperty.call(record, 'swapType')) return undefined
  const value = record.swapType
  if (value !== 'EXACT_INPUT' && value !== 'EXACT_OUTPUT' && value !== 'FLEX_INPUT') {
    throw new ShieldProviderError(-32602, 'Shield swap type is invalid.')
  }
  return value
}

export type ShieldTransferDestination =
  | Readonly<{ kind: 'public'; chainId: string; address: string }>
  | Readonly<{ kind: 'confidential'; accountId: string; chainId?: string }>

function readTransferDestination(value: unknown): ShieldTransferDestination {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ShieldProviderError(-32602, 'Shield destination is invalid.')
  }
  const record = value as Record<string, unknown>
  if (
    Object.prototype.hasOwnProperty.call(record, 'assetId') ||
    Object.prototype.hasOwnProperty.call(record, 'symbol')
  ) {
    throw new ShieldProviderError(-32602, 'Shield destination token cannot be selected.')
  }
  if (record.kind === 'confidential') {
    const keys = Object.keys(record)
    if (keys.length < 2 || keys.some(key => !['kind', 'accountId', 'chainId'].includes(key))) {
      throw new ShieldProviderError(-32602, 'Shield destination is invalid.')
    }
    const accountId = record.accountId
    if (typeof accountId !== 'string' || !isAddress(accountId) || /^0x0{40}$/i.test(accountId)) {
      throw new ShieldProviderError(-32602, 'Confidential recipient account ID is invalid.')
    }
    const chainId = Object.prototype.hasOwnProperty.call(record, 'chainId')
      ? normalizeShieldChainId(record.chainId)
      : undefined
    return Object.freeze({
      kind: 'confidential',
      accountId,
      ...(chainId !== undefined ? { chainId } : {})
    })
  }
  if (record.kind !== 'public') {
    throw new ShieldProviderError(-32602, 'Shield destination is invalid.')
  }
  const keys = Object.keys(record)
  if (keys.length !== 3 || keys.some(key => !['kind', 'chainId', 'address'].includes(key))) {
    throw new ShieldProviderError(-32602, 'Shield destination is invalid.')
  }
  const chainId = normalizeShieldChainId(record.chainId)
  const address = record.address
  if (
    typeof address !== 'string' ||
    address.length === 0 ||
    address.length > 256 ||
    address !== address.trim() ||
    /[\u0000-\u001f\u007f]/.test(address)
  ) {
    throw new ShieldProviderError(-32602, 'Shield destination address is invalid.')
  }
  return Object.freeze({ kind: 'public', chainId, address })
}

export function readShieldQuoteRequest(params: unknown) {
  const record = readParams(params)
  const keys = Object.keys(record)
  if (record.layer !== NEAR_CONFIDENTIAL_LAYER) {
    throw new ShieldProviderError(-32602, 'Shield quote requires layer "near-confidential".')
  }
  const amount = readQuoteAmount(record.amount)
  const quoteKeys = ['layer', 'action', 'amount', 'swapType']
  if (record.action === 'receive') {
    if (
      keys.length < 4 ||
      keys.length > 5 ||
      keys.some(key => !['source', ...quoteKeys].includes(key))
    ) {
      throw new ShieldProviderError(-32602, 'Shield receive quote is invalid.')
    }
    const swapType = readOptionalSwapType(record)
    if (keys.length !== (swapType ? 5 : 4)) {
      throw new ShieldProviderError(-32602, 'Shield receive quote is invalid.')
    }
    return {
      action: 'receive' as const,
      amount,
      ...(swapType ? { swapType } : {}),
      source: readTokenRef(record.source, 'Shield source')
    }
  }
  if (record.action === 'transfer') {
    if (
      keys.length < 5 ||
      keys.length > 6 ||
      keys.some(key => !['token', 'destination', ...quoteKeys].includes(key))
    ) {
      throw new ShieldProviderError(-32602, 'Shield transfer quote is invalid.')
    }
    const swapType = readOptionalSwapType(record)
    if (keys.length !== (swapType ? 6 : 5)) {
      throw new ShieldProviderError(-32602, 'Shield transfer quote is invalid.')
    }
    return {
      action: 'transfer' as const,
      amount,
      ...(swapType ? { swapType } : {}),
      source: readTokenRef(record.token, 'Shield token'),
      destination: readTransferDestination(record.destination)
    }
  }
  throw new ShieldProviderError(-32602, 'Shield quote requires action "receive" or "transfer".')
}

export function readShieldReceiveRequest(params: unknown) {
  const record = readParams(params)
  const keys = Object.keys(record)
  if (
    keys.length !== 3 ||
    keys.some(key => !['layer', 'source', 'amount'].includes(key)) ||
    record.layer !== NEAR_CONFIDENTIAL_LAYER
  ) {
    throw new ShieldProviderError(-32602, 'Shield receive is invalid.')
  }
  return {
    amount: readQuoteAmount(record.amount),
    source: readTokenRef(record.source, 'Shield source')
  }
}

export function readShieldTransferRequest(params: unknown) {
  const record = readParams(params)
  const keys = Object.keys(record)
  if (
    keys.length !== 4 ||
    keys.some(key => !['layer', 'token', 'amount', 'destination'].includes(key)) ||
    record.layer !== NEAR_CONFIDENTIAL_LAYER
  ) {
    throw new ShieldProviderError(-32602, 'Shield transfer is invalid.')
  }
  return {
    amount: readQuoteAmount(record.amount),
    token: readTokenRef(record.token, 'Shield token'),
    destination: readTransferDestination(record.destination)
  }
}

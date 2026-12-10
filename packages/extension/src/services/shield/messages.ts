import { isShieldProviderId, type ShieldProviderId } from './registry'
import type { ShieldIntent } from './types'

export const SHIELD_MESSAGE_TYPES = [
  'SHIELD_GET_BALANCES',
  'SHIELD_GET_RECEIVE_TARGETS',
  'SHIELD_ESTIMATE',
  'SHIELD_PREPARE',
  'SHIELD_CONFIRM',
  'SHIELD_GET_OPERATION',
  'SHIELD_CANCEL',
  'SHIELD_EXTENSION'
] as const

export type ShieldMessageType = (typeof SHIELD_MESSAGE_TYPES)[number]

export function isShieldMessageType(value: string): value is ShieldMessageType {
  return (SHIELD_MESSAGE_TYPES as readonly string[]).includes(value)
}

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null
}

function providerOf(value: unknown): ShieldProviderId {
  if (!isShieldProviderId(value)) throw new Error('Shield provider is invalid')
  return value
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 4096) {
    throw new Error(`${label} is invalid`)
  }
  return value
}

export interface ShieldPrepareMessage {
  readonly provider: ShieldProviderId
  readonly intent?: ShieldIntent
  readonly request?: unknown
  readonly execution?: unknown
}

export interface ShieldConfirmMessage {
  readonly provider: ShieldProviderId
  readonly reviewId: string
  readonly payloadFingerprint: string
}

export interface ShieldExtensionMessage {
  readonly provider: ShieldProviderId
  readonly method: string
  readonly params: Readonly<Record<string, unknown>>
}

export function readShieldPrepareMessage(message: unknown): ShieldPrepareMessage {
  const body = record(message)
  if (!body) throw new Error('Shield request is invalid')
  return {
    provider: providerOf(body.provider),
    ...(body.intent === undefined ? {} : { intent: body.intent as ShieldIntent }),
    ...(body.request === undefined ? {} : { request: body.request }),
    ...(body.execution === undefined ? {} : { execution: body.execution })
  }
}

export function readShieldConfirmMessage(message: unknown): ShieldConfirmMessage {
  const body = record(message)
  if (!body) throw new Error('Shield confirmation is invalid')
  return {
    provider: providerOf(body.provider),
    reviewId: text(body.reviewId ?? body.planId, 'Shield review'),
    payloadFingerprint: text(body.payloadFingerprint, 'Shield review fingerprint')
  }
}

export function readShieldExtensionMessage(message: unknown): ShieldExtensionMessage {
  const body = record(message)
  const params = body ? record(body.params) : null
  if (!body || !params) throw new Error('Shield extension request is invalid')
  return {
    provider: providerOf(body.provider),
    method: text(body.method, 'Shield extension'),
    params
  }
}

export function readShieldProviderMessage(message: unknown): ShieldProviderId {
  const body = record(message)
  if (!body) throw new Error('Shield request is invalid')
  return providerOf(body.provider)
}

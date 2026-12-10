import type { ShieldProviderAdapter } from '../definition'
import {
  readShieldConfirmMessage,
  readShieldExtensionMessage,
  readShieldPrepareMessage,
  readShieldProviderMessage,
  type ShieldMessageType
} from '../messages'
import type { NearConfidentialShieldAdapter } from '../providers/near-confidential/background/adapter'
import { SHIELD_PROVIDERS } from '../registry'
import type {
  ShieldAction,
  ShieldContext,
  ShieldIntent,
  ShieldProviderId,
  ShieldScope
} from '../types'

export interface ShieldServiceAdapters {
  readonly 'near-confidential': NearConfidentialShieldAdapter | null
  readonly 'zcash-shield': ShieldProviderAdapter
}

export interface ShieldServiceDeps {
  readonly adapters: ShieldServiceAdapters
  readonly readContext: () => Promise<ShieldContext>
  readonly assertScope: (scope: ShieldScope) => Promise<void>
}

function record(value: unknown): Readonly<Record<string, unknown>> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null
}

function scopeFrom(value: unknown): ShieldScope | null {
  const body = record(value)
  if (!body) return null
  const network = body.network
  const walletId = body.keyDomainId ?? body.walletId
  const accountId = body.accountId
  if (
    (network !== 'mainnet' && network !== 'testnet') ||
    typeof walletId !== 'string' ||
    typeof accountId !== 'string'
  ) {
    return null
  }
  return { network, walletId, accountId }
}

function actionForRequest(value: unknown): ShieldAction {
  const operation = record(value)?.operation
  switch (operation) {
    case 'deposit':
      return 'shield'
    case 'withdraw':
      return 'unshield'
    case 'swap':
      return 'swap'
    case 'confidential-transfer':
      return 'send'
    default:
      return 'shield'
  }
}

function intentScope(intent: ShieldIntent | undefined): ShieldScope | null {
  const scope = intent?.scope
  if (!scope) return null
  if (
    (scope.network !== 'mainnet' && scope.network !== 'testnet') ||
    !scope.walletId ||
    !scope.accountId
  ) {
    return null
  }
  return scope
}

export function createShieldService(deps: ShieldServiceDeps) {
  const adapter = (provider: ShieldProviderId): ShieldProviderAdapter => {
    const selected = deps.adapters[provider]
    if (!selected) throw new Error('Shield is unavailable in this network')
    return selected
  }
  const authorize = async (
    provider: ShieldProviderId,
    action: ShieldAction,
    scope: ShieldScope
  ) => {
    const definition = SHIELD_PROVIDERS[provider]
    if (!definition.availability.networks.includes(scope.network)) {
      throw new Error('Shield is unavailable in this network')
    }
    await deps.assertScope(scope)
    const availability = definition.actionAvailability(action, await deps.readContext())
    if (!availability.available) throw new Error('Shield action is unavailable for this account')
  }
  return {
    adapter<P extends ShieldProviderId>(provider: P): ShieldServiceAdapters[P] {
      return deps.adapters[provider]
    },
    async handle(type: ShieldMessageType, message: unknown): Promise<unknown> {
      switch (type) {
        case 'SHIELD_PREPARE': {
          const body = readShieldPrepareMessage(message)
          const scope = scopeFrom(body.request) ?? intentScope(body.intent)
          if (!scope) throw new Error('Shield account scope is invalid')
          await authorize(body.provider, body.intent?.kind ?? actionForRequest(body.request), scope)
          return adapter(body.provider).extension('prepare', {
            request: body.request,
            intent: body.intent,
            execution: body.execution
          })
        }
        case 'SHIELD_ESTIMATE': {
          const body = readShieldPrepareMessage(message)
          const scope = scopeFrom(body.request) ?? intentScope(body.intent)
          if (!scope) throw new Error('Shield account scope is invalid')
          await authorize(body.provider, body.intent?.kind ?? actionForRequest(body.request), scope)
          const request = record(message)
          return adapter(body.provider).extension('preview', {
            request: body.request,
            clusterFeeOnly: request?.clusterFeeOnly === true
          })
        }
        case 'SHIELD_CONFIRM': {
          const body = readShieldConfirmMessage(message)
          if (body.provider === 'near-confidential') {
            return adapter(body.provider).extension('confirm', {
              planId: body.reviewId,
              payloadFingerprint: body.payloadFingerprint
            })
          }
          return adapter(body.provider).confirm(body.reviewId, body.payloadFingerprint)
        }
        case 'SHIELD_GET_OPERATION': {
          const provider = readShieldProviderMessage(message)
          const planId = record(message)?.operationId ?? record(message)?.planId
          if (typeof planId !== 'string' || planId.length === 0)
            throw new Error('Shield operation is invalid')
          return adapter(provider).extension('get', { planId })
        }
        case 'SHIELD_CANCEL': {
          const provider = readShieldProviderMessage(message)
          const planId = record(message)?.operationId ?? record(message)?.planId
          if (typeof planId !== 'string' || planId.length === 0)
            throw new Error('Shield operation is invalid')
          await adapter(provider).cancel(planId)
          return true
        }
        case 'SHIELD_GET_BALANCES': {
          const provider = readShieldProviderMessage(message)
          const scope = scopeFrom(record(message)?.scope)
          if (!scope) throw new Error('Shield account scope is invalid')
          await authorize(provider, 'receive', scope)
          return adapter(provider).balances(scope, { force: record(message)?.force === true })
        }
        case 'SHIELD_GET_RECEIVE_TARGETS': {
          const provider = readShieldProviderMessage(message)
          const scope = scopeFrom(record(message)?.scope)
          if (!scope) throw new Error('Shield account scope is invalid')
          await authorize(provider, 'receive', scope)
          return adapter(provider).receiveTargets(scope)
        }
        case 'SHIELD_EXTENSION': {
          const body = readShieldExtensionMessage(message)
          const scope =
            scopeFrom(body.params) ??
            scopeFrom(body.params.request) ??
            scopeFrom(body.params.scope) ??
            intentScope(body.params.intent as ShieldIntent | undefined)
          if (scope) {
            const action =
              body.params.intent && typeof body.params.intent === 'object'
                ? ((body.params.intent as ShieldIntent).kind ?? 'send')
                : actionForRequest(body.params.request)
            await authorize(body.provider, action, scope)
          }
          return adapter(body.provider).extension(body.method, body.params)
        }
        default: {
          const exhaustive: never = type
          return exhaustive
        }
      }
    }
  }
}

export type ShieldService = ReturnType<typeof createShieldService>

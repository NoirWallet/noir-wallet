import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import {
  authorizeShieldAction,
  readShieldScope,
  requireShieldAdapter
} from '@/services/shield/authorization'
import type { MessageHandler } from '@/background/message-dispatch'
import {
  isExtensionPage,
  requiredShieldRuntime,
  respondShield,
  type ShieldMessageHandlerDeps
} from '@/background/shield/handlers/support'
import type { ShieldMessageType } from '@/background/shield/message-types'
import {
  readShieldConfirmMessage,
  readShieldMessageFlag,
  readShieldOperationId,
  readShieldProviderMessage
} from '@/background/shield/payloads'

type ShieldAccountMessageType = Extract<
  ShieldMessageType,
  | 'shield/account|balances|'
  | 'shield/account|receive-targets|'
  | 'shield/account|confirm|'
  | 'shield/account|operation|'
  | 'shield/account|cancel|'
>

function messageScope(message: { scope?: unknown } | null): unknown {
  return message?.scope
}

export function createShieldAccount(deps: ShieldMessageHandlerDeps) {
  return {
    'shield/account|balances|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ error: 'Unauthorized shield request' })
        return true
      }
      return respondShield(
        'shield/account|balances|',
        Promise.resolve().then(async () => {
          const current = requiredShieldRuntime(deps)
          const provider = readShieldProviderMessage(message)
          const scope = readShieldScope(
            typeof message === 'object' && message !== null ? messageScope(message) : undefined
          )
          if (!scope) throw new Error('Shield account scope is invalid')
          await authorizeShieldAction(current, provider, 'receive', scope)
          return requireShieldAdapter(current, provider).balances(scope, {
            force: readShieldMessageFlag(message, 'force')
          })
        }),
        sendResponse
      )
    },
    'shield/account|receive-targets|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ error: 'Unauthorized shield request' })
        return true
      }
      return respondShield(
        'shield/account|receive-targets|',
        Promise.resolve().then(async () => {
          const current = requiredShieldRuntime(deps)
          const provider = readShieldProviderMessage(message)
          const scope = readShieldScope(
            typeof message === 'object' && message !== null ? messageScope(message) : undefined
          )
          if (!scope) throw new Error('Shield account scope is invalid')
          await authorizeShieldAction(current, provider, 'receive', scope)
          return requireShieldAdapter(current, provider).receiveTargets(scope)
        }),
        sendResponse
      )
    },
    'shield/account|confirm|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ error: 'Unauthorized shield request' })
        return true
      }
      return respondShield(
        'shield/account|confirm|',
        Promise.resolve().then(async () => {
          const current = requiredShieldRuntime(deps)
          const body = readShieldConfirmMessage(message)
          const adapter = requireShieldAdapter(current, body.provider)
          if (body.provider === 'near-confidential') {
            return adapter.extension('confirm', {
              planId: body.reviewId,
              payloadFingerprint: body.payloadFingerprint
            })
          }
          return adapter.confirm(body.reviewId, body.payloadFingerprint)
        }),
        sendResponse
      )
    },
    'shield/account|operation|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ error: 'Unauthorized shield request' })
        return true
      }
      return respondShield(
        'shield/account|operation|',
        Promise.resolve().then(async () => {
          const current = requiredShieldRuntime(deps)
          const provider = readShieldProviderMessage(message)
          return requireShieldAdapter(current, provider).extension('get', {
            planId: readShieldOperationId(message)
          })
        }),
        sendResponse
      )
    },
    'shield/account|cancel|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ error: 'Unauthorized shield request' })
        return true
      }
      return respondShield(
        'shield/account|cancel|',
        Promise.resolve().then(async () => {
          const current = requiredShieldRuntime(deps)
          const provider = readShieldProviderMessage(message)
          await requireShieldAdapter(current, provider).cancel(readShieldOperationId(message))
          return true
        }),
        sendResponse
      )
    }
  } satisfies Record<ShieldAccountMessageType, MessageHandler>
}

export const accountRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'shield/account',
    auth: 'session',
    action: 'balances',
    chain: '',
    handler: 'shield/account|balances|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'shield/account',
    auth: 'session',
    action: 'receive-targets',
    chain: '',
    handler: 'shield/account|receive-targets|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'shield/account',
    auth: 'session',
    action: 'confirm',
    chain: '',
    handler: 'shield/account|confirm|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'shield/account',
    auth: 'session',
    action: 'operation',
    chain: '',
    handler: 'shield/account|operation|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'shield/account',
    auth: 'session',
    action: 'cancel',
    chain: '',
    handler: 'shield/account|cancel|',
    parsed: true,
    keepPayloadAction: false
  }
]

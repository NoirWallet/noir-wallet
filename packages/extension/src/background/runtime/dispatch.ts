import { credentialSession } from '@/background/wallet/session/credential-session'
import type { MessageHandler } from '@/background/message-dispatch'
import {
  getContentScriptSenderOrigin,
  getOwnExtensionSenderContext,
  isRuntimeRecord,
  isTrustedExtensionSender,
  parseTrustedExtensionRuntimeMessage
} from '@/lib/runtime-message-security'
import { NYM_PRIVATE_BROADCAST } from '@/config/nym-private-broadcast'
import { lookupRuntimeRoute, runtimeRouteKey } from './routes'
import { response, runtimeFailure } from './response'

const LOCKED = 'Wallet is locked. Please unlock and try again.'
const UNAUTHORIZED = 'Unauthorized runtime message sender'
const INVALID = 'Invalid or unsupported runtime message'
const RESTARTING = 'Noir Wallet is restarting to apply the network change'

function errorText(value: unknown): string {
  if (typeof value === 'string' && value.length > 0) return value
  if (value instanceof Error && value.message.length > 0) return value.message
  if (
    value &&
    typeof value === 'object' &&
    'message' in value &&
    typeof value.message === 'string'
  ) {
    return value.message.length > 0 ? value.message : 'Request failed'
  }
  return 'Request failed'
}

function normalizeLegacyReply(value: unknown): unknown {
  if (value == null) return null
  if (value instanceof Error || typeof value === 'string') return value
  if (typeof value !== 'object' || Array.isArray(value)) return value
  const record = value as Record<string, unknown>
  if ('error' in record && record.success !== true) {
    if (typeof record.error !== 'string') return runtimeFailure(record)
    if ('errorType' in record || 'txId' in record || 'txIds' in record || 'retryable' in record) {
      return runtimeFailure(record)
    }
    return runtimeFailure(record.error)
  }
  if (record.success === false) return runtimeFailure(errorText(record.error))
  const rest = { ...record }
  delete rest.success
  delete rest.error
  return Object.keys(rest).length === 0 ? null : rest
}

function withRestoredAction(
  message: Record<string, unknown>,
  restoreActionFrom: string | undefined
): Record<string, unknown> {
  if (!restoreActionFrom) return message
  const restored = message[restoreActionFrom]
  const next = { ...message }
  delete next[restoreActionFrom]
  if (restored !== undefined) next.action = restored
  return next
}

export function createRuntimeRouteDispatcher({
  isRestarting,
  prewarmNym
}: {
  readonly isRestarting: () => boolean
  readonly prewarmNym: () => void
}): MessageHandler {
  return (message, sender, sendResponse) => {
    if (
      !isRuntimeRecord(message) ||
      typeof message.type !== 'string' ||
      !message.type.includes('/')
    ) {
      return false
    }
    const route = lookupRuntimeRoute(message.type)
    if (!route) return false

    const extensionId = chrome.runtime.id
    if (
      NYM_PRIVATE_BROADCAST.available &&
      getOwnExtensionSenderContext(sender, extensionId) === 'extension-page'
    ) {
      prewarmNym()
    }
    if (isRestarting() && !(message.type === 'network/settings' && message.action === 'mode')) {
      response(sendResponse, runtimeFailure(RESTARTING))
      return true
    }

    if (route.auth === 'content') {
      if (
        getContentScriptSenderOrigin(sender, extensionId) === null &&
        !isTrustedExtensionSender(sender, extensionId)
      ) {
        response(sendResponse, runtimeFailure(UNAUTHORIZED))
        return true
      }
    } else if (!isTrustedExtensionSender(sender, extensionId)) {
      response(sendResponse, runtimeFailure(UNAUTHORIZED))
      return true
    }

    const action = typeof message.action === 'string' ? message.action : ''
    const chain = typeof message.chain === 'string' ? message.chain : ''
    const exact = route.actions.get(runtimeRouteKey(action, chain))
    const fallback = exact || action === '' ? undefined : route.actions.get(runtimeRouteKey('', ''))
    const target = exact ?? (fallback?.keepPayloadAction ? fallback : undefined)
    if (!target) {
      response(sendResponse, runtimeFailure(INVALID))
      return true
    }

    const run = () => {
      let parsed: Record<string, unknown>
      try {
        parsed = target.parsed ? parseTrustedExtensionRuntimeMessage(message) : { ...message }
        parsed = withRestoredAction(parsed, target.restoreActionFrom)
      } catch {
        response(sendResponse, runtimeFailure(INVALID))
        return true
      }
      return target.handler(parsed, sender, value => {
        response(sendResponse, normalizeLegacyReply(value))
      })
    }

    if (route.auth !== 'session') return run()

    void credentialSession.hasUnlockSession().then(
      active => {
        if (!active) {
          response(sendResponse, runtimeFailure(LOCKED))
          return
        }
        run()
      },
      () => response(sendResponse, runtimeFailure(LOCKED))
    )
    return true
  }
}

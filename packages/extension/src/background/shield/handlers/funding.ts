import type { RuntimeRouteSpec } from '@/background/runtime/bind'
import type { CreateExternalShieldDepositInput } from '@/core/transactions/confidential-funding'
import {
  authorizeShieldAction,
  readIntentScope,
  readShieldScope,
  requireShieldAdapter,
  shieldActionForRequest
} from '@/services/shield/authorization'
import type { PrepareConfidentialFundingInput } from '@/services/shield/dispatch'
import type { ShieldIntent } from '@/services/shield/types'
import type { MessageHandler } from '@/background/message-dispatch'
import {
  isExtensionPage,
  requiredShieldRuntime,
  respondShield,
  type ShieldMessageHandlerDeps
} from '@/background/shield/handlers/support'
import type { ShieldMessageType } from '@/background/shield/message-types'
import {
  readShieldExtensionMessage,
  readShieldMessageFlag,
  readShieldPrepareMessage
} from '@/background/shield/payloads'

type ShieldFundingMessageType = Extract<
  ShieldMessageType,
  'shield/funding|estimate|' | 'shield/funding|prepare|' | 'shield/funding|extension|'
>

function extensionIntent(value: unknown): ShieldIntent | undefined {
  return typeof value === 'object' && value !== null ? (value as ShieldIntent) : undefined
}

export function createShieldFunding(deps: ShieldMessageHandlerDeps) {
  return {
    'shield/funding|estimate|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ error: 'Unauthorized shield request' })
        return true
      }
      return respondShield(
        'shield/funding|estimate|',
        Promise.resolve().then(async () => {
          const coordinator = deps.getCoordinator()
          if (
            coordinator &&
            !coordinator.hasCurrentFundingAssets(message.request as PrepareConfidentialFundingInput)
          ) {
            await deps.refreshNearIntentsProtocolAssets(true)
          }
          const current = requiredShieldRuntime(deps)
          const body = readShieldPrepareMessage(message)
          const scope = readShieldScope(body.request) ?? readIntentScope(body.intent)
          if (!scope) throw new Error('Shield account scope is invalid')
          await authorizeShieldAction(
            current,
            body.provider,
            body.intent?.kind ?? shieldActionForRequest(body.request),
            scope
          )
          return requireShieldAdapter(current, body.provider).extension('preview', {
            request: body.request,
            clusterFeeOnly: readShieldMessageFlag(message, 'clusterFeeOnly')
          })
        }),
        sendResponse
      )
    },
    'shield/funding|prepare|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ error: 'Unauthorized shield request' })
        return true
      }
      return respondShield(
        'shield/funding|prepare|',
        Promise.resolve().then(async () => {
          const coordinator = deps.getCoordinator()
          if (
            coordinator &&
            !coordinator.hasCurrentFundingAssets(message.request as PrepareConfidentialFundingInput)
          ) {
            await deps.refreshNearIntentsProtocolAssets(true)
          }
          const current = requiredShieldRuntime(deps)
          const body = readShieldPrepareMessage(message)
          const scope = readShieldScope(body.request) ?? readIntentScope(body.intent)
          if (!scope) throw new Error('Shield account scope is invalid')
          await authorizeShieldAction(
            current,
            body.provider,
            body.intent?.kind ?? shieldActionForRequest(body.request),
            scope
          )
          return requireShieldAdapter(current, body.provider).extension('prepare', {
            request: body.request,
            intent: body.intent,
            execution: body.execution
          })
        }),
        sendResponse
      )
    },
    'shield/funding|extension|'(message, sender, sendResponse) {
      if (!isExtensionPage(sender)) {
        sendResponse({ error: 'Unauthorized shield request' })
        return true
      }
      return respondShield(
        'shield/funding|extension|',
        Promise.resolve().then(async () => {
          const coordinator = deps.getCoordinator()
          if (
            message.method === 'createExternalDeposit' &&
            coordinator &&
            !coordinator.hasExternalDepositAsset(
              (message.params as { request?: CreateExternalShieldDepositInput }).request
                ?.source as never
            )
          ) {
            await deps.refreshNearIntentsProtocolAssets(true)
          }
          const run = async () => {
            const current = requiredShieldRuntime(deps)
            const body = readShieldExtensionMessage(message)
            const scope =
              readShieldScope(body.params) ??
              readShieldScope(body.params.request) ??
              readShieldScope(body.params.scope) ??
              readIntentScope(extensionIntent(body.params.intent))
            if (scope) {
              const action = extensionIntent(body.params.intent)
                ? (extensionIntent(body.params.intent)?.kind ?? 'send')
                : shieldActionForRequest(body.params.request)
              await authorizeShieldAction(current, body.provider, action, scope)
            }
            return requireShieldAdapter(current, body.provider).extension(body.method, body.params)
          }
          return message.method === 'checkSubmission'
            ? deps.accountContextTransition.runActiveOperation(run)
            : run()
        }),
        sendResponse
      )
    }
  } satisfies Record<ShieldFundingMessageType, MessageHandler>
}

export const fundingRoutes: readonly RuntimeRouteSpec[] = [
  {
    type: 'shield/funding',
    auth: 'session',
    action: 'estimate',
    chain: '',
    handler: 'shield/funding|estimate|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'shield/funding',
    auth: 'session',
    action: 'prepare',
    chain: '',
    handler: 'shield/funding|prepare|',
    parsed: true,
    keepPayloadAction: false
  },
  {
    type: 'shield/funding',
    auth: 'session',
    action: 'extension',
    chain: '',
    handler: 'shield/funding|extension|',
    parsed: true,
    keepPayloadAction: false
  }
]

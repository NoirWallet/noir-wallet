import { ExternalShieldDepositError } from '@/core/transactions/confidential-funding/confidential-external-deposit'
import { developmentErrorArgs } from '@/lib/logger'
import { runtimeFailure } from '@/background/runtime/response'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import type { AccountContextPorts } from '@/ports/runtime/account-context'
import type { ShieldRuntime } from '@/services/shield/runtime'
import type { ConfidentialFundingCoordinator } from '@/services/shield/dispatch'
import type {
  NativeZecIntentsMessageType,
  ShieldMessageType
} from '@/background/shield/message-types'

type SendResponse = (response: unknown) => void

export interface ShieldMessageHandlerDeps {
  readonly getRuntime: () => ShieldRuntime | null
  readonly getCoordinator: () => ConfidentialFundingCoordinator | null
  readonly refreshNearIntentsProtocolAssets: (force: boolean) => Promise<void>
  readonly accountContextTransition: Pick<AccountContextPorts, 'runActiveOperation'>
}

export function isExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  return getOwnExtensionSenderContext(sender, chrome.runtime.id) === 'extension-page'
}

export function requiredShieldRuntime(
  deps: Pick<ShieldMessageHandlerDeps, 'getRuntime'>
): ShieldRuntime {
  const value = deps.getRuntime()
  if (!value) throw new Error('Shield is unavailable in this network')
  return value
}

function respondFailure(
  label: string,
  type: string,
  error: unknown,
  sendResponse: SendResponse,
  fallback: string
): void {
  console.error(
    `[${label}] Request failed`,
    {
      operation: type,
      errorName: error instanceof Error ? error.name : 'UnknownError',
      ...(error instanceof ExternalShieldDepositError ? { failureStage: error.stage } : {})
    },
    ...developmentErrorArgs(error)
  )
  const message = error instanceof Error ? error.message : fallback
  sendResponse(
    runtimeFailure(
      error instanceof ExternalShieldDepositError
        ? { error: message, depositStage: error.stage }
        : message
    )
  )
}

export function respondShield(
  type: ShieldMessageType,
  operation: Promise<unknown>,
  sendResponse: SendResponse
): true {
  void operation.then(
    result => sendResponse(result),
    error => respondFailure('Shield', type, error, sendResponse, 'Shield request failed')
  )
  return true
}

export function respondFunding(
  type: NativeZecIntentsMessageType,
  operation: Promise<unknown>,
  sendResponse: SendResponse
): true {
  void operation.then(
    result => sendResponse(result),
    error =>
      respondFailure(
        'Confidential Funding',
        type,
        error,
        sendResponse,
        'Confidential funding request failed'
      )
  )
  return true
}

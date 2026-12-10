import type { CreateExternalShieldDepositInput } from '@/core/transactions/confidential-funding'
import { ExternalShieldDepositError } from '@/core/transactions/confidential-funding/confidential-external-deposit'
import { developmentErrorArgs } from '@/lib/logger'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import type { AccountContextPorts } from '@/ports/runtime/account-context'
import type {
  ConfidentialFundingCoordinator,
  PrepareConfidentialFundingInput
} from '../providers/near-confidential/background/coordinator'
import { getConfidentialFundingMessageHandler } from '@/services/shield/providers/near-confidential/background/native-zec-swap-messages'
import { isShieldMessageType } from '../messages'
import type { ShieldService } from './shield-service'

/**
 * Routes confidential funding runtime messages. Returns false when the message
 * type is not owned by confidential funding so the caller keeps dispatching.
 */
export function routeConfidentialFundingMessage(
  message: Readonly<Record<string, unknown>> & { readonly type: string },
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void,
  deps: {
    readonly getCoordinator: () => ConfidentialFundingCoordinator | null
    readonly refreshNearIntentsProtocolAssets: (force: boolean) => Promise<void>
    readonly accountContextTransition: Pick<AccountContextPorts, 'runActiveOperation'>
  }
): boolean {
  const handler = getConfidentialFundingMessageHandler(message.type)
  if (!handler) return false
  if (
    (message.type === 'PREPARE_NATIVE_ZEC_INTENTS_SWAP' ||
      message.type === 'GET_NATIVE_ZEC_INTENTS_SWAP' ||
      message.type === 'GET_NATIVE_ZEC_INTENTS_SWAP_STATUS' ||
      message.type === 'CANCEL_NATIVE_ZEC_INTENTS_SWAP') &&
    getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page'
  ) {
    sendResponse({ error: 'Unauthorized native ZEC Intents Swap request' })
    return true
  }
  const coordinator = deps.getCoordinator()
  if (!coordinator) {
    sendResponse({ error: 'Confidential funding is unavailable in this network' })
    return true
  }
  const operation = Promise.resolve().then(async () => {
    const currentCoordinator = deps.getCoordinator()
    if (!currentCoordinator) throw new Error('Confidential funding is unavailable in this network')
    return handler(
      {
        coordinator: currentCoordinator,
        accountContextTransition: deps.accountContextTransition
      },
      message as never
    )
  })
  void operation
    .then(result => sendResponse({ result }))
    .catch(error => {
      console.error(
        '[Confidential Funding] Request failed',
        {
          operation: message.type,
          errorName: error instanceof Error ? error.name : 'UnknownError',
          ...(error instanceof ExternalShieldDepositError ? { failureStage: error.stage } : {})
        },
        ...developmentErrorArgs(error)
      )
      sendResponse({
        error: error instanceof Error ? error.message : 'Confidential funding request failed',
        ...(error instanceof ExternalShieldDepositError ? { depositStage: error.stage } : {})
      })
    })
  return true
}

export function routeShieldServiceMessage(
  message: Readonly<Record<string, unknown>> & { readonly type: string },
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void,
  deps: {
    readonly getService: () => ShieldService | null
    readonly getCoordinator: () => ConfidentialFundingCoordinator | null
    readonly refreshNearIntentsProtocolAssets: (force: boolean) => Promise<void>
    readonly accountContextTransition: {
      runActiveOperation: <T>(operation: () => Promise<T>) => Promise<T>
    }
  }
): boolean {
  if (!isShieldMessageType(message.type)) return false
  if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') {
    sendResponse({ error: 'Unauthorized shield request' })
    return true
  }
  const operation = Promise.resolve().then(async () => {
    const coordinator = deps.getCoordinator()
    if (
      message.type === 'SHIELD_EXTENSION' &&
      message.method === 'createExternalDeposit' &&
      coordinator &&
      !coordinator.hasExternalDepositAsset(
        (message.params as { request?: CreateExternalShieldDepositInput }).request?.source as never
      )
    ) {
      await deps.refreshNearIntentsProtocolAssets(true)
    }
    if (
      (message.type === 'SHIELD_ESTIMATE' || message.type === 'SHIELD_PREPARE') &&
      coordinator &&
      !coordinator.hasCurrentFundingAssets(message.request as PrepareConfidentialFundingInput)
    ) {
      await deps.refreshNearIntentsProtocolAssets(true)
    }
    const service = deps.getService()
    if (!service) throw new Error('Shield is unavailable in this network')
    const run = () => service.handle(message.type as never, message)
    return message.type === 'SHIELD_EXTENSION' && message.method === 'checkSubmission'
      ? deps.accountContextTransition.runActiveOperation(run)
      : run()
  })
  void operation
    .then(result => sendResponse({ success: true, result }))
    .catch(error => {
      console.error(
        '[Shield] Request failed',
        {
          operation: message.type,
          errorName: error instanceof Error ? error.name : 'UnknownError',
          ...(error instanceof ExternalShieldDepositError ? { failureStage: error.stage } : {})
        },
        ...developmentErrorArgs(error)
      )
      sendResponse({
        error: error instanceof Error ? error.message : 'Shield request failed',
        ...(error instanceof ExternalShieldDepositError ? { depositStage: error.stage } : {})
      })
    })
  return true
}

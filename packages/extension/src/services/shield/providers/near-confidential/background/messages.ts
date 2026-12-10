import type {
  CreateExternalShieldDepositInput,
  ExternalShieldDepositScope
} from '@/core/transactions/confidential-funding'
import type { PrepareNativeZecIntentsSwapInput } from '@/core/transactions/native-zec-intents-swap'
import type { ConfidentialFundingCoordinator, PrepareConfidentialFundingInput } from './coordinator'
import { ExternalShieldDepositError } from '@/core/transactions/confidential-funding/confidential-external-deposit'
import { developmentErrorArgs } from '@/lib/logger'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { useWalletStore } from '@/store/wallet-store'
import type { MessageHandlers, MessageHandler } from '@/background/message-dispatch'
import { readNativeZecIntentsSwapStatus } from '@/background/swap/native-zec-intents-swap'
import { accountContextTransition } from '@/background/wallet/account-context-transition'

interface FundingRuntime {
  readonly getCoordinator: () => ConfidentialFundingCoordinator | null
  readonly refreshIntentsProtocolAssets: (force: boolean) => Promise<void>
}

type SenderPolicy = 'native-zec' | 'funding'

const unavailable = 'Confidential funding is unavailable in this network'

interface PrepareMessage {
  readonly request: PrepareConfidentialFundingInput
}

interface NativeZecQuoteMessage {
  readonly quoteId: string
}

interface PlanMessage {
  readonly planId: string
}

interface ExternalDepositMessage {
  readonly depositId: string
  readonly force?: boolean
}

export function createConfidentialFundingHandlers(runtime: FundingRuntime) {
  const hasFundingAssets = (coordinator: ConfidentialFundingCoordinator, message: PrepareMessage) =>
    coordinator.hasCurrentFundingAssets(message.request)

  return {
    PREPARE_NATIVE_ZEC_INTENTS_SWAP: route(
      (coordinator, message: Readonly<{ request: PrepareNativeZecIntentsSwapInput }>) =>
        coordinator.prepareNativeZecIntentsSwap(message.request),
      { sender: 'native-zec' }
    ),
    GET_NATIVE_ZEC_INTENTS_SWAP: route(
      (coordinator, message: NativeZecQuoteMessage) =>
        coordinator.getNativeZecIntentsSwap(message.quoteId),
      { sender: 'native-zec' }
    ),
    GET_NATIVE_ZEC_INTENTS_SWAP_STATUS: route(
      async (coordinator, message: NativeZecQuoteMessage) => {
        const { currentNetwork, currentWalletId, currentAccountId } = useWalletStore.getState()
        if (!currentWalletId || !currentAccountId) return null
        const review = await coordinator.getNativeZecIntentsSwap(message.quoteId)
        return readNativeZecIntentsSwapStatus(review.quoteBinding, {
          network: currentNetwork,
          walletId: currentWalletId,
          accountId: currentAccountId
        })
      },
      { sender: 'native-zec' }
    ),
    CANCEL_NATIVE_ZEC_INTENTS_SWAP: route(
      (coordinator, message: NativeZecQuoteMessage) =>
        coordinator.cancelNativeZecIntentsSwap(message.quoteId),
      { sender: 'native-zec' }
    ),
    PREPARE_CONFIDENTIAL_FUNDING: route(
      (coordinator, message: PrepareMessage) =>
        coordinator.prepare(message.request, { recoverSoftwareAuthorization: true }),
      { sender: 'funding', hasCurrentAssets: hasFundingAssets }
    ),
    PREVIEW_CONFIDENTIAL_FUNDING: route(
      (coordinator, message: PrepareMessage & Readonly<{ clusterFeeOnly?: boolean }>) =>
        message.clusterFeeOnly
          ? coordinator.preview(message.request, true)
          : coordinator.preview(message.request),
      { hasCurrentAssets: hasFundingAssets }
    ),
    CREATE_EXTERNAL_SHIELD_DEPOSIT: route(
      (coordinator, message: Readonly<{ request: CreateExternalShieldDepositInput }>) =>
        coordinator.createExternalDeposit(message.request),
      {
        hasCurrentAssets: (coordinator, message) =>
          coordinator.hasExternalDepositAsset(message.request.source)
      }
    ),
    GET_EXTERNAL_SHIELD_DEPOSIT: route((coordinator, message: ExternalDepositMessage) =>
      coordinator.getExternalDeposit(message.depositId)
    ),
    LIST_EXTERNAL_SHIELD_DEPOSITS: route(
      (coordinator, message: Readonly<{ scope: ExternalShieldDepositScope }>) =>
        coordinator.listExternalDeposits(message.scope)
    ),
    REFRESH_EXTERNAL_SHIELD_DEPOSIT: route((coordinator, message: ExternalDepositMessage) =>
      coordinator.refreshExternalDeposit(message.depositId, message.force !== false)
    ),
    CONFIRM_CONFIDENTIAL_FUNDING: route(
      (coordinator, message: PlanMessage & Readonly<{ payloadFingerprint: string }>) =>
        coordinator.confirm(message.planId, message.payloadFingerprint)
    ),
    GET_CONFIDENTIAL_FUNDING: route((coordinator, message: PlanMessage) =>
      coordinator.getPlan(message.planId)
    ),
    CHECK_CONFIDENTIAL_FUNDING_SUBMISSION: route(
      (coordinator, message: PlanMessage) =>
        accountContextTransition.runActiveOperation(() =>
          coordinator.checkSubmission(message.planId)
        ),
      { sender: 'funding' }
    ),
    ENSURE_CONFIDENTIAL_DEPOSIT_ORDER_STATUS: route(
      (coordinator, message: PlanMessage) => coordinator.ensureDepositOrderStatus(message.planId),
      { sender: 'funding' }
    ),
    CANCEL_CONFIDENTIAL_FUNDING: route(async (coordinator, message: PlanMessage) => {
      await coordinator.cancel(message.planId)
      return true
    })
  } satisfies MessageHandlers

  function route<Payload>(
    operation: (coordinator: ConfidentialFundingCoordinator, message: Payload) => unknown,
    options?: {
      readonly sender?: SenderPolicy
      readonly hasCurrentAssets?: (
        coordinator: ConfidentialFundingCoordinator,
        message: Payload
      ) => boolean
    }
  ): MessageHandler<Payload & { readonly type: string }> {
    return (message, sender, sendResponse) => {
      const isExtensionPage = () =>
        getOwnExtensionSenderContext(sender, chrome.runtime.id) === 'extension-page'
      if (options?.sender === 'native-zec' && !isExtensionPage()) {
        sendResponse({ error: 'Unauthorized native ZEC Intents Swap request' })
        return true
      }
      const coordinator = runtime.getCoordinator()
      if (!coordinator) {
        sendResponse({ error: unavailable })
        return true
      }
      if (options?.sender === 'funding' && !isExtensionPage()) {
        sendResponse({ error: 'Unauthorized confidential funding request' })
        return true
      }
      const request = Promise.resolve().then(async () => {
        if (options?.hasCurrentAssets && !options.hasCurrentAssets(coordinator, message)) {
          await runtime.refreshIntentsProtocolAssets(true)
        }
        const currentCoordinator = runtime.getCoordinator()
        if (!currentCoordinator) throw new Error(unavailable)
        return operation(currentCoordinator, message)
      })
      void request
        .then(result => sendResponse({ result }))
        .catch(error => {
          const depositStage = error instanceof ExternalShieldDepositError ? error.stage : undefined
          console.error(
            '[Confidential Funding] Request failed',
            {
              operation: message.type,
              errorName: error instanceof Error ? error.name : 'UnknownError',
              ...(depositStage !== undefined ? { failureStage: depositStage } : {})
            },
            ...developmentErrorArgs(error)
          )
          sendResponse({
            error: error instanceof Error ? error.message : 'Confidential funding request failed',
            ...(depositStage !== undefined ? { depositStage } : {})
          })
        })
      return true
    }
  }
}

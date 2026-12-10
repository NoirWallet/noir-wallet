import type { AccountContextPorts } from '@/ports/runtime/account-context'
import type { ConfidentialFundingCoordinator } from './coordinator'
import { useWalletStore } from '@/store/wallet-store'
import type { PrepareNativeZecNearIntentsSwapInput } from '@/services/clients/near-intents/native-zec-swap'
import { readNativeZecNearIntentsSwapStatus } from '@/services/swap/background/near-intents'

interface FundingContext {
  readonly coordinator: ConfidentialFundingCoordinator
  readonly accountContextTransition: Pick<AccountContextPorts, 'runActiveOperation'>
}

const handlers = {
  PREPARE_NATIVE_ZEC_INTENTS_SWAP: (
    { coordinator }: FundingContext,
    message: Readonly<{ request: PrepareNativeZecNearIntentsSwapInput }>
  ) => coordinator.prepareNativeZecNearIntentsSwap(message.request),
  GET_NATIVE_ZEC_INTENTS_SWAP: (
    { coordinator }: FundingContext,
    message: Readonly<{ quoteId: string }>
  ) => coordinator.getNativeZecNearIntentsSwap(message.quoteId),
  GET_NATIVE_ZEC_INTENTS_SWAP_STATUS: async (
    { coordinator }: FundingContext,
    message: Readonly<{ quoteId: string }>
  ) => {
    const { currentNetwork, currentWalletId, currentAccountId } = useWalletStore.getState()
    if (!currentWalletId || !currentAccountId) return null
    const review = await coordinator.getNativeZecNearIntentsSwap(message.quoteId)
    return readNativeZecNearIntentsSwapStatus(review.quoteBinding, {
      network: currentNetwork,
      walletId: currentWalletId,
      accountId: currentAccountId
    })
  },
  CANCEL_NATIVE_ZEC_INTENTS_SWAP: (
    { coordinator }: FundingContext,
    message: Readonly<{ quoteId: string }>
  ) => coordinator.cancelNativeZecNearIntentsSwap(message.quoteId)
}

export function getConfidentialFundingMessageHandler(type: string) {
  if (!Object.prototype.hasOwnProperty.call(handlers, type)) return null
  return handlers[type as keyof typeof handlers]
}

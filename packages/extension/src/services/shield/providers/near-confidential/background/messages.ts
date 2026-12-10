import type { AccountContextTransitionCoordinator } from '@/background/account-context-transition'
import type { PrepareNativeZecIntentsSwapInput } from '@/core/services/native-zec-intents-swap'
import type { ConfidentialFundingCoordinator } from './coordinator'
import { useWalletStore } from '@/store/wallet-store'
import { readNativeZecIntentsSwapStatus } from '@/background/native-zec-intents-swap'

interface FundingContext {
  readonly coordinator: ConfidentialFundingCoordinator
  readonly accountContextTransition: Pick<AccountContextTransitionCoordinator, 'runActiveOperation'>
}

const handlers = {
  PREPARE_NATIVE_ZEC_INTENTS_SWAP: (
    { coordinator }: FundingContext,
    message: Readonly<{ request: PrepareNativeZecIntentsSwapInput }>
  ) => coordinator.prepareNativeZecIntentsSwap(message.request),
  GET_NATIVE_ZEC_INTENTS_SWAP: (
    { coordinator }: FundingContext,
    message: Readonly<{ quoteId: string }>
  ) => coordinator.getNativeZecIntentsSwap(message.quoteId),
  GET_NATIVE_ZEC_INTENTS_SWAP_STATUS: async (
    { coordinator }: FundingContext,
    message: Readonly<{ quoteId: string }>
  ) => {
    const { currentNetwork, currentWalletId, currentAccountId } = useWalletStore.getState()
    if (!currentWalletId || !currentAccountId) return null
    const review = await coordinator.getNativeZecIntentsSwap(message.quoteId)
    return readNativeZecIntentsSwapStatus(review.quoteBinding, {
      network: currentNetwork,
      walletId: currentWalletId,
      accountId: currentAccountId
    })
  },
  CANCEL_NATIVE_ZEC_INTENTS_SWAP: (
    { coordinator }: FundingContext,
    message: Readonly<{ quoteId: string }>
  ) => coordinator.cancelNativeZecIntentsSwap(message.quoteId)
}

export function getConfidentialFundingMessageHandler(type: string) {
  if (!Object.prototype.hasOwnProperty.call(handlers, type)) return null
  return handlers[type as keyof typeof handlers]
}

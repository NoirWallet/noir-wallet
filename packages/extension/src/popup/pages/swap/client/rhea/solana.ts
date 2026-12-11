import type { RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type {
  RheaSwapSignedOrderResult,
  RheaSwapSolanaTransactionReview
} from '@/services/swap/providers/rhea/model'
import {
  parseRheaSwapSignedOrderResult,
  parseRheaSwapSolanaTransactionReview
} from '@/services/swap/providers/rhea/runtime'
import { assertAccepted, unwrap, type RuntimeMessenger } from './transport'

export function createSolanaClient(send: RuntimeMessenger) {
  return Object.freeze({
    prepareSolanaTransaction: async (
      quoteHandle: string,
      binding: RheaSwapTransactionBinding
    ): Promise<RheaSwapSolanaTransactionReview> =>
      unwrap(
        await send({ type: 'swap/solana', action: 'prepare', quoteHandle, binding }),
        parseRheaSwapSolanaTransactionReview
      ),
    confirmSolanaTransaction: async (
      quoteHandle: string,
      payloadFingerprint: string
    ): Promise<RheaSwapSignedOrderResult> =>
      unwrap(
        await send({ type: 'swap/solana', action: 'confirm', quoteHandle, payloadFingerprint }),
        parseRheaSwapSignedOrderResult
      ),
    cancelSolanaTransaction: async (quoteHandle: string): Promise<void> => {
      const response = await send({ type: 'swap/solana', action: 'cancel', quoteHandle })
      assertAccepted(response, 'Could not cancel the Solana transaction.')
    }
  })
}

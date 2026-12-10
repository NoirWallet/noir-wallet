import type { RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type { RheaSwapSignedOrderResult, RheaSwapSolanaTransactionReview } from '../model'
import { parseRheaSwapSignedOrderResult, parseRheaSwapSolanaTransactionReview } from '../runtime'
import { assertAccepted, unwrap, type RuntimeMessenger } from './transport'

export function createSolanaClient(send: RuntimeMessenger) {
  return Object.freeze({
    prepareSolanaTransaction: async (
      quoteHandle: string,
      binding: RheaSwapTransactionBinding
    ): Promise<RheaSwapSolanaTransactionReview> =>
      unwrap(
        await send({ type: 'PREPARE_RHEA_SWAP_SOLANA', quoteHandle, binding }),
        parseRheaSwapSolanaTransactionReview
      ),
    confirmSolanaTransaction: async (
      quoteHandle: string,
      payloadFingerprint: string
    ): Promise<RheaSwapSignedOrderResult> =>
      unwrap(
        await send({ type: 'CONFIRM_RHEA_SWAP_SOLANA', quoteHandle, payloadFingerprint }),
        parseRheaSwapSignedOrderResult
      ),
    cancelSolanaTransaction: async (quoteHandle: string): Promise<void> => {
      const response = await send({ type: 'CANCEL_RHEA_SWAP_SOLANA', quoteHandle })
      assertAccepted(response, 'Could not cancel the Solana transaction.')
    }
  })
}

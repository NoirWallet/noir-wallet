import type { RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type {
  RheaSwapEvmSignaturePlan,
  RheaSwapEvmSignatureReview,
  RheaSwapEvmTransactionPlan,
  RheaSwapSignedOrderResult
} from '@/services/swap/providers/rhea/model'
import {
  parseRheaSwapEvmSignaturePlan,
  parseRheaSwapEvmSignatureReview,
  parseRheaSwapEvmTransactionPlan,
  parseRheaSwapSignedOrderResult
} from '@/services/swap/providers/rhea/runtime'
import { assertAccepted, unwrap, type RuntimeMessenger } from './transport'

export function createEvmClient(send: RuntimeMessenger) {
  return Object.freeze({
    getEvmTransactionPlan: async (quoteHandle: string): Promise<RheaSwapEvmTransactionPlan> =>
      unwrap(
        await send({ type: 'swap/evm', action: 'plan', quoteHandle }),
        parseRheaSwapEvmTransactionPlan
      ),
    getEvmSignaturePlan: async (quoteHandle: string): Promise<RheaSwapEvmSignaturePlan> =>
      unwrap(
        await send({ type: 'swap/signature', action: 'plan', chain: 'evm', quoteHandle }),
        parseRheaSwapEvmSignaturePlan
      ),
    prepareEvmSignature: async (
      quoteHandle: string,
      binding: RheaSwapTransactionBinding,
      executionMode: 'main' | 'private' = 'main'
    ): Promise<RheaSwapEvmSignatureReview> =>
      unwrap(
        await send({
          type: 'swap/signature',
          action: 'prepare',
          chain: 'evm',
          quoteHandle,
          binding,
          executionMode
        }),
        parseRheaSwapEvmSignatureReview
      ),
    confirmEvmSignature: async (
      quoteHandle: string,
      payloadFingerprint: string
    ): Promise<RheaSwapSignedOrderResult> =>
      unwrap(
        await send({
          type: 'swap/signature',
          action: 'confirm',
          chain: 'evm',
          quoteHandle,
          payloadFingerprint
        }),
        parseRheaSwapSignedOrderResult
      ),
    cancelEvmSignature: async (quoteHandle: string): Promise<void> => {
      const response = await send({
        type: 'swap/signature',
        action: 'cancel',
        chain: 'evm',
        quoteHandle
      })
      assertAccepted(response, 'Could not cancel the swap signature.')
    }
  })
}

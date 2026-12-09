import type { RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type {
  RheaSwapEvmSignaturePlan,
  RheaSwapEvmSignatureReview,
  RheaSwapEvmTransactionPlan,
  RheaSwapSignedOrderResult
} from '../model'
import {
  parseRheaSwapEvmSignaturePlan,
  parseRheaSwapEvmSignatureReview,
  parseRheaSwapEvmTransactionPlan,
  parseRheaSwapSignedOrderResult
} from '../runtime'
import { assertAccepted, unwrap, type RuntimeMessenger } from './transport'

export function createEvmClient(send: RuntimeMessenger) {
  return Object.freeze({
    getEvmTransactionPlan: async (quoteHandle: string): Promise<RheaSwapEvmTransactionPlan> =>
      unwrap(
        await send({ type: 'GET_RHEA_SWAP_EVM_PLAN', quoteHandle }),
        parseRheaSwapEvmTransactionPlan
      ),
    getEvmSignaturePlan: async (quoteHandle: string): Promise<RheaSwapEvmSignaturePlan> =>
      unwrap(
        await send({ type: 'GET_RHEA_SWAP_EVM_SIGNATURE_PLAN', quoteHandle }),
        parseRheaSwapEvmSignaturePlan
      ),
    prepareEvmSignature: async (
      quoteHandle: string,
      binding: RheaSwapTransactionBinding,
      executionMode: 'main' | 'private' = 'main'
    ): Promise<RheaSwapEvmSignatureReview> =>
      unwrap(
        await send({
          type: 'PREPARE_RHEA_SWAP_EVM_SIGNATURE',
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
          type: 'CONFIRM_RHEA_SWAP_EVM_SIGNATURE',
          quoteHandle,
          payloadFingerprint
        }),
        parseRheaSwapSignedOrderResult
      ),
    cancelEvmSignature: async (quoteHandle: string): Promise<void> => {
      const response = await send({ type: 'CANCEL_RHEA_SWAP_EVM_SIGNATURE', quoteHandle })
      assertAccepted(response, 'Could not cancel the swap signature.')
    }
  })
}

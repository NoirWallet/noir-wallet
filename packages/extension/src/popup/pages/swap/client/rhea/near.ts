import type { RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type {
  RheaSwapNearTransactionBatchReview,
  RheaSwapSignedOrderResult
} from '@/services/swap/providers/rhea/model'
import {
  parseRheaSwapNearTransactionBatchReview,
  parseRheaSwapSignedOrderResult
} from '@/services/swap/providers/rhea/runtime'
import { assertAccepted, unwrap, type RuntimeMessenger } from './transport'

function parseNearDirectNativeHold(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('RHEA Swap NEAR native hold is invalid')
  }
  const holdRaw = Reflect.get(value, 'holdRaw')
  if (typeof holdRaw !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(holdRaw)) {
    throw new Error('RHEA Swap NEAR native hold is invalid')
  }
  return holdRaw
}

function parseNearDirectNetworkFee(value: unknown): string {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('RHEA Swap NEAR network fee is invalid')
  }
  const networkFeeRaw = Reflect.get(value, 'networkFeeRaw')
  if (typeof networkFeeRaw !== 'string' || !/^(?:0|[1-9][0-9]*)$/.test(networkFeeRaw)) {
    throw new Error('RHEA Swap NEAR network fee is invalid')
  }
  return networkFeeRaw
}

export function createNearClient(send: RuntimeMessenger) {
  return Object.freeze({
    prepareNearTransactionBatch: async (
      quoteHandle: string,
      binding: RheaSwapTransactionBinding
    ): Promise<RheaSwapNearTransactionBatchReview> =>
      unwrap(
        await send({ type: 'swap/near', action: 'prepare', quoteHandle, binding }),
        parseRheaSwapNearTransactionBatchReview
      ),
    readNearDirectNativeHold: async (quoteHandle: string, sender: string): Promise<string> =>
      unwrap(
        await send({ type: 'swap/near', action: 'native-hold', quoteHandle, sender }),
        parseNearDirectNativeHold
      ),
    readNearDirectNetworkFee: async (quoteHandle: string, sender: string): Promise<string> =>
      unwrap(
        await send({ type: 'swap/near', action: 'network-fee', quoteHandle, sender }),
        parseNearDirectNetworkFee
      ),
    confirmNearTransactionBatch: async (
      quoteHandle: string,
      payloadFingerprint: string
    ): Promise<RheaSwapSignedOrderResult> =>
      unwrap(
        await send({ type: 'swap/near', action: 'confirm', quoteHandle, payloadFingerprint }),
        parseRheaSwapSignedOrderResult
      ),
    cancelNearTransactionBatch: async (quoteHandle: string): Promise<void> => {
      const response = await send({ type: 'swap/near', action: 'cancel', quoteHandle })
      assertAccepted(response, 'Could not cancel the NEAR transactions.')
    }
  })
}

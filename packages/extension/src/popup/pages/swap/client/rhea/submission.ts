import type {
  RheaSwapOrderStatusView,
  RheaSwapSubmissionView
} from '@/services/swap/providers/rhea/model'
import {
  parseRheaSwapOrderStatusView,
  parseRheaSwapSubmissionView
} from '@/services/swap/providers/rhea/runtime'
import { assertAccepted, unwrap, type RuntimeMessenger } from './transport'

export function createSubmissionClient(send: RuntimeMessenger) {
  return Object.freeze({
    recordTransactionSubmission: async (
      quoteHandle: string,
      sourceHash: string
    ): Promise<RheaSwapSubmissionView> =>
      unwrap(
        await send({ type: 'swap/submission', action: 'record', quoteHandle, sourceHash }),
        parseRheaSwapSubmissionView
      ),
    reportSubmission: async (quoteHandle: string): Promise<RheaSwapSubmissionView> =>
      unwrap(
        await send({ type: 'swap/submission', action: 'report', quoteHandle }),
        parseRheaSwapSubmissionView
      ),
    getOrderStatus: async (quoteHandle: string): Promise<RheaSwapOrderStatusView> =>
      unwrap(
        await send({ type: 'swap/submission', action: 'status', quoteHandle }),
        parseRheaSwapOrderStatusView
      ),
    startMonitoring: async (transaction: {
      readonly quoteHandle: string
      readonly accountKey: string
      readonly walletId: string
      readonly accountId: string
      readonly transactionId: string
      readonly isCrossChain: boolean
      readonly destinationAsset?: string
      readonly destinationChain?: string
    }): Promise<void> => {
      const response = await send({ type: 'swap/submission', action: 'monitor', transaction })
      assertAccepted(response, 'Could not start tracking the swap.')
    }
  })
}

import type { RheaSwapOrderStatusView, RheaSwapSubmissionView } from '../model'
import { parseRheaSwapOrderStatusView, parseRheaSwapSubmissionView } from '../runtime'
import { assertAccepted, unwrap, type RuntimeMessenger } from './transport'

export function createSubmissionClient(send: RuntimeMessenger) {
  return Object.freeze({
    recordTransactionSubmission: async (
      quoteHandle: string,
      sourceHash: string
    ): Promise<RheaSwapSubmissionView> =>
      unwrap(
        await send({ type: 'RECORD_RHEA_SWAP_SUBMISSION', quoteHandle, sourceHash }),
        parseRheaSwapSubmissionView
      ),
    reportSubmission: async (quoteHandle: string): Promise<RheaSwapSubmissionView> =>
      unwrap(
        await send({ type: 'REPORT_RHEA_SWAP_SUBMISSION', quoteHandle }),
        parseRheaSwapSubmissionView
      ),
    getOrderStatus: async (quoteHandle: string): Promise<RheaSwapOrderStatusView> =>
      unwrap(
        await send({ type: 'GET_RHEA_SWAP_ORDER_STATUS', quoteHandle }),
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
      const response = await send({ type: 'START_RHEA_SWAP_MONITOR', transaction })
      assertAccepted(response, 'Could not start tracking the swap.')
    }
  })
}

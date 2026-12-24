import { InsufficientBalanceError } from '@/lib/errors'
import {
  nearWalletClient,
  type NearTransferIntent,
  type NearWalletClient
} from '@/popup/services/near-wallet-client'
import type { QuoteDepositMaximum } from '@/popup/services/quote-deposit-transfer-client'

const UNSIGNED_AMOUNT = /^(?:0|[1-9][0-9]*)$/

/**
 * Native Max for a PEA transfer. Public estimateMaximum prepares a Main-account
 * transfer, so this probes the Incognito direct-transfer path instead.
 */
export async function estimateNearIncognitoDirectMaximum(
  input: {
    readonly assetId: string
    readonly recipient: string
    readonly availableRaw: string
  },
  client: Pick<
    NearWalletClient,
    'prepareIncognitoDirectTransfer' | 'rejectTransfer'
  > = nearWalletClient
): Promise<QuoteDepositMaximum> {
  if (!UNSIGNED_AMOUNT.test(input.availableRaw) || BigInt(input.availableRaw) <= 0n) {
    throw new InsufficientBalanceError('NEAR')
  }
  const intent: NearTransferIntent = {
    assetId: input.assetId,
    recipient: input.recipient,
    amountRaw: '1'
  }
  const review = await client.prepareIncognitoDirectTransfer(intent)
  try {
    const feeRaw = review.debit.maximumFeeRaw
    const displayedFeeRaw = review.graph.root.intent?.networkFee?.amountRaw ?? feeRaw
    if (!UNSIGNED_AMOUNT.test(feeRaw) || !UNSIGNED_AMOUNT.test(displayedFeeRaw)) {
      throw new Error('The maximum estimate has no valid network fee')
    }
    const amountRaw =
      BigInt(input.availableRaw) - BigInt(feeRaw) - BigInt(review.debit.storageReserveRaw)
    if (amountRaw <= 0n) throw new InsufficientBalanceError('NEAR')
    return Object.freeze({
      amountRaw: amountRaw.toString(),
      networkFeeRaw: displayedFeeRaw,
      networkFeeSymbol: 'NEAR',
      networkFeeDecimals: 24
    })
  } finally {
    await client.rejectTransfer(review.graph.root.id)
  }
}

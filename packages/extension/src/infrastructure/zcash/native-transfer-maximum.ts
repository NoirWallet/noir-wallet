import type { WebWallet } from '../../wasm/zcash/zcash_wallet_wasm'
import { isRecord, isZatsString, parseTransferEstimate } from '../../core/zcash/transfer-result.ts'

type NativeTransferRequest = {
  accountId: number
  to: string
  memo?: Uint8Array
  feeRate: bigint
  fundingSource: 'transparent' | 'shielded'
}

type NativeMaximumWallet = Pick<
  WebWallet,
  'estimate_pczt_max_transparent_transfer' | 'estimate_pczt_max_transfer'
>

export async function estimateNativeTransferMaximum(
  wallet: NativeMaximumWallet,
  request: NativeTransferRequest
): Promise<{ maxAmountZats: string; feeZats: string }> {
  const { accountId, to, memo, feeRate, fundingSource } = request
  const estimate: unknown = await (fundingSource === 'transparent'
    ? wallet.estimate_pczt_max_transparent_transfer(accountId, to, memo, feeRate)
    : wallet.estimate_pczt_max_transfer(accountId, to, memo, feeRate))
  if (
    !isRecord(estimate) ||
    !isZatsString(estimate.maxAmountZats) ||
    !isZatsString(estimate.feeZats)
  ) {
    throw new Error('Invalid max-transfer estimate returned by WASM')
  }
  return { maxAmountZats: estimate.maxAmountZats, feeZats: estimate.feeZats }
}

export async function quoteNativeTransferMaximum(
  wallet: NativeMaximumWallet & Pick<WebWallet, 'estimate_transfer'>,
  request: NativeTransferRequest & { expiryDeltaBlocks: number }
) {
  const { maxAmountZats } = await estimateNativeTransferMaximum(wallet, request)
  const { accountId, to, memo, feeRate, fundingSource, expiryDeltaBlocks } = request
  const estimate = parseTransferEstimate(
    await wallet.estimate_transfer(
      accountId,
      to,
      BigInt(maxAmountZats),
      fundingSource,
      memo,
      feeRate,
      expiryDeltaBlocks
    ),
    Number(feeRate)
  )
  if (estimate.amountZats !== maxAmountZats || !estimate.quoteId) {
    throw new Error('Invalid native Max quote returned by WASM')
  }
  return { maxAmountZats, feeZats: estimate.feeZats, quoteId: estimate.quoteId }
}

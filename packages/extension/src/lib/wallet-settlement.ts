import type { ZcashBalance } from '@/types'

export function needsReceiveBalanceRefresh(
  balance: ZcashBalance | null,
  balanceHeight: number | undefined,
  targetHeight: number
): boolean {
  return (
    Number(balance?.pending?.transparent) > 0 ||
    (targetHeight > 0 && Number(balance?.pending?.shielded) > 0) ||
    (balanceHeight != null && balanceHeight < targetHeight)
  )
}

export function isWalletSettlementComplete(
  caughtUp: boolean,
  scannedHeight: number,
  requiredScanHeight?: number
): boolean {
  return caughtUp && (requiredScanHeight == null || scannedHeight >= requiredScanHeight)
}

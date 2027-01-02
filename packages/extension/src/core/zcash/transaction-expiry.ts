import { ZcashSyncRequiredError } from './transfer-result'

// Preserve the previous stale-wallet bound independently of the proving window.
const MAX_ONE_CLICK_WALLET_LAG_BLOCKS = 35
const MAX_BONSAI_TIP_DRIFT_BLOCKS = 1

function isBlockHeight(height: number): boolean {
  return Number.isSafeInteger(height) && height > 0 && height <= 0xffffffff
}

export function assertBonsaiExpiryReady(
  summary: { chain_tip_height: number; fully_scanned_height: number } | null,
  primaryTip: number
): void {
  if (
    !summary ||
    !isBlockHeight(summary.chain_tip_height) ||
    !isBlockHeight(primaryTip) ||
    summary.fully_scanned_height !== summary.chain_tip_height ||
    Math.abs(summary.chain_tip_height - primaryTip) > MAX_BONSAI_TIP_DRIFT_BLOCKS
  ) {
    throw new ZcashSyncRequiredError()
  }
}

export function resolveOneClickExpiryDeltaBlocks(
  walletTip: number,
  networkTip: number,
  baseDeltaBlocks: number
): number {
  if (!isBlockHeight(walletTip) || !isBlockHeight(networkTip)) {
    throw new ZcashSyncRequiredError()
  }
  if (!Number.isSafeInteger(baseDeltaBlocks) || baseDeltaBlocks <= 0 || baseDeltaBlocks > 120) {
    throw new Error('Invalid transaction expiry window')
  }
  const gap = Math.max(0, networkTip - walletTip)
  if (gap > MAX_ONE_CLICK_WALLET_LAG_BLOCKS) {
    throw new ZcashSyncRequiredError()
  }
  return baseDeltaBlocks + gap
}

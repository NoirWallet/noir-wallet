import type { Network, Transaction } from '@/types'
import { wasmTxidToHex } from '../../lib/bytes'
import type { WasmTransactionEntry } from '../worker/types'

export const ZCASH_NEW_WALLET_REORG_BUFFER = 100

const SAPLING_ACTIVATION_HEIGHT: Record<Network, number> = {
  mainnet: 419_200,
  testnet: 280_000
}

const MAX_ZCASH_BLOCK_HEIGHT = 0xffffffff

export function isValidZcashBirthdayHeight(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value > 0 &&
    value <= MAX_ZCASH_BLOCK_HEIGHT
  )
}

export function parseZcashBirthdayHeightInput(value: string, minimumHeight = 1): number | null {
  const trimmed = value.trim()
  if (!/^\d+$|^\d{1,3}(,\d{3})+$/.test(trimmed)) return null
  const height = Number(trimmed.replace(/,/g, ''))
  return isValidZcashBirthdayHeight(height) && height >= minimumHeight ? height : null
}

export function selectCachedChainTipHeight(heights: readonly unknown[]): number | null {
  const validHeights = heights.filter(
    (height): height is number =>
      typeof height === 'number' && Number.isSafeInteger(height) && height > 0
  )
  return validHeights.length > 0 ? Math.max(...validHeights) : null
}

/**
 * Keeps a newly-created Zcash account below the pruning depth so a chain
 * reorganization cannot move its first incoming transaction below its birthday.
 */
export function getSafeNewWalletBirthdayHeight(chainTipHeight: unknown): number {
  const chainTip = selectCachedChainTipHeight([chainTipHeight])
  if (chainTip === null) return 0
  return Math.max(1, chainTip - ZCASH_NEW_WALLET_REORG_BUFFER)
}

export function getSafeTransactionBirthdayHeight(
  transactionHeight: unknown,
  network: Network
): number | null {
  const height = selectCachedChainTipHeight([transactionHeight])
  if (height === null) return null
  return Math.max(
    getFullZcashRecoveryBirthdayHeight(network),
    height - ZCASH_NEW_WALLET_REORG_BUFFER
  )
}

/** Earliest birthday supported by Noir's Sapling/Orchard recovery pipeline. */
export function getFullZcashRecoveryBirthdayHeight(network: Network): number {
  return SAPLING_ACTIVATION_HEIGHT[network]
}

export function collectBirthdayWalletSpends(
  histories: Iterable<readonly WasmTransactionEntry[]>,
  local: Iterable<readonly Transaction[]>
): ReadonlySet<string> {
  const spends = new Set<string>()
  for (const entries of histories) {
    for (const entry of entries) {
      if (entry.kind !== 'receive') spends.add(wasmTxidToHex(entry.txid))
    }
  }
  for (const transactions of local) {
    for (const tx of transactions) {
      if (tx.type !== 'receive' || tx.settledSelfTransferAmount) spends.add(tx.txHash.toLowerCase())
    }
  }
  return spends
}

export function hasExternalBirthdayReceipt(
  birthday: number,
  scanned: number,
  entries: readonly WasmTransactionEntry[],
  local: readonly Transaction[],
  walletSpends: ReadonlySet<string>
): boolean {
  let first = Infinity
  for (const entry of entries) {
    if (entry.status !== 'mined') continue
    if (!isValidZcashBirthdayHeight(entry.mined_height)) return false
    first = Math.min(first, entry.mined_height)
  }
  if (!Number.isFinite(first) || first < birthday || first > scanned) return false
  for (const entry of entries) {
    if (entry.mined_height !== first) continue
    if (
      entry.kind !== 'receive' ||
      entry.status !== 'mined' ||
      entry.txid.length !== 32 ||
      !(entry.amount_zatoshis > 0 || (entry.transparent_received_zatoshis ?? 0) > 0)
    )
      return false
    if (walletSpends.has(wasmTxidToHex(entry.txid))) return false
  }
  return !local.some(
    tx =>
      tx.status !== 'failed' &&
      tx.blockHeight != null &&
      (tx.blockHeight < first ||
        (tx.blockHeight === first &&
          (tx.type !== 'receive' ||
            !!tx.settledSelfTransferAmount ||
            walletSpends.has(tx.txHash.toLowerCase()))))
  )
}

export function getRetainedZcashHardwareBirthdayHeight(
  birthdayHeight: number | undefined,
  network: Network
): number {
  // WASM fetches the tree state of the prior block when importing a UFVK.
  return birthdayHeight || getFullZcashRecoveryBirthdayHeight(network) + 1
}

import { WALLET_CONFIG } from '@/config/wallet'
import type { AccountHistoryEvidenceLoader, WebWallet } from '@/lib/wasm-pkg/zcash_wallet_wasm'
import type { Network } from '@/types'
import {
  getFullZcashRecoveryBirthdayHeight,
  isValidZcashBirthdayHeight
} from '../wallet/birthday-height'
import type { RPCSchema, ZcashAccountHistoryCoverage, ZcashRecoveryRange } from './types'

function hasBatchRangeKeys(value: unknown): value is Record<keyof ZcashRecoveryRange, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) return false
  const keys = Object.keys(value)
  return keys.length === 2 && keys.includes('startHeight') && keys.includes('endExclusive')
}

export function parseAccountHistoryBatch(
  network: Network,
  range: unknown,
  targetHeight: unknown
): { range: ZcashRecoveryRange; targetHeight: number } {
  if (
    hasBatchRangeKeys(range) &&
    isValidZcashBirthdayHeight(targetHeight) &&
    targetHeight >= getFullZcashRecoveryBirthdayHeight(network) &&
    isValidZcashBirthdayHeight(range.startHeight) &&
    isValidZcashBirthdayHeight(range.endExclusive) &&
    targetHeight <= range.startHeight &&
    range.startHeight < range.endExclusive &&
    range.endExclusive - range.startHeight <= WALLET_CONFIG.SYNC.BATCH_MAX_BLOCKS
  ) {
    return {
      range: { startHeight: range.startHeight, endExclusive: range.endExclusive },
      targetHeight
    }
  }
  throw new Error('Invalid Zcash history extension batch')
}

export async function readAccountHistoryCoverage(
  wallet: WebWallet,
  accountId: number
): Promise<ZcashAccountHistoryCoverage> {
  return parseAccountHistoryCoverage(await wallet.get_account_history_coverage(accountId))
}

function parseAccountHistoryCoverage(coverage: unknown): ZcashAccountHistoryCoverage {
  if (
    coverage === null ||
    typeof coverage !== 'object' ||
    !('birthdayHeight' in coverage) ||
    !isValidZcashBirthdayHeight(coverage.birthdayHeight) ||
    !('compatibility' in coverage) ||
    !('ranges' in coverage) ||
    !Array.isArray(coverage.ranges)
  ) {
    throw new Error('Invalid Zcash account history coverage')
  }
  const { birthdayHeight, compatibility } = coverage
  if (compatibility === 'unverifiedTransparentHistory') {
    return {
      birthdayHeight,
      compatible: false,
      compatibilityReason: 'unverifiedSpendIndex',
      ranges: []
    }
  }
  const rawRanges: unknown[] = coverage.ranges
  const ranges: ZcashRecoveryRange[] = []
  let minimumStart = birthdayHeight
  for (const range of rawRanges) {
    if (
      range === null ||
      typeof range !== 'object' ||
      !('startHeight' in range) ||
      !isValidZcashBirthdayHeight(range.startHeight) ||
      range.startHeight < minimumStart ||
      !('endHeightExclusive' in range) ||
      !isValidZcashBirthdayHeight(range.endHeightExclusive) ||
      range.endHeightExclusive <= range.startHeight
    ) {
      throw new Error('Invalid Zcash account history range')
    }
    minimumStart = range.endHeightExclusive
    ranges.push({ startHeight: range.startHeight, endExclusive: range.endHeightExclusive })
  }
  if (compatibility === 'compatible' && ranges[0]?.startHeight === birthdayHeight) {
    return { birthdayHeight, compatible: true, ranges }
  }
  if (compatibility === 'needsSync' || compatibility === 'unverifiedSpendIndex') {
    return { birthdayHeight, compatible: false, compatibilityReason: compatibility, ranges }
  }
  throw new Error('Invalid Zcash account history compatibility')
}

export async function extendAccountHistoryBatch(
  wallet: WebWallet,
  accountId: number,
  { startHeight, endExclusive }: ZcashRecoveryRange,
  loadEvidence: AccountHistoryEvidenceLoader
): Promise<RPCSchema['wallet.extendAccountHistoryBatch']['response']> {
  const coversBatch = ({ ranges }: ZcashAccountHistoryCoverage) =>
    ranges.some(range => range.startHeight <= startHeight && range.endExclusive >= endExclusive)
  const before = await wallet.get_account_history_coverage(accountId)
  const coverage = parseAccountHistoryCoverage(before)
  if (before.compatibility === 'unverifiedTransparentHistory') return 'incompatible'
  if (!coverage.compatible) throw new Error('Zcash account history extension is unavailable')
  const retry = coversBatch(coverage)
  if (!retry && coverage.birthdayHeight !== endExclusive) {
    throw new Error('Zcash history batch is not adjacent to the account birthday')
  }
  const after = await wallet.extend_account_history_batch(
    accountId,
    startHeight,
    endExclusive,
    loadEvidence
  )
  const extended = parseAccountHistoryCoverage(after)
  if (
    after.compatibility === 'unverifiedTransparentHistory' &&
    extended.birthdayHeight === coverage.birthdayHeight
  )
    return 'incompatible'
  const expectedBirthday = retry ? coverage.birthdayHeight : startHeight
  if (
    !extended.compatible ||
    extended.birthdayHeight !== expectedBirthday ||
    !coversBatch(extended)
  ) {
    throw new Error('Zcash history extension did not cover the requested batch')
  }
  return 'applied'
}

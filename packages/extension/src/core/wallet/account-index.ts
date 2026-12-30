import { SIGNING_ACCOUNT_INDEX } from '@/config/wallet'

declare const softwareAccountIndexBrand: unique symbol

/**
 * Account index a software wallet may assign.
 * {@link SIGNING_ACCOUNT_INDEX} is reserved and is not a member of this type.
 */
export type SoftwareAccountIndex = number & {
  readonly [softwareAccountIndexBrand]: true
}

/** Highest index {@link SoftwareAccountIndex} can hold. The next integer is reserved for signing. */
export const MAX_SELECTABLE_ACCOUNT_INDEX = SIGNING_ACCOUNT_INDEX - 1

export const SOFTWARE_ACCOUNT_PAGE_SIZE = 5
export const SOFTWARE_ACCOUNT_PREVIEW_LIMIT = 5

export function isZcashAccountIndex(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= SIGNING_ACCOUNT_INDEX
  )
}

export function isSoftwareAccountIndex(value: unknown): value is SoftwareAccountIndex {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= MAX_SELECTABLE_ACCOUNT_INDEX
  )
}

function softwareAccountIndex(value: number): SoftwareAccountIndex {
  if (!isSoftwareAccountIndex(value)) throw new Error('Invalid Zcash account derivation index')
  return value
}

/** 1-based page containing `index`. Page size matches the Ledger pager. */
export function softwareAccountPageForIndex(index: number): number {
  if (!isSoftwareAccountIndex(index)) throw new Error('Invalid Zcash account derivation index')
  return Math.floor(index / SOFTWARE_ACCOUNT_PAGE_SIZE) + 1
}

/**
 * Indexes shown on one software page.
 * The last page stops at {@link MAX_SELECTABLE_ACCOUNT_INDEX} and omits the reserved signing index.
 */
export function softwareAccountPageIndexes(page: number): readonly SoftwareAccountIndex[] {
  if (!Number.isSafeInteger(page) || page < 1) throw new Error('Invalid software account page')
  const start = (page - 1) * SOFTWARE_ACCOUNT_PAGE_SIZE
  const indexes: SoftwareAccountIndex[] = []
  for (let offset = 0; offset < SOFTWARE_ACCOUNT_PAGE_SIZE; offset += 1) {
    const value = start + offset
    if (!isSoftwareAccountIndex(value)) break
    indexes.push(value)
  }
  return indexes
}

export function softwareAccountPreviewIndexes(
  indexes: readonly number[]
): readonly SoftwareAccountIndex[] {
  if (indexes.length === 0 || indexes.length > SOFTWARE_ACCOUNT_PREVIEW_LIMIT) {
    throw new Error('Invalid Zcash account derivation index')
  }
  return indexes.map(index => {
    if (!isSoftwareAccountIndex(index)) throw new Error('Invalid Zcash account derivation index')
    return index
  })
}

/** Usable occupied indexes. The reserved signing index is ignored. Invalid indexes throw. */
export function usableSoftwareAccountIndexes(
  metadataIndexes: readonly number[],
  wasmIndexes: readonly (number | null)[]
): readonly SoftwareAccountIndex[] {
  const indexes = [
    ...metadataIndexes,
    ...wasmIndexes.filter((value): value is number => value !== null)
  ]
  for (const index of indexes) {
    if (!isZcashAccountIndex(index)) throw new Error('Invalid Zcash account derivation index')
  }
  return [...new Set(indexes.filter(isSoftwareAccountIndex))].sort((left, right) => left - right)
}

export function planSoftwareAccountIndexes(input: {
  readonly liveIndexes: readonly number[]
  readonly reservedIndexes: readonly number[]
  readonly wasmIndexes: readonly (number | null)[]
}): {
  readonly occupiedIndexes: readonly SoftwareAccountIndex[]
  readonly derivationIndex: SoftwareAccountIndex
} {
  return {
    occupiedIndexes: usableSoftwareAccountIndexes(input.liveIndexes, input.wasmIndexes),
    derivationIndex: selectNextZcashAccountIndex(
      [...input.liveIndexes, ...input.reservedIndexes],
      input.wasmIndexes
    )
  }
}

export function selectNextZcashAccountIndex(
  metadataIndexes: readonly number[],
  wasmIndexes: readonly (number | null)[]
): SoftwareAccountIndex {
  const usable = usableSoftwareAccountIndexes(metadataIndexes, wasmIndexes)
  if (usable.length === 0) return softwareAccountIndex(0)

  const max = usable[usable.length - 1]
  if (max === undefined) return softwareAccountIndex(0)
  if (max < MAX_SELECTABLE_ACCOUNT_INDEX) return softwareAccountIndex(max + 1)

  let expected = 0
  for (const value of usable) {
    if (value !== expected) return softwareAccountIndex(expected)
    expected += 1
  }
  throw new Error('The account index is exhausted')
}

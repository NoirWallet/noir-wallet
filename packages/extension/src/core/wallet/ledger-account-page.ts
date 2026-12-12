declare const ledgerDerivationIndexBrand: unique symbol
declare const ledgerPageNumberBrand: unique symbol

/** Hardened or unhardened BIP-32 index the Ledger pager and path editor can address. */
export type LedgerDerivationIndex = number & {
  readonly [ledgerDerivationIndexBrand]: true
}

/** 1-based page of {@link LEDGER_ACCOUNT_PAGE_SIZE} derivation indexes. */
export type LedgerPageNumber = number & { readonly [ledgerPageNumberBrand]: true }

export const LEDGER_ACCOUNT_PAGE_SIZE = 5
export const LEDGER_PAGED_INDEX_LIMIT = 0x7fffffff
export const LEDGER_PAGED_INDEX_COUNT = LEDGER_PAGED_INDEX_LIMIT + 1
export const LEDGER_PAGE_COUNT = Math.floor(LEDGER_PAGED_INDEX_LIMIT / LEDGER_ACCOUNT_PAGE_SIZE) + 1

export const LEDGER_PAGE_ERROR_MESSAGE = 'Enter a page from 1 to 429496730.'
export const LEDGER_INDEX_ERROR_MESSAGE = 'Enter an index from 0 to 2147483647.'

export type LedgerIntegerParseCode = 'empty' | 'non-canonical' | 'out-of-range'

export type LedgerPageParseResult =
  | { readonly ok: true; readonly page: LedgerPageNumber }
  | {
      readonly ok: false
      readonly code: LedgerIntegerParseCode
      readonly message: typeof LEDGER_PAGE_ERROR_MESSAGE
    }

export type LedgerDerivationIndexParseResult =
  | { readonly ok: true; readonly index: LedgerDerivationIndex }
  | {
      readonly ok: false
      readonly code: LedgerIntegerParseCode
      readonly message: typeof LEDGER_INDEX_ERROR_MESSAGE
    }

const CANONICAL_DECIMAL = /^(0|[1-9][0-9]*)$/

export function isLedgerDerivationIndex(value: unknown): value is LedgerDerivationIndex {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= LEDGER_PAGED_INDEX_LIMIT
  )
}

export function isLedgerPageNumber(value: unknown): value is LedgerPageNumber {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 1 &&
    value <= LEDGER_PAGE_COUNT
  )
}

function classifyCanonicalDecimal(
  value: string,
  minimum: number,
  maximum: number
):
  | { readonly ok: true; readonly value: number }
  | { readonly ok: false; readonly code: LedgerIntegerParseCode } {
  if (value === '') return { ok: false, code: 'empty' }
  if (!CANONICAL_DECIMAL.test(value)) return { ok: false, code: 'non-canonical' }
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    return { ok: false, code: 'out-of-range' }
  }
  return { ok: true, value: parsed }
}

export function parseLedgerPageNumber(value: string): LedgerPageParseResult {
  const parsed = classifyCanonicalDecimal(value, 1, LEDGER_PAGE_COUNT)
  if (!parsed.ok) return { ok: false, code: parsed.code, message: LEDGER_PAGE_ERROR_MESSAGE }
  if (!isLedgerPageNumber(parsed.value)) {
    return { ok: false, code: 'out-of-range', message: LEDGER_PAGE_ERROR_MESSAGE }
  }
  return { ok: true, page: parsed.value }
}

export function parseLedgerDerivationIndex(value: string): LedgerDerivationIndexParseResult {
  const parsed = classifyCanonicalDecimal(value, 0, LEDGER_PAGED_INDEX_LIMIT)
  if (!parsed.ok) return { ok: false, code: parsed.code, message: LEDGER_INDEX_ERROR_MESSAGE }
  if (!isLedgerDerivationIndex(parsed.value)) {
    return { ok: false, code: 'out-of-range', message: LEDGER_INDEX_ERROR_MESSAGE }
  }
  return { ok: true, index: parsed.value }
}

function derivationIndex(value: number): LedgerDerivationIndex {
  if (!isLedgerDerivationIndex(value)) throw new Error('Invalid Ledger derivation index')
  return value
}

function pageNumber(value: number): LedgerPageNumber {
  if (!isLedgerPageNumber(value)) throw new Error('Invalid Ledger page number')
  return value
}

export function ledgerPageStart(page: LedgerPageNumber): LedgerDerivationIndex {
  return derivationIndex((page - 1) * LEDGER_ACCOUNT_PAGE_SIZE)
}

export function ledgerPageForIndex(index: LedgerDerivationIndex): LedgerPageNumber {
  return pageNumber(Math.floor(index / LEDGER_ACCOUNT_PAGE_SIZE) + 1)
}

export function ledgerPageIndexes(page: LedgerPageNumber): readonly LedgerDerivationIndex[] {
  const start = ledgerPageStart(page)
  const indexes: LedgerDerivationIndex[] = []
  for (let offset = 0; offset < LEDGER_ACCOUNT_PAGE_SIZE; offset += 1) {
    const value = start + offset
    if (!isLedgerDerivationIndex(value)) break
    indexes.push(value)
  }
  return indexes
}

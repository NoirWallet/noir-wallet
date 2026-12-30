import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  LEDGER_ACCOUNT_PAGE_SIZE,
  LEDGER_INDEX_ERROR_MESSAGE,
  LEDGER_PAGE_COUNT,
  LEDGER_PAGE_ERROR_MESSAGE,
  LEDGER_PAGED_INDEX_COUNT,
  LEDGER_PAGED_INDEX_LIMIT,
  isLedgerDerivationIndex,
  isLedgerPageNumber,
  ledgerPageForIndex,
  ledgerPageIndexes,
  ledgerPageStart,
  parseLedgerDerivationIndex,
  parseLedgerPageNumber
} from '../../../src/core/wallet/ledger-account-page.ts'

it('pages five derivation indexes and keeps the last page partial', () => {
  assert.equal(LEDGER_ACCOUNT_PAGE_SIZE, 5)
  assert.equal(LEDGER_PAGED_INDEX_LIMIT, 2147483647)
  assert.equal(LEDGER_PAGED_INDEX_COUNT, 2147483648)
  assert.equal(LEDGER_PAGE_COUNT, 429496730)

  const first = parseLedgerPageNumber('1')
  assert.equal(first.ok, true)
  if (!first.ok) return
  assert.equal(isLedgerPageNumber(first.page), true)
  assert.equal(ledgerPageStart(first.page), 0)
  assert.deepEqual(ledgerPageIndexes(ledgerPageStart(first.page)), [0, 1, 2, 3, 4])
  assert.equal(ledgerPageForIndex(0), first.page)
  assert.equal(ledgerPageForIndex(4), first.page)

  const second = parseLedgerPageNumber('2')
  assert.equal(second.ok, true)
  if (!second.ok) return
  assert.equal(ledgerPageStart(second.page), 5)
  assert.equal(ledgerPageForIndex(5), second.page)

  const last = parseLedgerPageNumber(String(LEDGER_PAGE_COUNT))
  assert.equal(last.ok, true)
  if (!last.ok) return
  assert.equal(ledgerPageStart(last.page), 2147483645)
  assert.deepEqual(
    ledgerPageIndexes(ledgerPageStart(last.page)),
    [2147483645, 2147483646, 2147483647]
  )

  const limit = parseLedgerDerivationIndex(String(LEDGER_PAGED_INDEX_LIMIT))
  assert.equal(limit.ok, true)
  if (!limit.ok) return
  assert.equal(isLedgerDerivationIndex(limit.index), true)
  assert.equal(ledgerPageForIndex(limit.index), last.page)
  assert.equal(ledgerPageIndexes(2147483645).length, 3)
})

it('accepts canonical page and index text and rejects the rest with one message', () => {
  assert.equal(parseLedgerPageNumber('1').ok, true)
  assert.equal(parseLedgerPageNumber('429496730').ok, true)
  assert.equal(parseLedgerDerivationIndex('0').ok, true)
  assert.equal(parseLedgerDerivationIndex('2147483647').ok, true)

  const pageCases = [
    ['', 'empty'],
    ['0', 'out-of-range'],
    ['01', 'non-canonical'],
    ['2.5', 'non-canonical'],
    ['+1', 'non-canonical'],
    ['-1', 'non-canonical'],
    [' 1', 'non-canonical'],
    ['1 ', 'non-canonical'],
    ['429496731', 'out-of-range'],
    ['00', 'non-canonical']
  ]
  for (const [value, code] of pageCases) {
    const parsed = parseLedgerPageNumber(value)
    assert.equal(parsed.ok, false, value)
    if (parsed.ok) continue
    assert.equal(parsed.code, code, value)
    assert.equal(parsed.message, LEDGER_PAGE_ERROR_MESSAGE)
  }

  const indexCases = [
    ['', 'empty'],
    ['01', 'non-canonical'],
    ['2.5', 'non-canonical'],
    ['+0', 'non-canonical'],
    ['-1', 'non-canonical'],
    [' 0', 'non-canonical'],
    ['2147483648', 'out-of-range']
  ]
  for (const [value, code] of indexCases) {
    const parsed = parseLedgerDerivationIndex(value)
    assert.equal(parsed.ok, false, value)
    if (parsed.ok) continue
    assert.equal(parsed.code, code, value)
    assert.equal(parsed.message, LEDGER_INDEX_ERROR_MESSAGE)
  }
})

it('brands only values the guards accept', () => {
  assert.equal(isLedgerDerivationIndex(0), true)
  assert.equal(isLedgerDerivationIndex(2147483647), true)
  assert.equal(isLedgerDerivationIndex(-1), false)
  assert.equal(isLedgerDerivationIndex(1.5), false)
  assert.equal(isLedgerDerivationIndex(2147483648), false)
  assert.equal(isLedgerDerivationIndex('0'), false)
  assert.equal(isLedgerPageNumber(1), true)
  assert.equal(isLedgerPageNumber(429496730), true)
  assert.equal(isLedgerPageNumber(0), false)
  assert.equal(isLedgerPageNumber(429496731), false)
  assert.equal(isLedgerPageNumber(1.5), false)
})

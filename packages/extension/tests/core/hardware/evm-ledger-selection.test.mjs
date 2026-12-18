import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  parseLedgerDerivationIndex,
  parseLedgerPageNumber
} from '../../../src/core/wallet/ledger-account-page.ts'
import {
  evmApplyRow,
  evmCandidatePaths,
  evmConfirmControl,
  evmDefaultSelection,
  evmFirstChainSharedIndex,
  evmFollowerLockedField,
  evmFollowerSelection,
  evmHistoricalPath,
  evmLedgerEditor,
  evmModeField,
  evmPagerValues,
  evmPathsForSelection,
  evmSelectionForPage,
  evmSelectionPath,
  evmSharedIndexForContinue
} from '../../../src/core/wallet/evm-ledger-selection.ts'

function index(value) {
  const parsed = parseLedgerDerivationIndex(String(value))
  assert.equal(parsed.ok, true, String(value))
  if (!parsed.ok) throw new Error('index')
  return parsed.index
}

function page(value) {
  const parsed = parseLedgerPageNumber(String(value))
  assert.equal(parsed.ok, true, String(value))
  if (!parsed.ok) throw new Error('page')
  return parsed.page
}

function selection(mode, account, addressIndex) {
  return { mode, account: index(account), addressIndex: index(addressIndex) }
}

function pathsOf(mode, account, addressIndex, paging = 'free') {
  return evmPathsForSelection(selection(mode, account, addressIndex), paging)
}

it('keeps the historical one-field EVM paths when the other field is 0', () => {
  assert.equal(evmHistoricalPath('ledger-live', index(3)), "m/44'/60'/3'/0/0")
  assert.equal(evmHistoricalPath('standard', index(3)), "m/44'/60'/0'/0/3")
  assert.equal(evmHistoricalPath('legacy', index(3)), "m/44'/60'/0'/3")
  assert.deepEqual(evmDefaultSelection('ledger-live'), selection('ledger-live', 0, 0))
  assert.deepEqual(pathsOf('ledger-live', 0, 0), [
    "m/44'/60'/0'/0/0",
    "m/44'/60'/1'/0/0",
    "m/44'/60'/2'/0/0",
    "m/44'/60'/3'/0/0",
    "m/44'/60'/4'/0/0"
  ])
})

it('pages Ledger Live by account and keeps the address index on that page', () => {
  assert.equal(evmModeField('ledger-live'), 'account')
  assert.equal(evmSelectionPath(selection('ledger-live', 22, 0)), "m/44'/60'/22'/0/0")
  assert.deepEqual(pathsOf('ledger-live', 22, 0), [
    "m/44'/60'/20'/0/0",
    "m/44'/60'/21'/0/0",
    "m/44'/60'/22'/0/0",
    "m/44'/60'/23'/0/0",
    "m/44'/60'/24'/0/0"
  ])
  assert.deepEqual(pathsOf('ledger-live', 22, 3), [
    "m/44'/60'/20'/0/3",
    "m/44'/60'/21'/0/3",
    "m/44'/60'/22'/0/3",
    "m/44'/60'/23'/0/3",
    "m/44'/60'/24'/0/3"
  ])
  const turned = evmSelectionForPage(selection('ledger-live', 22, 3), page(6), 'free')
  assert.deepEqual(turned, selection('ledger-live', 25, 3))
  assert.equal(evmSelectionPath(turned), "m/44'/60'/25'/0/3")
})

it('pages Standard and Legacy by address index and keeps the account', () => {
  assert.equal(evmModeField('standard'), 'address-index')
  assert.equal(evmModeField('legacy'), 'address-index')
  assert.deepEqual(pathsOf('standard', 4, 22), [
    "m/44'/60'/4'/0/20",
    "m/44'/60'/4'/0/21",
    "m/44'/60'/4'/0/22",
    "m/44'/60'/4'/0/23",
    "m/44'/60'/4'/0/24"
  ])
  assert.deepEqual(pathsOf('legacy', 2, 7), [
    "m/44'/60'/2'/5",
    "m/44'/60'/2'/6",
    "m/44'/60'/2'/7",
    "m/44'/60'/2'/8",
    "m/44'/60'/2'/9"
  ])
  const turned = evmSelectionForPage(selection('standard', 4, 22), page(6), 'free')
  assert.deepEqual(turned, selection('standard', 4, 25))
  assert.deepEqual(
    evmCandidatePaths({
      mode: 'standard',
      start: index(2147483645),
      held: index(0),
      paging: 'free'
    }),
    ["m/44'/60'/0'/0/2147483645", "m/44'/60'/0'/0/2147483646", "m/44'/60'/0'/0/2147483647"]
  )
})

it('shows Ledger Live and Standard with the same account text and a separate address index', () => {
  const live = evmLedgerEditor(selection('ledger-live', 22, 3))
  assert.deepEqual(live, {
    text: "44'/60'/22'/0",
    addressIndex: 3,
    fullPath: "m/44'/60'/22'/0/3"
  })
  const standard = evmLedgerEditor(selection('standard', 4, 22))
  assert.equal(standard.text, "44'/60'/4'/0")
  assert.equal(standard.addressIndex, 22)
  const legacy = evmLedgerEditor(selection('legacy', 2, 7))
  assert.deepEqual(legacy, {
    text: "44'/60'/2'",
    addressIndex: 7,
    fullPath: "m/44'/60'/2'/7"
  })
})

it('confirms one control with the other control valid value and keeps the mode', () => {
  const live = evmConfirmControl({
    selection: selection('ledger-live', 20, 0),
    paging: 'free',
    confirmed: 'address-index',
    accountText: "44'/60'/22'/0",
    indexText: '3'
  })
  assert.equal(live.ok, true)
  if (!live.ok) return
  assert.equal(live.reread, true)
  assert.equal(live.selection.mode, 'ledger-live')
  assert.deepEqual(live.selection, selection('ledger-live', 22, 3))
  assert.equal(live.page, 5)
  assert.equal(live.paged, 22)
  assert.equal(live.held, 3)
  assert.equal(evmSelectionPath(live.selection), "m/44'/60'/22'/0/3")

  const indexOnly = evmConfirmControl({
    selection: selection('ledger-live', 22, 0),
    paging: 'free',
    confirmed: 'address-index',
    accountText: "44'/60'/99'/1",
    indexText: '3'
  })
  assert.equal(indexOnly.ok, true)
  if (!indexOnly.ok) return
  assert.deepEqual(indexOnly.selection, selection('ledger-live', 22, 3))
  assert.equal(indexOnly.page, 5)

  const unchanged = evmConfirmControl({
    selection: selection('standard', 4, 22),
    paging: 'free',
    confirmed: 'account',
    accountText: "44'/60'/4'/0",
    indexText: '22'
  })
  assert.equal(unchanged.ok, true)
  if (!unchanged.ok) return
  assert.equal(unchanged.reread, false)
  assert.equal(unchanged.selection.mode, 'standard')
})

it('rejects edits to 44, 60, and the change segment', () => {
  const current = selection('standard', 0, 3)
  for (const accountText of ["45'/60'/4'/0", "44'/61'/4'/0", "44'/60'/4'/1", "44'/60'/4'/0'", '']) {
    const result = evmConfirmControl({
      selection: current,
      paging: 'free',
      confirmed: 'account',
      accountText,
      indexText: '3'
    })
    assert.equal(result.ok, false, accountText)
  }
  const legacyShape = evmConfirmControl({
    selection: selection('legacy', 0, 3),
    paging: 'free',
    confirmed: 'account',
    accountText: "44'/60'/2'/0",
    indexText: '3'
  })
  assert.equal(legacyShape.ok, false)
  const range = evmConfirmControl({
    selection: current,
    paging: 'free',
    confirmed: 'account',
    accountText: "44'/60'/2147483648'/0",
    indexText: '3'
  })
  assert.equal(range.ok, false)
  if (!range.ok) assert.equal(range.code, 'out-of-range')
})

it('copies a selected row into both fields without changing the mode', () => {
  const next = evmApplyRow(selection('ledger-live', 22, 3), "m/44'/60'/21'/0/3", 'free')
  assert.deepEqual(next, selection('ledger-live', 21, 3))
  const legacy = evmApplyRow(selection('legacy', 2, 7), "m/44'/60'/2'/6", 'free')
  assert.deepEqual(legacy, selection('legacy', 2, 6))
  assert.equal(evmApplyRow(selection('legacy', 2, 7), "m/44'/60'/2'/0/6", 'free'), null)
  assert.equal(evmApplyRow(selection('standard', 4, 22), "m/44'/60'/4'/22", 'free'), null)
})

it('shares the address index for Ledger Live and the account for Standard and Legacy', () => {
  assert.equal(evmFirstChainSharedIndex(selection('ledger-live', 123, 10)), 10)
  assert.equal(evmFirstChainSharedIndex(selection('ledger-live', 5, 0)), 0)
  assert.equal(evmFirstChainSharedIndex(selection('ledger-live', 22, 0)), 0)
  assert.equal(evmFirstChainSharedIndex(selection('standard', 10, 99)), 10)
  assert.equal(evmFirstChainSharedIndex(selection('standard', 0, 4)), 0)
  assert.equal(evmFirstChainSharedIndex(selection('legacy', 10, 4)), 10)
  assert.equal(
    evmSharedIndexForContinue({
      paging: 'free',
      selection: selection('ledger-live', 5, 0),
      previousSharedIndex: index(9)
    }),
    0
  )
})

it('locks the shared EVM field and pages the other field', () => {
  assert.equal(evmFollowerLockedField('ledger-live'), 'address-index')
  assert.equal(evmFollowerLockedField('standard'), 'account')
  assert.equal(evmFollowerLockedField('legacy'), 'account')

  const opened = evmFollowerSelection('ledger-live', index(10))
  assert.deepEqual(opened, selection('ledger-live', 0, 10))
  assert.equal(evmSelectionPath(opened), "m/44'/60'/0'/0/10")
  assert.equal(evmPagerValues(opened, 'follower').paged, 0)
  assert.equal(evmPagerValues(opened, 'follower').held, 10)
  assert.deepEqual(evmPathsForSelection(opened, 'follower'), [
    "m/44'/60'/0'/0/10",
    "m/44'/60'/1'/0/10",
    "m/44'/60'/2'/0/10",
    "m/44'/60'/3'/0/10",
    "m/44'/60'/4'/0/10"
  ])
  assert.deepEqual(evmSelectionForPage(opened, page(2), 'follower'), selection('ledger-live', 5, 10))

  const standard = evmFollowerSelection('standard', index(10))
  assert.deepEqual(standard, selection('standard', 10, 0))
  assert.equal(evmSelectionPath(standard), "m/44'/60'/10'/0/0")
  assert.deepEqual(evmPathsForSelection(standard, 'follower'), [
    "m/44'/60'/10'/0/0",
    "m/44'/60'/10'/0/1",
    "m/44'/60'/10'/0/2",
    "m/44'/60'/10'/0/3",
    "m/44'/60'/10'/0/4"
  ])
  assert.deepEqual(evmSelectionForPage(standard, page(2), 'follower'), selection('standard', 10, 5))
  const legacy = evmFollowerSelection('legacy', index(10))
  assert.equal(evmSelectionPath(legacy), "m/44'/60'/10'/0")
  assert.deepEqual(evmPathsForSelection(legacy, 'follower'), [
    "m/44'/60'/10'/0",
    "m/44'/60'/10'/1",
    "m/44'/60'/10'/2",
    "m/44'/60'/10'/3",
    "m/44'/60'/10'/4"
  ])

  const lockedIndex = evmConfirmControl({
    selection: opened,
    paging: 'follower',
    confirmed: 'address-index',
    accountText: "44'/60'/4'/0",
    indexText: '11'
  })
  assert.equal(lockedIndex.ok, false)
  const account = evmConfirmControl({
    selection: opened,
    paging: 'follower',
    confirmed: 'account',
    accountText: "44'/60'/4'/0",
    indexText: '11'
  })
  assert.equal(account.ok, true)
  if (!account.ok) return
  assert.deepEqual(account.selection, selection('ledger-live', 4, 10))
  for (const accountText of ["45'/60'/4'/0", "44'/61'/4'/0", "44'/60'/4'/1"]) {
    const rejected = evmConfirmControl({
      selection: opened,
      paging: 'follower',
      confirmed: 'account',
      accountText,
      indexText: '10'
    })
    assert.equal(rejected.ok, false, accountText)
  }

  const lockedAccount = evmConfirmControl({
    selection: standard,
    paging: 'follower',
    confirmed: 'account',
    accountText: "44'/60'/11'/0",
    indexText: '4'
  })
  assert.equal(lockedAccount.ok, false)
  const address = evmConfirmControl({
    selection: standard,
    paging: 'follower',
    confirmed: 'address-index',
    accountText: "44'/60'/11'/0",
    indexText: '4'
  })
  assert.equal(address.ok, true)
  if (!address.ok) return
  assert.deepEqual(address.selection, selection('standard', 10, 4))
  const legacyAddress = evmConfirmControl({
    selection: legacy,
    paging: 'follower',
    confirmed: 'address-index',
    accountText: "44'/60'/11'",
    indexText: '4'
  })
  assert.equal(legacyAddress.ok, true)
  if (!legacyAddress.ok) return
  assert.deepEqual(legacyAddress.selection, selection('legacy', 10, 4))

  assert.deepEqual(
    evmApplyRow(opened, "m/44'/60'/3'/0/99", 'follower'),
    selection('ledger-live', 3, 10)
  )
  assert.deepEqual(
    evmApplyRow(standard, "m/44'/60'/99'/0/2", 'follower'),
    selection('standard', 10, 2)
  )
  assert.deepEqual(evmApplyRow(legacy, "m/44'/60'/99'/4", 'follower'), selection('legacy', 10, 4))
  assert.equal(
    evmSharedIndexForContinue({
      paging: 'follower',
      selection: selection('ledger-live', 4, 10),
      previousSharedIndex: index(10)
    }),
    10
  )
  assert.equal(
    evmSharedIndexForContinue({
      paging: 'follower',
      selection: selection('standard', 10, 4),
      previousSharedIndex: index(10)
    }),
    10
  )
})

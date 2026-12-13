import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  parseLedgerDerivationIndex,
  parseLedgerPageNumber
} from '../../../src/core/wallet/ledger-account-page.ts'
import {
  confirmLedgerPathText,
  ledgerDefaultDraft,
  ledgerPathEditorModel,
  ledgerPathFixed,
  ledgerTemplatePagePaths,
  ledgerTemplatePath,
  stepLedgerPagedIndex
} from '../../../src/core/wallet/ledger-path-template.ts'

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

it('builds the default Ledger paths and keeps the paged index out of the editor text', () => {
  const near = ledgerDefaultDraft('near', index(0))
  assert.equal(ledgerTemplatePath(ledgerPathFixed(near), index(0)), "m/44'/397'/0'/0'/0'")
  assert.deepEqual(ledgerPathEditorModel(near), {
    text: "44'/397'/0'/0'",
    suffix: '',
    fullPath: "m/44'/397'/0'/0'/0'"
  })

  const standard = ledgerDefaultDraft('evm-standard', index(3))
  assert.equal(ledgerTemplatePath(ledgerPathFixed(standard), index(3)), "m/44'/60'/0'/0/3")
  assert.deepEqual(ledgerPathEditorModel(standard), {
    text: "44'/60'/0'/0",
    suffix: '',
    fullPath: "m/44'/60'/0'/0/3"
  })

  const legacy = ledgerDefaultDraft('evm-legacy', index(3))
  assert.equal(ledgerTemplatePath(ledgerPathFixed(legacy), index(3)), "m/44'/60'/0'/3")
  assert.equal('account' in legacy, false)
  assert.deepEqual(ledgerPathEditorModel(legacy), {
    text: "44'/60'/0'",
    suffix: '',
    fullPath: "m/44'/60'/0'/3"
  })

  const live = ledgerDefaultDraft('evm-ledger-live', index(3))
  assert.equal(ledgerTemplatePath(ledgerPathFixed(live), index(3)), "m/44'/60'/3'/0/0")
  assert.equal('account' in live, false)
  assert.deepEqual(ledgerPathEditorModel(live), {
    text: "44'/60'",
    suffix: '/0/0',
    fullPath: "m/44'/60'/3'/0/0"
  })

  const shifted = { templateId: 'near', account: index(2), paged: index(9) }
  assert.deepEqual(ledgerPathEditorModel(shifted), {
    text: "44'/397'/2'/0'",
    suffix: '',
    fullPath: "m/44'/397'/2'/0'/9'"
  })
  assert.deepEqual(ledgerPathFixed(shifted), { templateId: 'near', account: index(2) })
  const firstPage = ledgerTemplatePagePaths(ledgerPathFixed(shifted), page(1))
  assert.equal(firstPage[0], "m/44'/397'/2'/0'/0'")
  assert.equal(firstPage[4], "m/44'/397'/2'/0'/4'")

  const last = ledgerTemplatePagePaths(
    ledgerPathFixed(ledgerDefaultDraft('evm-standard', index(0))),
    page(429496730)
  )
  assert.deepEqual(last, [
    "m/44'/60'/0'/0/2147483645",
    "m/44'/60'/0'/0/2147483646",
    "m/44'/60'/0'/0/2147483647"
  ])
})

it('allows only the account slot to change and keeps the current page', () => {
  const near = ledgerDefaultDraft('near', index(4))
  const current = page(3)
  const changed = confirmLedgerPathText(near, current, "44'/397'/2'/0'")
  assert.equal(changed.ok, true)
  if (!changed.ok) return
  assert.equal(changed.reread, true)
  assert.equal(changed.page, current)
  assert.equal(changed.draft.account, 2)
  assert.equal(changed.draft.paged, 4)
  assert.equal(ledgerPathEditorModel(changed.draft).fullPath, "m/44'/397'/2'/0'/4'")

  const same = confirmLedgerPathText(changed.draft, current, "44'/397'/2'/0'")
  assert.equal(same.ok, true)
  if (!same.ok) return
  assert.equal(same.reread, false)
  assert.equal(same.page, current)
  assert.equal(same.draft.account, 2)
  assert.equal(same.draft.paged, 4)

  const standard = confirmLedgerPathText(
    ledgerDefaultDraft('evm-standard', index(3)),
    page(1),
    "44'/60'/4'/0"
  )
  assert.equal(standard.ok, true)
  if (!standard.ok) return
  assert.equal(standard.reread, true)
  assert.equal(standard.page, 1)
  assert.equal(ledgerTemplatePath(ledgerPathFixed(standard.draft), index(3)), "m/44'/60'/4'/0/3")

  const legacy = confirmLedgerPathText(
    ledgerDefaultDraft('evm-legacy', index(3)),
    page(1),
    "44'/60'/0'"
  )
  assert.equal(legacy.ok, true)
  if (!legacy.ok) return
  assert.equal(legacy.reread, false)
  assert.equal('account' in legacy.draft, false)

  const live = confirmLedgerPathText(
    ledgerDefaultDraft('evm-ledger-live', index(3)),
    page(2),
    "44'/60'"
  )
  assert.equal(live.ok, true)
  if (!live.ok) return
  assert.equal(live.reread, false)
  assert.equal(live.page, 2)
  assert.equal('account' in live.draft, false)
})

it('rejects edits outside the account slot and canonical account text', () => {
  const near = ledgerDefaultDraft('near', index(0))
  const disallowed = 'Only the third path field and the index can be changed.'
  for (const text of [
    "45'/397'/0'/0'",
    "44'/398'/0'/0'",
    "44'/397'/0'/1'",
    "44'/397'/0/0'",
    "44'/397'/0'/0",
    "44'/397'/0'/0'/1'",
    "44'/397'/0'/00'",
    "44'/0397'/0'/0'",
    "m/44'/397'/0'/0'",
    "44'/397'/0'/0' "
  ]) {
    const result = confirmLedgerPathText(near, page(1), text)
    assert.equal(result.ok, false, text)
    if (result.ok) continue
    assert.equal(result.code, 'disallowed-field', text)
    assert.equal(result.message, disallowed, text)
  }

  const empty = confirmLedgerPathText(near, page(1), '')
  assert.deepEqual(empty, { ok: false, code: 'empty', message: 'Enter a derivation path.' })
  const blankAccount = confirmLedgerPathText(near, page(1), "44'/397'//0'")
  assert.deepEqual(blankAccount, { ok: false, code: 'empty', message: 'Enter a derivation path.' })
  const leadingZero = confirmLedgerPathText(near, page(1), "44'/397'/01'/0'")
  assert.deepEqual(leadingZero, {
    ok: false,
    code: 'non-canonical',
    message: 'Enter the account field as a canonical decimal integer.'
  })
  const range = confirmLedgerPathText(near, page(1), "44'/397'/2147483648'/0'")
  assert.deepEqual(range, {
    ok: false,
    code: 'out-of-range',
    message: 'Enter an account index from 0 to 2147483647.'
  })

  const hardenedZero = confirmLedgerPathText(
    ledgerDefaultDraft('evm-standard', index(0)),
    page(1),
    "44'/60'/0'/0'"
  )
  assert.equal(hardenedZero.ok, false)
  if (!hardenedZero.ok) assert.equal(hardenedZero.message, disallowed)

  const legacy = confirmLedgerPathText(
    ledgerDefaultDraft('evm-legacy', index(1)),
    page(1),
    "44'/60'/1'"
  )
  assert.deepEqual(legacy, {
    ok: false,
    code: 'disallowed-field',
    message: 'Only the index can be changed.'
  })

  const live = confirmLedgerPathText(
    ledgerDefaultDraft('evm-ledger-live', index(1)),
    page(1),
    "44'/61'"
  )
  assert.deepEqual(live, {
    ok: false,
    code: 'disallowed-field',
    message: 'Only the account index can be changed.'
  })
})

it('steps the paged index inside a page or onto the page that contains it', () => {
  const near = ledgerDefaultDraft('near', index(0))
  const samePage = stepLedgerPagedIndex(near, page(1), parseLedgerDerivationIndex('4'))
  assert.equal(samePage.ok, true)
  if (!samePage.ok) return
  assert.equal(samePage.reread, false)
  assert.equal(samePage.page, 1)
  assert.equal(samePage.draft.paged, 4)
  assert.equal(samePage.draft.account, 0)

  const moved = stepLedgerPagedIndex(near, page(1), parseLedgerDerivationIndex('5'))
  assert.equal(moved.ok, true)
  if (!moved.ok) return
  assert.equal(moved.reread, true)
  assert.equal(moved.page, 2)
  assert.equal(moved.draft.paged, 5)

  const legacy = stepLedgerPagedIndex(
    ledgerDefaultDraft('evm-legacy', index(0)),
    page(1),
    parseLedgerDerivationIndex('3')
  )
  assert.equal(legacy.ok, true)
  if (!legacy.ok) return
  assert.equal('account' in legacy.draft, false)
  assert.equal(legacy.draft.paged, 3)
  assert.equal(legacy.reread, false)

  const failed = stepLedgerPagedIndex(near, page(1), parseLedgerDerivationIndex('01'))
  assert.deepEqual(failed, {
    ok: false,
    code: 'non-canonical',
    message: 'Enter an index from 0 to 2147483647.'
  })
  const blank = stepLedgerPagedIndex(near, page(1), parseLedgerDerivationIndex(''))
  assert.deepEqual(blank, {
    ok: false,
    code: 'empty',
    message: 'Enter an index from 0 to 2147483647.'
  })
})

it('edits only the ZIP-32 account index on Zcash mainnet and testnet', () => {
  const mainnet = ledgerDefaultDraft('zcash-mainnet', index(0))
  assert.equal('account' in mainnet, false)
  assert.deepEqual(ledgerPathEditorModel(mainnet), {
    text: "32'/133'",
    suffix: '',
    fullPath: "m/32'/133'/0'"
  })

  const testnet = ledgerDefaultDraft('zcash-testnet', index(2))
  assert.deepEqual(ledgerPathEditorModel(testnet), {
    text: "32'/1'",
    suffix: '',
    fullPath: "m/32'/1'/2'"
  })

  for (const text of ["44'/133'", "32'", "32'/1'", "32'/132'"]) {
    const result = confirmLedgerPathText(mainnet, page(1), text)
    assert.equal(result.ok, false, text)
    if (result.ok) continue
    assert.equal(result.code, 'disallowed-field', text)
    assert.equal(result.message, 'Only the index can be changed.', text)
  }

  const moved = stepLedgerPagedIndex(mainnet, page(1), parseLedgerDerivationIndex('5'))
  assert.equal(moved.ok, true)
  if (!moved.ok) return
  assert.equal(moved.reread, true)
  assert.equal(moved.page, 2)
  assert.equal(moved.draft.paged, 5)
  assert.equal('account' in moved.draft, false)
  assert.equal(ledgerPathEditorModel(moved.draft).text, "32'/133'")
  assert.equal(ledgerPathEditorModel(moved.draft).fullPath, "m/32'/133'/5'")
})

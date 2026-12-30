import assert from 'node:assert/strict'
import { it } from 'node:test'

import { LEDGER_PAGE_COUNT, parseLedgerPageNumber } from '../../../src/core/wallet/ledger-account-page.ts'
import {
  softwareAccountPageForIndex,
  softwareAccountPageIndexes
} from '../../../src/core/wallet/account-index.ts'
import {
  parseSoftwareAccountIndex,
  softwareAccountPath,
  softwareAccountPathEditor
} from '../../../src/core/wallet/software-account-path.ts'

const INDEX = 7

const PATHS = [
  ['zcash', 'mainnet', "m/32'/133'/7'"],
  ['zcash', 'testnet', "m/32'/1'/7'"],
  ['evm', 'mainnet', "m/44'/60'/0'/0/7"],
  ['evm', 'testnet', "m/44'/60'/0'/0/7"],
  ['near', 'mainnet', "m/44'/397'/7'"],
  ['near', 'testnet', "m/44'/397'/7'"],
  ['bitcoin', 'mainnet', "m/84'/0'/7'/0/0"],
  ['bitcoin', 'testnet', "m/84'/1'/7'/0/0"],
  ['solana', 'mainnet', "m/44'/501'/7'/0'"],
  ['solana', 'testnet', "m/44'/501'/7'/0'"]
]

const EDITORS = [
  ['zcash', 'mainnet', "32'/133'", '7', ''],
  ['evm', 'mainnet', "44'/60'/0'/0", '7', ''],
  ['bitcoin', 'mainnet', "84'/0'", '7', '/0/0'],
  ['solana', 'mainnet', "44'/501'", '7', "/0'"],
  ['near', 'testnet', "44'/397'", '7', '']
]

it('renders the software account path for one shared index', () => {
  for (const [family, network, path] of PATHS) {
    assert.equal(softwareAccountPath(family, network, INDEX), path)
  }
})

it('splits the locked prefix, decimal index, and locked suffix', () => {
  for (const [family, network, prefix, indexText, suffix] of EDITORS) {
    assert.deepEqual(softwareAccountPathEditor(family, network, INDEX), {
      prefix,
      indexText,
      suffix
    })
  }
})

it('parses a canonical software account index', () => {
  assert.deepEqual(parseSoftwareAccountIndex('0'), { ok: true, index: 0 })
  assert.deepEqual(parseSoftwareAccountIndex('2147483646'), { ok: true, index: 2147483646 })
  for (const value of ['', '01', '1.5', '-1', '2147483647', '2147483648', ' 1', "7'"]) {
    const parsed = parseSoftwareAccountIndex(value)
    assert.equal(parsed.ok, false)
    if (!parsed.ok) assert.match(parsed.message, /0 to 2147483646/)
  }
})

it('keeps the software page count and clips the last page', () => {
  assert.equal(Math.floor(2147483646 / 5) + 1, LEDGER_PAGE_COUNT)
  assert.equal(softwareAccountPageForIndex(2147483646), LEDGER_PAGE_COUNT)
  const last = parseLedgerPageNumber(String(LEDGER_PAGE_COUNT))
  assert.equal(last.ok, true)
  if (!last.ok) return
  assert.deepEqual(softwareAccountPageIndexes(last.page), [2147483645, 2147483646])
})

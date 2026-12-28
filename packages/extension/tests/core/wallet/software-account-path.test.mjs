import assert from 'node:assert/strict'
import { it } from 'node:test'

import {
  parseSoftwareAccountIndex,
  softwareAccountPath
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

it('renders the software account path for one shared index', () => {
  for (const [family, network, path] of PATHS) {
    assert.equal(softwareAccountPath(family, network, INDEX), path)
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

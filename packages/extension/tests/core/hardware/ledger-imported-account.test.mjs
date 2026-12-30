import assert from 'node:assert/strict'
import { it } from 'node:test'
import { importedLedgerWalletName } from '../../../src/core/wallet/ledger-imported-account.ts'

const combined = {
  walletId: 'wallet-combined',
  accountDisplayName: 'Ledger Travel',
  chains: [
    { family: 'zcash', addresses: ['u1combinedzcash'] },
    { family: 'evm', addresses: ['0xAbCDef0123456789abcDEF0123456789abcdEF01'] }
  ]
}
const other = {
  walletId: 'wallet-other',
  accountDisplayName: 'Ledger Desk',
  chains: [{ family: 'evm', addresses: ['0xAbCDef0123456789abcDEF0123456789abcdEF01'] }]
}

it('matches an EVM address without regard to case', () => {
  assert.equal(
    importedLedgerWalletName([combined], {
      family: 'evm',
      address: '0xabcdef0123456789abcdef0123456789abcdef01'
    }),
    'Ledger Travel'
  )
})

it('ignores derivation path and returns null for a different address', () => {
  assert.equal(
    importedLedgerWalletName([combined], {
      family: 'evm',
      address: '0x1111111111111111111111111111111111111111'
    }),
    null
  )
})

it('skips ignoreWalletId and still returns another wallet name', () => {
  assert.equal(
    importedLedgerWalletName(
      [combined, other],
      { family: 'evm', address: '0xabcdef0123456789abcdef0123456789abcdef01' },
      'wallet-combined'
    ),
    'Ledger Desk'
  )
})

it('returns null for an empty address', () => {
  assert.equal(importedLedgerWalletName([combined], { family: 'evm', address: '' }), null)
})

it('returns a combined wallet name from its second chain address', () => {
  assert.equal(
    importedLedgerWalletName([combined], { family: 'zcash', address: 'u1combinedzcash' }),
    'Ledger Travel'
  )
})

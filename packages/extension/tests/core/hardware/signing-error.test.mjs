import assert from 'node:assert/strict'
import { it } from 'node:test'
import { signingFailureMessage } from '../../../src/services/hardware/signing-error.ts'

it('recognizes signing failures without classifying unrelated protocol errors as device failures', () => {
  assert.equal(
    signingFailureMessage(new Error('Ledger request expired. Review this action again.')),
    'Ledger request expired. Review this action again.'
  )
  assert.equal(
    signingFailureMessage(new Error('Ledger signing was cancelled')),
    'Ledger signing was cancelled. Review this action again.'
  )
  assert.equal(
    signingFailureMessage(new Error('Ledger request was cancelled')),
    'Ledger signing was cancelled. Review this action again.'
  )
  assert.equal(
    signingFailureMessage(new Error('Ledger signing could not start')),
    'Ledger signing could not start'
  )
  assert.equal(
    signingFailureMessage(new Error('Keystone signing was cancelled')),
    'Signing was cancelled. Review this action again.'
  )
  assert.equal(signingFailureMessage(new Error('unknown upstream error')), null)
})

import assert from 'node:assert/strict'
import { it } from 'node:test'
import { signingFailureMessage } from '../../../src/services/hardware/signing-error.ts'

const LEDGER_CONFIRMATION_TIMED_OUT =
  'Ledger confirmation timed out. Finish or reject the request on your Ledger, then review this action again.'

it('recognizes signing failures without classifying unrelated protocol errors as device failures', () => {
  assert.equal(
    signingFailureMessage(new Error('Ledger request expired. Review this action again.')),
    LEDGER_CONFIRMATION_TIMED_OUT
  )
  assert.equal(
    signingFailureMessage(new Error(LEDGER_CONFIRMATION_TIMED_OUT)),
    LEDGER_CONFIRMATION_TIMED_OUT
  )
  assert.equal(
    signingFailureMessage(new Error('Ledger signing was cancelled')),
    'You rejected the signature. Review this action again.'
  )
  assert.equal(
    signingFailureMessage(new Error('Ledger request was cancelled')),
    'You rejected the signature. Review this action again.'
  )
  assert.equal(
    signingFailureMessage({
      code: 'user-rejected',
      message: 'The NEAR signing request was rejected'
    }),
    'You rejected the signature. Review this action again.'
  )
  assert.equal(
    signingFailureMessage(new Error('Ledger signing could not start')),
    'Ledger signing could not start'
  )
  assert.equal(
    signingFailureMessage(new Error('Keystone signing was cancelled')),
    'You rejected the signature. Review this action again.'
  )
  assert.equal(
    signingFailureMessage(new Error('Wallet was locked. Review this action again.')),
    null
  )
  assert.equal(signingFailureMessage(new Error('unknown upstream error')), null)
})

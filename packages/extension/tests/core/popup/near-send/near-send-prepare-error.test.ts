import assert from 'node:assert/strict'
import { test } from 'node:test'
import { english } from '@/i18n/translator'
import { NearWalletClientError } from '@/services/chains/near/near-wallet-client'
import {
  describeNearSendPrepareError,
  getNearSendApprovalError
} from '@/services/send/near-send-validation'
import {
  isNearAccessKeyUnavailableMessage,
  nearAccessKeyUnavailableNotice
} from '@/popup/pages/near/access-keys/near-access-key-unavailable'

test('a missing full-access key offers key management', () => {
  assert.deepEqual(
    describeNearSendPrepareError(
      new NearWalletClientError(
        'access-key-unavailable',
        'The active Account has no usable full-access NEAR key'
      ),
      'NEAR'
    ),
    { kind: 'catalog', messageKey: 'nearAddFullAccessKey', manageKeys: true }
  )
})

test('an unavailable NEAR account has no key link', () => {
  assert.deepEqual(
    describeNearSendPrepareError(
      new NearWalletClientError(
        'account-unavailable',
        'The active Account has no usable NEAR account'
      ),
      'NEAR'
    ),
    { kind: 'catalog', messageKey: 'nearAccountUnavailable', manageKeys: false }
  )
})

test('storage reserve and a missing recipient keep their send sentences', () => {
  assert.deepEqual(
    describeNearSendPrepareError(
      new NearWalletClientError(
        'insufficient-fee-reserve',
        'The NEAR balance cannot cover the reserved network fee and account storage'
      ),
      'NEAR'
    ),
    {
      kind: 'literal',
      message: 'Not enough NEAR left for the reserved network fee and account storage.'
    }
  )
  assert.deepEqual(
    describeNearSendPrepareError(
      new NearWalletClientError('invalid-request', 'The NEAR wallet request is invalid'),
      'NEAR'
    ),
    {
      kind: 'literal',
      message: 'Check the amount and ensure the recipient account already exists.'
    }
  )
})

test('a Ledger signing timeout tells the user to finish the device request', () => {
  assert.equal(
    getNearSendApprovalError(new Error('Ledger request expired. Review this action again.')),
    'Ledger confirmation timed out. Finish or reject the request on your Ledger, then review this action again.'
  )
  assert.equal(
    getNearSendApprovalError(
      new NearWalletClientError('expired', 'Ledger request expired. Review this action again.')
    ),
    'Ledger confirmation timed out. Finish or reject the request on your Ledger, then review this action again.'
  )
})

test('a rejected NEAR signature tells the user they rejected it', () => {
  assert.equal(
    getNearSendApprovalError(
      new NearWalletClientError('user-rejected', 'The NEAR signing request was rejected')
    ),
    'You rejected the signature. Review this action again.'
  )
})

test('a network failure stays a literal sentence', () => {
  const notice = describeNearSendPrepareError(
    new NearWalletClientError('network-unavailable', 'The NEAR network is unavailable'),
    'NEAR'
  )
  assert.deepEqual(notice, {
    kind: 'literal',
    message: 'NEAR is unavailable. Check your connection and try again.'
  })
  assert.equal(notice.kind === 'literal' && notice.message.includes('Manage keys'), false)
})

test('a missing key notice stays an error and offers Manage keys', () => {
  const paths: string[] = []
  const notice = nearAccessKeyUnavailableNotice(
    'Add a full-access key on this device before sending from this account.',
    english,
    path => {
      paths.push(path)
    },
    'wallet-1',
    'account-1'
  )
  assert.equal(notice?.tone, 'error')
  assert.equal(
    notice?.message,
    'Add a full-access key on this device before sending from this account.'
  )
  assert.equal(notice?.action?.label, 'Manage keys')
  notice?.action?.onClick()
  assert.deepEqual(paths, ['/near-access-keys?walletId=wallet-1&accountId=account-1'])
  assert.equal(
    nearAccessKeyUnavailableNotice(
      'Add a full-access key on this device before sending from this account.',
      english,
      () => undefined,
      null,
      null
    )?.action,
    undefined
  )
  assert.equal(
    isNearAccessKeyUnavailableMessage('NEAR token transfers require a full-access key'),
    true
  )
})

test('send copy names the key, the account, and the key list', () => {
  assert.equal(
    english('send.nearAddFullAccessKey'),
    'Add a full-access key on this device before sending from this account.'
  )
  assert.equal(
    english('send.nearAccountUnavailable'),
    "This NEAR account isn't active yet. Receive NEAR to activate it."
  )
  assert.equal(english('send.manageKeys'), 'Manage keys')
})

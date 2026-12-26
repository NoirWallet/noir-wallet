import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  privateKeyFooterAction,
  privateKeyManageErrorMessage
} from '@/services/wallet/private-key-export'

test('private key footer reveals other networks and manages Near or hardware', () => {
  assert.equal(privateKeyFooterAction({ hardware: false, family: 'evm' }), 'reveal')
  assert.equal(privateKeyFooterAction({ hardware: false, family: 'bitcoin' }), 'reveal')
  assert.equal(privateKeyFooterAction({ hardware: false, family: 'solana' }), 'reveal')
  assert.equal(privateKeyFooterAction({ hardware: false, family: undefined }), 'reveal')
  assert.equal(privateKeyFooterAction({ hardware: false, family: 'near' }), 'manage')
  assert.equal(privateKeyFooterAction({ hardware: true, family: 'near' }), 'manage')
  assert.equal(privateKeyFooterAction({ hardware: true, family: 'evm' }), 'manage')
  assert.equal(privateKeyFooterAction({ hardware: true, family: undefined }), 'manage')
})

test('a rejected Near password check uses the existing password error', () => {
  assert.equal(
    privateKeyManageErrorMessage('incorrectPassword'),
    'Incorrect password. Please try again.'
  )
  assert.equal(privateKeyManageErrorMessage('requestFailed'), 'Could not complete this request')
  assert.equal(
    privateKeyManageErrorMessage('peaReadOnly'),
    'This account cannot add a quantum-resistant key'
  )
})

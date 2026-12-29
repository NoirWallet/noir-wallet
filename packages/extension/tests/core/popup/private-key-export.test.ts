import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  defaultPrivateKeyExportChainId,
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

const exportNetworks = [
  { chain: { id: 'eip155:56', family: 'evm' } },
  { chain: { id: 'near:mainnet', family: 'near' } }
] as const

test('chain=near selects the visible NEAR network and otherwise keeps the first network', () => {
  assert.equal(defaultPrivateKeyExportChainId(exportNetworks, 'near'), 'near:mainnet')
  assert.equal(defaultPrivateKeyExportChainId(exportNetworks, null), 'eip155:56')
  assert.equal(defaultPrivateKeyExportChainId(exportNetworks, 'evm'), 'eip155:56')
  assert.equal(
    defaultPrivateKeyExportChainId([{ chain: { id: 'eip155:56', family: 'evm' } }], 'near'),
    'eip155:56'
  )
  assert.equal(defaultPrivateKeyExportChainId([], 'near'), '')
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

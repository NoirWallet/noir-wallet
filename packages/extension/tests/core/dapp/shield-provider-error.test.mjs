import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  isShieldUnlockRetryError,
  ShieldProviderError,
  toShieldProviderErrorShape
} from '../../../src/core/dapp/shield-provider.ts'

test('Shield provider errors keep their public code and message', () => {
  assert.deepEqual(
    toShieldProviderErrorShape(
      new ShieldProviderError(4200, 'The requested Shield method is not supported.')
    ),
    { code: 4200, message: 'The requested Shield method is not supported.' }
  )
})

test('Shield session failures stay specific without exposing secrets', () => {
  assert.deepEqual(
    toShieldProviderErrorShape(
      new Error('Confidential funding requires an active software EVM Account')
    ),
    { code: 4100, message: 'Shield requires an unlocked software EVM account.' }
  )
  assert.equal(toShieldProviderErrorShape(new Error('Wallet is locked')).code, 4100)
  assert.equal(
    toShieldProviderErrorShape(new Error('Confidential service is temporarily unavailable')).code,
    4900
  )
  const secret = new Error('session accessToken=abc signature secp256k1:secret')
  assert.equal(
    toShieldProviderErrorShape(secret).message,
    'Noir Wallet could not complete the Shield request.'
  )
  const locked = new Error('The wallet credential is locked.')
  locked.name = 'KeyringError'
  Object.assign(locked, { code: 'CREDENTIAL_LOCKED' })
  assert.equal(
    toShieldProviderErrorShape(new Error('Shield amount is invalid.')).code,
    -32602
  )
  assert.equal(
    toShieldProviderErrorShape(new Error('Shield recipient account is invalid.')).code,
    -32602
  )
  assert.equal(isShieldUnlockRetryError(locked), true)
  assert.equal(toShieldProviderErrorShape(locked).code, 4100)
})

test('Shield maps a receiving-address BNB shortfall to a clear retry hint', () => {
  const error = new Error('EVM RPC request failed')
  error.rpcMessage =
    'insufficient funds for gas * price + value: address 0x8e4 have 0 want 21986236619347'
  assert.deepEqual(toShieldProviderErrorShape(error), {
    code: 4900,
    message:
      'Add a little BNB to the receiving address and retry. The cross-chain Shield step needs a small BNB balance.'
  })
  const outOfFunds = new Error('EVM RPC request failed')
  outOfFunds.rpcMessage = 'EVM error: OutOfFunds'
  assert.deepEqual(toShieldProviderErrorShape(outOfFunds), {
    code: 4900,
    message:
      'Add a little BNB to the receiving address and retry. The cross-chain Shield step needs a small BNB balance.'
  })
})

test('Shield returns the node rpcMessage when execution fails for another reason', () => {
  const error = new Error('EVM RPC request failed')
  error.rpcMessage = 'execution reverted: invalid fee'
  assert.deepEqual(toShieldProviderErrorShape(error), {
    code: 4900,
    message: 'execution reverted: invalid fee'
  })
  const longRevert = new Error('EVM RPC request failed')
  longRevert.rpcMessage = `execution reverted: BEP20: transfer amount exceeds allowance: 0x${'ab'.repeat(160)}`
  const mapped = toShieldProviderErrorShape(longRevert)
  assert.equal(mapped.code, 4900)
  assert.equal(mapped.message.length, 240)
  assert.equal(
    mapped.message.startsWith('execution reverted: BEP20: transfer amount exceeds allowance:'),
    true
  )
})

import assert from 'node:assert/strict'
import { it } from 'node:test'
import {
  buildNearDirectUnwrapExchange,
  buildNearDirectWrapExchange,
  guardNearDirectUnwrap
} from '../../../src/core/chains/near/near-wrap-exchange.ts'

const ONE = 1_000_000_000_000_000_000_000_000n
const STORAGE = 1_250_000_000_000_000_000_000n
const signerId = 'alice.near'

it('wraps the input amount and does not read a wNEAR balance', () => {
  const registered = buildNearDirectWrapExchange({
    signerId,
    amountYocto: ONE,
    signerRegistered: true
  })
  assert.equal(registered.outputAmountYocto, ONE)
  assert.deepEqual(
    registered.actions.map(action => [action.methodName, action.depositYocto]),
    [['near_deposit', ONE.toString()]]
  )
  assert.equal(registered.actions[0].args && Object.keys(registered.actions[0].args).length, 0)
})

it('starts an unregistered wrap with storage_deposit', () => {
  const plan = buildNearDirectWrapExchange({
    signerId,
    amountYocto: ONE,
    signerRegistered: false
  })
  assert.deepEqual(
    plan.actions.map(action => [action.methodName, action.depositYocto, action.args]),
    [
      [
        'storage_deposit',
        STORAGE.toString(),
        { account_id: signerId, registration_only: true }
      ],
      ['near_deposit', ONE.toString(), {}]
    ]
  )
})

it('withdraws the input amount', () => {
  const plan = buildNearDirectUnwrapExchange({ amountYocto: ONE })
  assert.equal(plan.outputAmountYocto, ONE)
  assert.equal(plan.actions.length, 1)
  assert.equal(plan.actions[0].methodName, 'near_withdraw')
  assert.equal(plan.actions[0].depositYocto, '1')
  assert.deepEqual(plan.actions[0].args, { amount: ONE.toString() })
  assert.equal(
    plan.actions.some(action => action.methodName === 'near_deposit'),
    false
  )
})

it('refuses an unwrap the wNEAR balance cannot cover and builds no near_deposit', () => {
  assert.throws(
    () => guardNearDirectUnwrap({ amountYocto: ONE, wrappedBalanceYocto: ONE - 1n }),
    /wNEAR balance is insufficient/
  )
  const covered = guardNearDirectUnwrap({ amountYocto: ONE, wrappedBalanceYocto: ONE })
  assert.deepEqual(
    covered.actions.map(action => action.methodName),
    ['near_withdraw']
  )
})

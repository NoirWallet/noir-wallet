import assert from 'node:assert/strict'
import { it } from 'node:test'
import { sessionEndDestination } from '../../../src/core/wallet/session-end-destination.ts'

it('waits while wallet data is being wiped', () => {
  assert.equal(
    sessionEndDestination({
      wiping: true,
      hasWallet: true,
      isDApp: false,
      pathname: '/'
    }),
    'wait'
  )
  assert.equal(
    sessionEndDestination({
      wiping: true,
      hasWallet: false,
      isDApp: false,
      pathname: '/'
    }),
    'wait'
  )
})

it('sends a finished wipe with no wallet to onboarding', () => {
  assert.equal(
    sessionEndDestination({
      wiping: false,
      hasWallet: false,
      isDApp: false,
      pathname: '/'
    }),
    'onboarding'
  )
})

it('sends a remaining wallet to unlock', () => {
  assert.equal(
    sessionEndDestination({
      wiping: false,
      hasWallet: true,
      isDApp: false,
      pathname: '/'
    }),
    'unlock'
  )
})

it('closes a dApp window after the session ends', () => {
  assert.equal(
    sessionEndDestination({
      wiping: false,
      hasWallet: true,
      isDApp: true,
      pathname: '/'
    }),
    'close'
  )
})

it('stays on unlock when the session ends there', () => {
  assert.equal(
    sessionEndDestination({
      wiping: false,
      hasWallet: true,
      isDApp: false,
      pathname: '/unlock'
    }),
    'stay'
  )
})

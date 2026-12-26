import { test } from 'node:test'
import { expect } from '@playwright/test'
import {
  keySourceSupportsAddressFamily,
  keySourceSupportsChainFamily
} from '../../../src/core/accounts/application/key-source-chain-policy.ts'
import {
  getAccountExecutionCapabilities,
  supportsNativeMessage,
  supportsNativeZecViewerAuthorization,
  supportsNearDelegateAction
} from '../../../src/core/wallet/execution-capability.ts'

test('address credentials cannot grant unsupported transaction or message signing', () => {
  const source = { kind: 'hardware', vendor: 'keystone', capabilities: ['near', 'solana'] }
  for (const family of source.capabilities) {
    expect(keySourceSupportsAddressFamily(source, family)).toBe(true)
    expect(keySourceSupportsChainFamily(source, family)).toBe(false)
    expect(supportsNativeMessage(source, family)).toBe(false)
  }
  const ledger = { ...source, vendor: 'ledger' }
  expect(keySourceSupportsChainFamily(ledger, 'solana')).toBe(true)
  expect(supportsNativeMessage(ledger, 'solana')).toBe(false)
  expect(supportsNativeMessage(ledger, 'near')).toBe(true)
  expect(keySourceSupportsChainFamily({ ...source, vendor: 'unknown' }, 'near')).toBe(false)
})

test('Ledger Zcash credentials can use Zcash accounts without claiming other chains', () => {
  const source = {
    kind: 'hardware',
    vendor: 'ledger',
    firmwareProfile: 'zcash',
    capabilities: ['zcash']
  }
  expect(keySourceSupportsChainFamily(source, 'zcash')).toBe(true)
  expect(keySourceSupportsAddressFamily(source, 'zcash')).toBe(true)
  for (const family of ['evm', 'bitcoin', 'solana', 'tron', 'near']) {
    expect(keySourceSupportsChainFamily(source, family)).toBe(false)
    expect(keySourceSupportsAddressFamily(source, family)).toBe(false)
  }
})

test('Ledger NEAR Full Access accounts can sign delegate actions', () => {
  const publicKey = 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'
  const ledger = {
    kind: 'hardware',
    vendor: 'ledger',
    firmwareProfile: 'near',
    capabilities: ['near']
  }
  expect(
    supportsNearDelegateAction({
      mode: 'main',
      source: ledger,
      publicKey,
      permissionKind: 'full-access'
    })
  ).toBe(true)
  expect(
    supportsNearDelegateAction({
      mode: 'main',
      source: { ...ledger, vendor: 'keystone' },
      publicKey,
      permissionKind: 'full-access'
    })
  ).toBe(false)
  expect(
    supportsNearDelegateAction({
      mode: 'private',
      source: ledger,
      publicKey,
      permissionKind: 'full-access'
    })
  ).toBe(false)
  expect(
    supportsNearDelegateAction({
      mode: 'main',
      source: ledger,
      publicKey,
      permissionKind: 'function-call'
    })
  ).toBe(false)
})

test('native ZEC owner authorization requires signing capability and a Shield principal', () => {
  const legacy = getAccountExecutionCapabilities(null, 'ledger')
  expect(legacy.interactionRequired).toBe(true)
  expect(legacy.zcash.restrictedDestinations).toBe(false)
  for (const [vendor, capabilities, expected] of [
    ['ledger', ['evm'], false],
    ['ledger', ['zcash'], false],
    ['ledger', ['zcash', 'evm'], true],
    ['ledger', ['zcash', 'near'], true],
    ['keystone', ['zcash', 'evm'], false]
  ]) {
    const source = { kind: 'hardware', vendor, capabilities }
    const projected = { kind: 'hardware', hardware: source }
    expect(supportsNativeZecViewerAuthorization(source)).toBe(expected)
    expect(getAccountExecutionCapabilities(projected, 'software').zcash).toMatchObject({
      keySource: vendor,
      restrictedDestinations: expected,
      messageSigning: false,
      bonsai: false
    })
  }
  for (const [confidentialPrincipal, other] of [
    ['near', 'evm'],
    ['evm', 'near']
  ]) {
    const source = {
      kind: 'hardware',
      confidentialPrincipal,
      hardware: { vendor: 'ledger', capabilities: ['zcash', other] }
    }
    expect(supportsNativeZecViewerAuthorization(source)).toBe(false)
  }
})

import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  getActivityBalanceDomains,
  isExternalShieldDepositActivity
} from '../../../src/core/activity/activity-balance-domains.ts'

const scope = { keyDomainId: 'wallet:one', accountId: 'account:one' }

function shieldActivity({ id, sourceDomain, destinationDomain, external = false }) {
  return {
    id: external ? `tx:confidential-external:${id}` : `tx:confidential:${id}`,
    source: 'wallet-v2',
    scope,
    kind: 'transfer',
    status: 'final',
    snapshot: {
      schemaVersion: 1,
      direction: external ? 'incoming' : 'self',
      shield: {
        schemaVersion: 1,
        operation: 'deposit',
        sourceDomain,
        destinationDomain
      }
    },
    segments: [],
    completeness: 'complete',
    createdAt: 1,
    updatedAt: 1
  }
}

test('wallet public-to-shield activity belongs to public and shield', () => {
  const deposit = shieldActivity({
    id: 'public-shield',
    sourceDomain: 'public',
    destinationDomain: 'shield'
  })
  expect(isExternalShieldDepositActivity(deposit)).toBe(false)
  expect(getActivityBalanceDomains(deposit)).toEqual(['public', 'shield'])

  const external = shieldActivity({
    id: 'external-shield',
    sourceDomain: 'public',
    destinationDomain: 'shield',
    external: true
  })
  expect(isExternalShieldDepositActivity(external)).toBe(true)
  expect(getActivityBalanceDomains(external)).toEqual(['shield'])

  const sameDomain = shieldActivity({
    id: 'shield-shield',
    sourceDomain: 'shield',
    destinationDomain: 'shield'
  })
  expect(getActivityBalanceDomains(sameDomain)).toEqual(['shield'])
})

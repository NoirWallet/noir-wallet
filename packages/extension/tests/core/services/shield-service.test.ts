import './install-build-defines.ts'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { createShieldService } from '../../../src/services/shield/background/shield-service.ts'
import { createZcashShieldAdapter } from '../../../src/services/shield/providers/zcash-shield/adapter.ts'
import type { ShieldIntent } from '../../../src/services/shield/types/index.ts'

const intent: ShieldIntent = {
  kind: 'send',
  provider: 'zcash-shield',
  scope: { network: 'mainnet', walletId: 'wallet', accountId: 'account' },
  source: { chainId: 'zcash:main', assetId: 'zcash:main/slip44:133' },
  amount: { kind: 'exact', raw: '1' },
  recipient: 'u1recipient'
}

test('shield service dispatches by provider and rechecks confirmation fingerprints', async () => {
  let started = false
  const zcash = createZcashShieldAdapter({
    recordPending: async () => ({ id: 'tx-1' }),
    startExecution: () => {
      started = true
    },
    rotateReceiveAddress: async () => ({ shielded: 'u1' }),
    selectReceiveAddress: async () => undefined,
    estimateShieldFee: async () => ({ fee: '1000' }),
    hardwareSigner: async () => false
  })
  const nearPlans: unknown[] = []
  const service = createShieldService({
    adapters: {
      'zcash-shield': zcash,
      'near-confidential': {
        coordinator: { id: 'near' },
        balances: async () => [],
        receiveTargets: async () => [],
        estimate: async () => ({ fees: [], receiveRaw: '0' }),
        prepare: async () => {
          throw new Error('prepare is not used')
        },
        confirm: async () => {
          throw new Error('near confirm must return the raw plan')
        },
        getOperation: async () => null,
        cancel: async () => undefined,
        resume: async () => 0,
        extension: async (method, params) => {
          nearPlans.push({ method, params })
          return { planId: 'plan-1', phase: 'submitted' }
        }
      }
    },
    readContext: async () => ({ network: 'mainnet', account: null, enabledFlags: [] }),
    assertScope: async scope => {
      if (scope.accountId !== 'account') throw new Error('Shield account scope is invalid')
    }
  })

  const execution = {
    accountKey: 'mainnet:wallet:account',
    transaction: { amount: '1', to: 'u1recipient', from: 'u1', type: 'send', status: 'pending' },
    execute: { action: 'send' }
  }
  const rejected = (await zcash.extension('prepare', { intent, execution })) as {
    reviewId: string
  }
  await expect(
    service.handle('SHIELD_CONFIRM', {
      provider: 'zcash-shield',
      reviewId: rejected.reviewId,
      payloadFingerprint: '0'.repeat(64)
    })
  ).rejects.toThrow(/review expired/i)
  expect(started).toBe(false)

  const review = (await zcash.extension('prepare', { intent, execution })) as {
    reviewId: string
    payloadFingerprint: string
  }
  await expect(
    service.handle('SHIELD_CONFIRM', {
      provider: 'zcash-shield',
      reviewId: review.reviewId,
      payloadFingerprint: review.payloadFingerprint
    })
  ).resolves.toMatchObject({ status: 'submitted', operationId: 'tx-1' })
  expect(started).toBe(true)

  await expect(
    service.handle('SHIELD_CONFIRM', {
      provider: 'near-confidential',
      reviewId: 'plan-1',
      payloadFingerprint: 'ab'.repeat(32)
    })
  ).resolves.toEqual({ planId: 'plan-1', phase: 'submitted' })
  expect(nearPlans).toEqual([
    {
      method: 'confirm',
      params: { planId: 'plan-1', payloadFingerprint: 'ab'.repeat(32) }
    }
  ])

  await expect(
    service.handle('SHIELD_PREPARE', {
      provider: 'zcash-shield',
      intent,
      execution: { accountKey: 'other' }
    })
  ).rejects.toThrow(/unavailable|scope/i)
})

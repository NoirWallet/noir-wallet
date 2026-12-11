import './install-build-defines.ts'
import { test } from 'node:test'
import { expect } from '@playwright/test'
import { createZcashShieldAdapter } from '../../../src/services/shield/providers/zcash-shield/adapter'
import type { ShieldRuntime } from '../../../src/services/shield/runtime'
import type { ShieldIntent } from '../../../src/services/shield/types/index'
import type { createShieldMessageHandlers } from '../../../src/background/shield/messages'

const extensionId = 'wallet'
const sender = {
  id: extensionId,
  url: `chrome-extension://${extensionId}/index.html`
}

const intent: ShieldIntent = {
  kind: 'send',
  provider: 'zcash-shield',
  scope: { network: 'mainnet', walletId: 'wallet', accountId: 'account' },
  source: { chainId: 'zcash:main', assetId: 'zcash:main/slip44:133' },
  amount: { kind: 'exact', raw: '1' },
  recipient: 'u1recipient'
}

function send(handlers: ReturnType<typeof createShieldMessageHandlers>, message: { type: string }) {
  return new Promise((resolve, reject) => {
    const accepted = handlers[message.type](message, sender, response => {
      if (response && typeof response === 'object' && 'error' in response) {
        reject(new Error(String(response.error)))
        return
      }
      resolve(response.result)
    })
    if (accepted !== true) reject(new Error('Shield handler did not accept the message'))
  })
}

test('shield handlers dispatch by provider and recheck confirmation fingerprints', async () => {
  const previousChrome = globalThis.chrome
  globalThis.chrome = {
    runtime: { id: extensionId },
    storage: {
      local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      session: { get: async () => ({}), set: async () => {}, remove: async () => {} },
      onChanged: { addListener() {} }
    }
  }
  try {
    const { createShieldMessageHandlers } = await import('../../../src/background/shield/messages')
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
    const runtime: ShieldRuntime = {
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
    }
    const handlers = createShieldMessageHandlers({
      getRuntime: () => runtime,
      getCoordinator: () => null,
      refreshNearIntentsProtocolAssets: async () => {},
      accountContextTransition: { runActiveOperation: operation => operation() }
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
      send(handlers, {
        type: 'shield/account',
        action: 'confirm',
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
      send(handlers, {
        type: 'shield/account',
        action: 'confirm',
        provider: 'zcash-shield',
        reviewId: review.reviewId,
        payloadFingerprint: review.payloadFingerprint
      })
    ).resolves.toMatchObject({ status: 'submitted', operationId: 'tx-1' })
    expect(started).toBe(true)

    await expect(
      send(handlers, {
        type: 'shield/account',
        action: 'confirm',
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
      send(handlers, {
        type: 'shield/funding',
        action: 'prepare',
        provider: 'zcash-shield',
        intent,
        execution: { accountKey: 'other' }
      })
    ).rejects.toThrow(/unavailable|scope/i)
  } finally {
    if (previousChrome === undefined) delete globalThis.chrome
    else globalThis.chrome = previousChrome
  }
})

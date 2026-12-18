import assert from 'node:assert/strict'
import { afterEach, describe, it } from 'node:test'

import { requestNearAccountChoiceDiscover } from '../../../../src/popup/pages/near/near-import-account-client.ts'

const IMPLICIT = 'ab'.repeat(32)

function installResponse(result: Record<string, unknown>): void {
  Object.assign(globalThis, {
    chrome: {
      runtime: {
        sendMessage: async () => ({ result })
      }
    }
  })
}

function readyDiscovery(wordCount?: unknown): Record<string, unknown> {
  return {
    status: 'ready',
    network: 'mainnet',
    implicitAddress: IMPLICIT,
    implicitExists: false,
    implicitBalanceYocto: '0',
    implicitAlreadyImported: false,
    implicitMlDsaFullAccess: false,
    implicitEd25519FullAccess: false,
    truncated: false,
    namedLookup: 'ready',
    namedAccounts: [],
    boundImplicitAccounts: [],
    existingAccount: null,
    matchingWallet: null,
    matchingNearAccountId: null,
    indexZeroKeyHeldByPrivateKey: false,
    ...(wordCount === undefined ? {} : { wordCount })
  }
}

describe('NEAR account choice discovery', () => {
  afterEach(() => {
    Reflect.deleteProperty(globalThis, 'chrome')
  })

  it('keeps a 12 or 24 word count from the choice discovery', async () => {
    installResponse(readyDiscovery(24))
    const discovered = await requestNearAccountChoiceDiscover({
      kind: 'add-account',
      walletId: 'wallet-1',
      derivationIndex: 3
    })
    assert.equal(discovered?.wordCount, 24)
  })

  it('leaves the word count unset when the discovery omits it', async () => {
    installResponse(readyDiscovery())
    const discovered = await requestNearAccountChoiceDiscover({
      kind: 'add-account',
      walletId: 'wallet-1',
      derivationIndex: 3
    })
    assert.equal(discovered?.wordCount, undefined)
    assert.equal(discovered?.implicitAddress, IMPLICIT)
  })

  it('rejects a discovery whose word count is not 12 or 24', async () => {
    installResponse(readyDiscovery(18))
    const discovered = await requestNearAccountChoiceDiscover({
      kind: 'add-account',
      walletId: 'wallet-1',
      derivationIndex: 3
    })
    assert.equal(discovered, null)
  })
})

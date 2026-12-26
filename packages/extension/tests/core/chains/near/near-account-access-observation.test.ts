import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import {
  observeNearAccountAccess,
  readNearCreationAccessKey
} from '../../../../src/background/chains/near/near-account-access-observation.ts'
import { NearRpcError } from '../../../../src/infrastructure/chains/near/near-rpc-client.ts'
import type {
  NearAccessKeySnapshot,
  NearAccountSnapshot
} from '../../../../src/infrastructure/chains/near/near-rpc-types.ts'

const ACCOUNT_ID = 'alice.near'
const PUBLIC_KEY = 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'

const account: NearAccountSnapshot = Object.freeze({
  accountId: ACCOUNT_ID,
  amountRaw: '1',
  lockedRaw: '0',
  storageUsage: 1,
  codeHash: '11111111111111111111111111111111',
  blockHash: '11111111111111111111111111111111',
  blockHeight: 1
})

function key(kind: NearAccessKeySnapshot['permission']['kind']): NearAccessKeySnapshot {
  return Object.freeze({
    accountId: ACCOUNT_ID,
    publicKey: PUBLIC_KEY,
    nonce: '1',
    permission:
      kind === 'full-access'
        ? { kind: 'full-access' }
        : {
            kind: 'function-call',
            allowanceRaw: null,
            receiverId: 'contract.near',
            methodNames: []
          },
    blockHash: account.blockHash,
    blockHeight: account.blockHeight
  })
}

describe('NEAR account access observation', () => {
  it('treats a missing key on an unknown account as missing', async () => {
    let accounts = 0
    const observation = await observeNearAccountAccess(
      {
        async getAccessKey() {
          return null
        },
        async getAccount() {
          accounts += 1
          return null
        }
      },
      ACCOUNT_ID,
      PUBLIC_KEY
    )
    assert.equal(observation, 'missing-account')
    assert.equal(accounts, 1)
  })

  it('treats a missing key on an existing account as present', async () => {
    const observation = await observeNearAccountAccess(
      {
        async getAccessKey() {
          return null
        },
        async getAccount() {
          return account
        }
      },
      ACCOUNT_ID,
      PUBLIC_KEY
    )
    assert.equal(observation, 'present')
  })

  it('reads an existing key without a second account query', async () => {
    let accounts = 0
    const fullAccess = await observeNearAccountAccess(
      {
        async getAccessKey() {
          return key('full-access')
        },
        async getAccount() {
          accounts += 1
          return account
        }
      },
      ACCOUNT_ID,
      PUBLIC_KEY
    )
    const limited = await observeNearAccountAccess(
      {
        async getAccessKey() {
          return key('function-call')
        },
        async getAccount() {
          accounts += 1
          return null
        }
      },
      ACCOUNT_ID,
      PUBLIC_KEY
    )
    assert.equal(fullAccess, 'full-access')
    assert.equal(limited, 'present')
    assert.equal(accounts, 0)
  })

  it('keeps a structured missing account and hides other query failures', async () => {
    const missing = await observeNearAccountAccess(
      {
        async getAccessKey() {
          throw new NearRpcError('account-not-found', 'NEAR account was not found')
        },
        async getAccount() {
          throw new Error('account query should not run')
        }
      },
      ACCOUNT_ID,
      PUBLIC_KEY
    )
    const unknownKey = await observeNearAccountAccess(
      {
        async getAccessKey() {
          throw new NearRpcError('network-unavailable', 'NEAR RPC endpoint is unavailable')
        },
        async getAccount() {
          return null
        }
      },
      ACCOUNT_ID,
      PUBLIC_KEY
    )
    const unknownAccount = await observeNearAccountAccess(
      {
        async getAccessKey() {
          return null
        },
        async getAccount() {
          throw new NearRpcError('timeout', 'NEAR RPC request timed out')
        }
      },
      ACCOUNT_ID,
      PUBLIC_KEY
    )
    assert.equal(missing, 'missing-account')
    assert.equal(unknownKey, 'unknown')
    assert.equal(unknownAccount, 'unknown')
  })

  it('reads a creation key without a second account query', async () => {
    let accounts = 0
    const rpc = {
      async getAccessKey() {
        return null
      },
      async getAccount() {
        accounts += 1
        return account
      }
    }
    const missingKey = await readNearCreationAccessKey(rpc, ACCOUNT_ID, PUBLIC_KEY)
    const fullAccess = await readNearCreationAccessKey(
      {
        async getAccessKey() {
          return key('full-access')
        }
      },
      ACCOUNT_ID,
      PUBLIC_KEY
    )
    const limited = await readNearCreationAccessKey(
      {
        async getAccessKey() {
          return key('function-call')
        }
      },
      ACCOUNT_ID,
      PUBLIC_KEY
    )
    const missingAccount = await readNearCreationAccessKey(
      {
        async getAccessKey() {
          throw new NearRpcError('account-not-found', 'NEAR account was not found')
        }
      },
      ACCOUNT_ID,
      PUBLIC_KEY
    )
    const unknown = await readNearCreationAccessKey(
      {
        async getAccessKey() {
          throw new NearRpcError('timeout', 'NEAR RPC request timed out')
        }
      },
      ACCOUNT_ID,
      PUBLIC_KEY
    )
    assert.equal(missingKey, 'present')
    assert.equal(fullAccess, 'full-access')
    assert.equal(limited, 'present')
    assert.equal(missingAccount, 'missing-account')
    assert.equal(unknown, 'unknown')
    assert.equal(accounts, 0)
  })
})

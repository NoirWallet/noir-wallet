import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { readNearCreationAccessKey } from '../../../../src/background/chains/near/near-account-access-observation.ts'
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

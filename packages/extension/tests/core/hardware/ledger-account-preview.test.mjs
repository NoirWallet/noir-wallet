import assert from 'node:assert/strict'
import { it } from 'node:test'
import { nearImplicitAccountIdFromPublicKey } from '../../../src/core/chains/near/identifiers.ts'
import { previewLedgerNearImplicitAccount } from '../../../src/popup/services/ledger-account-preview.ts'

const PUBLIC_KEY = 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'
const IMPLICIT = nearImplicitAccountIdFromPublicKey(PUBLIC_KEY)
const NAMED = 'alice.near'

function nearRpc(implicit) {
  const accountIds = []
  const accessKeys = []
  return {
    accountIds,
    accessKeys,
    async getAccount(accountId) {
      accountIds.push(accountId)
      if (accountId === IMPLICIT) return implicit
      if (accountId === NAMED) {
        return {
          accountId: NAMED,
          amountRaw: '99',
          lockedRaw: '0',
          storageUsage: 0,
          codeHash: '1'.repeat(64),
          blockHash: 'block',
          blockHeight: 1
        }
      }
      throw new Error('Unexpected NEAR account lookup')
    },
    async getAccessKey(accountId, publicKey) {
      accessKeys.push([accountId, publicKey])
      if (accountId !== NAMED || publicKey !== PUBLIC_KEY) {
        throw new Error('Unexpected NEAR access key lookup')
      }
      return {
        accountId: NAMED,
        publicKey,
        nonce: '1',
        permission: { kind: 'full-access' },
        blockHash: 'block',
        blockHeight: 1
      }
    }
  }
}

function namedAccountFetch() {
  return async () =>
    new Response(
      JSON.stringify({
        public_key: PUBLIC_KEY,
        account_ids: [NAMED, IMPLICIT]
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )
}

async function preview(implicit) {
  const rpc = nearRpc(implicit)
  const result = await previewLedgerNearImplicitAccount({
    address: IMPLICIT,
    networkName: 'NEAR',
    network: 'mainnet',
    publicKey: PUBLIC_KEY,
    rpc,
    signal: new AbortController().signal,
    fetchImpl: namedAccountFetch()
  })
  return { result, rpc }
}

it('reads only the implicit NEAR balance and leaves a missing account at zero', async () => {
  const missing = await preview(null)
  assert.deepEqual(missing.result, {
    status: 'available',
    balanceRaw: '0',
    decimals: 24,
    symbol: 'NEAR',
    networkName: 'NEAR',
    used: false
  })
  assert.equal('accountName' in missing.result, false)
  assert.deepEqual(missing.rpc.accountIds, [IMPLICIT])
  assert.deepEqual(missing.rpc.accessKeys, [])

  const present = await preview({
    accountId: IMPLICIT,
    amountRaw: '7',
    lockedRaw: '0',
    storageUsage: 0,
    codeHash: '1'.repeat(64),
    blockHash: 'block',
    blockHeight: 1
  })
  assert.deepEqual(present.result, {
    status: 'available',
    balanceRaw: '7',
    decimals: 24,
    symbol: 'NEAR',
    networkName: 'NEAR',
    used: true
  })
  assert.equal('accountName' in present.result, false)
  assert.deepEqual(present.rpc.accountIds, [IMPLICIT])
  assert.deepEqual(present.rpc.accessKeys, [])
})

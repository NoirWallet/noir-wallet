import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { base58 } from '@scure/base'

import {
  decideWalletRemovalNearAck,
  type WalletRemovalNearAck,
  type WalletRemovalNearSnapshot
} from '../../../../src/background/chains/near/wallet-removal-near-ack.ts'
import type { NearChainAccessKey } from '../../../../src/core/chains/near/access-keys/model.ts'
import { nearImplicitAccountIdFromPublicKey } from '../../../../src/core/chains/near/identifiers.ts'
import {
  mlDsa65PublicKeyHash,
  NEAR_ML_DSA_65_PUBLIC_KEY_BYTES
} from '../../../../src/core/chains/near/keys/public-key.ts'

const WALLET_ID = 'wallet-1'
const ACCOUNT_ID = 'account-1'
const CHAIN_ACCOUNT_ID = 'chain-near-1'
const NAMED_ACCOUNT = 'alice.near'
const CHAIN_ID = 'near:testnet'
const ED25519 = `ed25519:${base58.encode(new Uint8Array(32).fill(7))}`
const IMPLICIT = nearImplicitAccountIdFromPublicKey(ED25519)
const ML_DSA_BYTES = new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(9)
const ML_DSA_KEY = `ml-dsa-65:${base58.encode(ML_DSA_BYTES)}`
const ML_DSA_HASH = mlDsa65PublicKeyHash(ML_DSA_BYTES)

type Listed = readonly NearChainAccessKey[] | 'missing' | 'unavailable'

function snapshot(input: {
  readonly kind?: 'software' | 'private-key'
  readonly wordCount?: 12 | 24
  readonly chains?: 'none' | 'one' | 'pea'
  readonly implicit?: boolean
}): WalletRemovalNearSnapshot {
  const kind = input.kind ?? 'software'
  const chains = input.chains ?? 'one'
  const source =
    kind === 'software'
      ? { kind: 'software', mnemonicWordCount: input.wordCount ?? 12 }
      : { kind: 'private-key' }
  return {
    keyDomains: [{ id: WALLET_ID, source }],
    accounts: [{ id: ACCOUNT_ID, keyDomainId: WALLET_ID, accountIndex: 0 }],
    chainAccounts:
      chains === 'none'
        ? []
        : [
            {
              id: CHAIN_ACCOUNT_ID,
              scope: { keyDomainId: WALLET_ID, accountId: ACCOUNT_ID, chainId: CHAIN_ID },
              derivation: { scheme: chains === 'pea' ? 'near-pea' : 'slip10' },
              identity: { kind: 'account-identifier', value: NAMED_ACCOUNT }
            }
          ],
    addresses:
      input.implicit === false
        ? []
        : [{ chainAccountId: CHAIN_ACCOUNT_ID, scheme: 'near', value: IMPLICIT }]
  }
}

async function decide(input: {
  readonly snap?: WalletRemovalNearSnapshot
  readonly listed?: Listed
  readonly ed25519?: () => Promise<string>
  readonly mlDsa?: () => Promise<string>
}): Promise<WalletRemovalNearAck & { readonly ed25519Calls: number; readonly mlDsaCalls: number }> {
  let ed25519Calls = 0
  let mlDsaCalls = 0
  const result = await decideWalletRemovalNearAck(
    { walletId: WALLET_ID, accountId: ACCOUNT_ID },
    {
      async readSnapshot() {
        return input.snap ?? snapshot({})
      },
      async currentNetwork() {
        return 'testnet'
      },
      async listAccessKeys() {
        return input.listed ?? []
      },
      async deriveEd25519PublicKey() {
        ed25519Calls += 1
        if (!input.ed25519) throw new Error('ed25519 derive failed')
        return input.ed25519()
      },
      async deriveMlDsaPublicKey() {
        mlDsaCalls += 1
        if (!input.mlDsa) throw new Error('ml-dsa derive failed')
        return input.mlDsa()
      }
    }
  )
  return { ...result, ed25519Calls, mlDsaCalls }
}

describe('wallet removal NEAR acknowledgement', () => {
  it('does not require acknowledgement for a private-key wallet', async () => {
    const result = await decide({
      snap: snapshot({ kind: 'private-key' }),
      listed: []
    })
    assert.equal(result.status, 'not-required')
  })

  it('does not require acknowledgement when the software wallet has no NEAR account', async () => {
    const result = await decide({ snap: snapshot({ chains: 'none' }) })
    assert.equal(result.status, 'not-required')
  })

  it('does not require acknowledgement for a pea derivation', async () => {
    const result = await decide({ snap: snapshot({ chains: 'pea' }), listed: [] })
    assert.equal(result.status, 'not-required')
  })

  it('does not require acknowledgement when the chain account is missing', async () => {
    const result = await decide({ listed: 'missing' })
    assert.equal(result.status, 'not-required')
  })

  it('is unavailable when the chain list cannot be read', async () => {
    const result = await decide({ listed: 'unavailable' })
    assert.equal(result.status, 'unavailable')
  })

  it('does not require acknowledgement when a stored 12-word ed25519 key is still FullAccess', async () => {
    const result = await decide({
      listed: [{ publicKey: ED25519, permission: 'full-access' }]
    })
    assert.equal(result.status, 'not-required')
    assert.equal(result.ed25519Calls, 0)
  })

  it('requires acknowledgement when a 12-word ed25519 key is not FullAccess', async () => {
    const result = await decide({
      listed: [{ publicKey: ED25519, permission: 'function-call' }]
    })
    assert.equal(result.status, 'required')
  })

  it('derives ed25519 when the implicit address is missing', async () => {
    const result = await decide({
      snap: snapshot({ implicit: false }),
      listed: [{ publicKey: ED25519, permission: 'full-access' }],
      ed25519: async () => ED25519
    })
    assert.equal(result.status, 'not-required')
    assert.equal(result.ed25519Calls, 1)
  })

  it('is unavailable when ed25519 derivation throws', async () => {
    const result = await decide({
      snap: snapshot({ implicit: false }),
      ed25519: async () => {
        throw new Error('ed25519 derive failed')
      }
    })
    assert.equal(result.status, 'unavailable')
  })

  it('does not derive ML-DSA when a 24-word ed25519 key is still FullAccess', async () => {
    const result = await decide({
      snap: snapshot({ wordCount: 24 }),
      listed: [{ publicKey: ED25519, permission: 'full-access' }]
    })
    assert.equal(result.status, 'not-required')
    assert.equal(result.mlDsaCalls, 0)
  })

  it('does not require acknowledgement when 24-word ML-DSA is still FullAccess', async () => {
    const result = await decide({
      snap: snapshot({ wordCount: 24 }),
      listed: [{ publicKey: ML_DSA_HASH, permission: 'full-access' }],
      mlDsa: async () => ML_DSA_KEY
    })
    assert.equal(result.status, 'not-required')
  })

  it('requires acknowledgement when neither 24-word key is FullAccess', async () => {
    const result = await decide({
      snap: snapshot({ wordCount: 24 }),
      listed: [],
      mlDsa: async () => ML_DSA_KEY
    })
    assert.equal(result.status, 'required')
  })

  it('is unavailable when 24-word ML-DSA derivation throws', async () => {
    const result = await decide({
      snap: snapshot({ wordCount: 24 }),
      listed: [],
      mlDsa: async () => {
        throw new Error('ml-dsa derive failed')
      }
    })
    assert.equal(result.status, 'unavailable')
  })
})

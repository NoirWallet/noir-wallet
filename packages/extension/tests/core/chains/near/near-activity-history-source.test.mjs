import { test } from 'node:test'
import { expect } from '@playwright/test'

import { NEAR_NETWORKS } from '../../../../src/config/networks.ts'
import { createNearActivityHistorySource } from '../../../../src/infrastructure/chains/near/near-activity-history-source.ts'

const scope = { keyDomainId: 'wallet-domain', accountId: 'account-1' }

test.describe('NEAR activity history source', () => {
  test('merges indexed incoming and outgoing native and token transfers', async () => {
    const requests = []
    const source = createNearActivityHistorySource({
      chainId: NEAR_NETWORKS.mainnet.chainId,
      fetchImpl: async (url, init) => {
        const body = JSON.parse(init.body)
        requests.push({ url, body })
        const incoming = body.direction === 'receiver'
        return new Response(
          JSON.stringify({
            resume_token: null,
            transfers: [
              {
                amount: incoming ? '2500000' : '-1000000000000000000000000',
                asset_id: incoming ? 'nep141:usdt.tether-token.near' : 'native:near',
                block_height: incoming ? '101' : '100',
                block_timestamp: incoming ? '1700000001000000000' : '1700000000000000000',
                other_account_id: incoming ? 'sender.near' : 'recipient.near',
                receipt_id: incoming ? 'receipt-in' : 'receipt-out',
                transaction_id: incoming ? 'transaction-in' : 'transaction-out',
                transfer_index: incoming ? 2 : 1
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
    })

    const { items } = await source.readAddressActivity({ scope, address: 'alice.near' })
    expect(items).toHaveLength(2)
    expect(items[0]).toMatchObject({
      id: 'rpc:near:transaction-in:2',
      status: 'final',
      completeness: 'complete',
      snapshot: {
        direction: 'incoming',
        primaryAmount: {
          assetId: `${NEAR_NETWORKS.mainnet.chainId}/nep141:usdt.tether-token.near`,
          amountRaw: '2500000'
        }
      }
    })
    expect(items[1]).toMatchObject({
      id: 'rpc:near:transaction-out:1',
      snapshot: {
        direction: 'outgoing',
        primaryAmount: {
          assetId: `${NEAR_NETWORKS.mainnet.chainId}/slip44:397`,
          amountRaw: '1000000000000000000000000'
        }
      }
    })
    expect(requests.map(request => request.body.direction)).toEqual(['receiver', 'sender'])
  })

  test('rejects malformed transfer rows atomically', async () => {
    const source = createNearActivityHistorySource({
      chainId: NEAR_NETWORKS.mainnet.chainId,
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            resume_token: null,
            transfers: [
              {
                amount: '1',
                asset_id: 'native:near',
                block_height: '1',
                block_timestamp: '1',
                other_account_id: 'INVALID',
                receipt_id: 'receipt',
                transaction_id: null,
                transfer_index: 0
              }
            ]
          }),
          { status: 200 }
        )
    })

    await expect(source.readAddressActivity({ scope, address: 'alice.near' })).rejects.toThrow(
      /FastNear/
    )
  })

  test('merges one swap hash into one swap row', async () => {
    const hash = 'grTmRF'
    const { items } = await readNear([
      transfer({
        hash,
        direction: 'outgoing',
        amount: HALF_NEAR,
        assetId: 'nep141:wrap.near',
        timestamp: 1_700_000_000_000,
        otherAccountId: 'wrap.near',
        methodName: 'ft_transfer_call'
      }),
      transfer({
        hash,
        direction: 'incoming',
        amount: USDT_AMOUNT,
        assetId: `nep141:${USDT}`,
        timestamp: 1_700_000_000_000,
        otherAccountId: 'rhea.near',
        methodName: 'ft_transfer',
        transferIndex: 1
      })
    ])

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: `rpc:near:${hash}`,
      kind: 'swap',
      snapshot: {
        direction: 'outgoing',
        primaryAmount: {
          assetId: `${chainId}/nep141:wrap.near`,
          amountRaw: HALF_NEAR
        },
        counterAmount: {
          assetId: `${chainId}/nep141:${USDT}`,
          amountRaw: USDT_AMOUNT
        }
      }
    })
    expect(items[0].segments.map(segment => segment.evidence.transactionHash)).toEqual([hash])
  })

  test('collapses a storage deposit and its native refund into one row', async () => {
    const hash = '68LPGv'
    const { items } = await readNear([
      transfer({
        hash,
        direction: 'outgoing',
        amount: STORAGE_NEAR,
        assetId: 'native:near',
        timestamp: 1_700_000_010_000,
        otherAccountId: USDT,
        methodName: 'storage_deposit'
      }),
      transfer({
        hash,
        direction: 'incoming',
        amount: STORAGE_NEAR,
        assetId: 'native:near',
        timestamp: 1_700_000_010_000,
        otherAccountId: USDT,
        transferIndex: 1
      })
    ])

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: `rpc:near:${hash}`,
      kind: 'contract-call',
      snapshot: {
        direction: 'contract',
        recipient: { address: USDT }
      }
    })
    expect(items[0].snapshot.primaryAmount).toBeUndefined()
  })

  test('attaches wrap and storage preparation to the following swap', async () => {
    const startedAt = 1_700_000_100_000
    const { items } = await readNear([
      transfer({
        hash: 'FSR2',
        direction: 'outgoing',
        amount: HALF_NEAR,
        assetId: 'native:near',
        timestamp: startedAt,
        otherAccountId: 'wrap.near',
        methodName: 'near_deposit'
      }),
      transfer({
        hash: 'GiZy',
        direction: 'outgoing',
        amount: STORAGE_NEAR,
        assetId: 'native:near',
        timestamp: startedAt + 4_000,
        otherAccountId: 'wrap.near',
        methodName: 'storage_deposit'
      }),
      transfer({
        hash: 'GiZy',
        direction: 'outgoing',
        amount: STORAGE_NEAR,
        assetId: 'native:near',
        timestamp: startedAt + 4_000,
        otherAccountId: USDT,
        methodName: 'storage_deposit',
        transferIndex: 1
      }),
      transfer({
        hash: 'GiZy',
        direction: 'incoming',
        amount: STORAGE_NEAR,
        assetId: 'native:near',
        timestamp: startedAt + 4_000,
        otherAccountId: 'wrap.near',
        transferIndex: 2
      }),
      transfer({
        hash: 'GiZy',
        direction: 'incoming',
        amount: STORAGE_NEAR,
        assetId: 'native:near',
        timestamp: startedAt + 4_000,
        otherAccountId: USDT,
        transferIndex: 3
      }),
      transfer({
        hash: '75P6',
        direction: 'outgoing',
        amount: STORAGE_NEAR,
        assetId: 'native:near',
        timestamp: startedAt + 8_000,
        otherAccountId: 'wrap.near',
        methodName: 'storage_deposit'
      }),
      transfer({
        hash: '75P6',
        direction: 'incoming',
        amount: STORAGE_NEAR,
        assetId: 'native:near',
        timestamp: startedAt + 8_000,
        otherAccountId: 'wrap.near',
        transferIndex: 1
      }),
      transfer({
        hash: '63ez',
        direction: 'outgoing',
        amount: HALF_NEAR,
        assetId: 'nep141:wrap.near',
        timestamp: startedAt + 12_000,
        otherAccountId: 'wrap.near',
        methodName: 'ft_transfer_call'
      }),
      transfer({
        hash: '63ez',
        direction: 'incoming',
        amount: USDT_AMOUNT,
        assetId: `nep141:${USDT}`,
        timestamp: startedAt + 12_000,
        otherAccountId: 'rhea.near',
        methodName: 'ft_transfer',
        transferIndex: 1
      })
    ])

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: 'rpc:near:63ez',
      kind: 'swap',
      snapshot: {
        primaryAmount: {
          assetId: `${chainId}/slip44:397`,
          amountRaw: HALF_NEAR
        },
        counterAmount: {
          assetId: `${chainId}/nep141:${USDT}`,
          amountRaw: USDT_AMOUNT
        }
      }
    })
    expect(items[0].segments.map(segment => segment.evidence.transactionHash).sort()).toEqual(
      ['63ez', '75P6', 'FSR2', 'GiZy'].sort()
    )
  })

  test('leaves a near deposit with a different amount outside the swap', async () => {
    const startedAt = 1_700_000_200_000
    const { items } = await readNear([
      transfer({
        hash: 'other-wrap',
        direction: 'outgoing',
        amount: DIFFERENT_NEAR,
        assetId: 'native:near',
        timestamp: startedAt,
        otherAccountId: 'wrap.near',
        methodName: 'near_deposit'
      }),
      transfer({
        hash: 'swap-hash',
        direction: 'outgoing',
        amount: HALF_NEAR,
        assetId: 'nep141:wrap.near',
        timestamp: startedAt + 5_000,
        otherAccountId: 'wrap.near',
        methodName: 'ft_transfer_call'
      }),
      transfer({
        hash: 'swap-hash',
        direction: 'incoming',
        amount: USDT_AMOUNT,
        assetId: `nep141:${USDT}`,
        timestamp: startedAt + 5_000,
        otherAccountId: 'rhea.near',
        methodName: 'ft_transfer',
        transferIndex: 1
      })
    ])

    expect(items).toHaveLength(2)
    expect(items.find(item => item.id === 'rpc:near:other-wrap')).toMatchObject({
      kind: 'swap',
      snapshot: {
        direction: 'outgoing',
        primaryAmount: {
          assetId: `${chainId}/slip44:397`,
          amountRaw: DIFFERENT_NEAR
        },
        counterAmount: {
          assetId: `${chainId}/nep141:wrap.near`,
          amountRaw: DIFFERENT_NEAR
        },
        recipient: { address: 'alice.near' }
      }
    })
    expect(items.find(item => item.id === 'rpc:near:swap-hash')).toMatchObject({
      kind: 'swap',
      snapshot: {
        primaryAmount: {
          assetId: `${chainId}/nep141:wrap.near`,
          amountRaw: HALF_NEAR
        }
      }
    })
    expect(items.find(item => item.id === 'rpc:near:swap-hash').segments).toHaveLength(1)
  })

  test('records one near deposit with storage as a wrap swap', async () => {
    const hash = 'wrap-hash'
    const { items } = await readNear([
      transfer({
        hash,
        direction: 'outgoing',
        amount: HALF_NEAR,
        assetId: 'native:near',
        timestamp: 1_700_000_700_000,
        otherAccountId: 'wrap.near',
        methodName: 'near_deposit'
      }),
      transfer({
        hash,
        direction: 'outgoing',
        amount: STORAGE_NEAR,
        assetId: 'native:near',
        timestamp: 1_700_000_700_000,
        otherAccountId: 'wrap.near',
        methodName: 'storage_deposit',
        transferIndex: 1
      }),
      transfer({
        hash,
        direction: 'incoming',
        amount: STORAGE_NEAR,
        assetId: 'native:near',
        timestamp: 1_700_000_700_000,
        otherAccountId: 'wrap.near',
        transferIndex: 2
      })
    ])

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: `rpc:near:${hash}`,
      kind: 'swap',
      snapshot: {
        primaryAmount: { assetId: `${chainId}/slip44:397`, amountRaw: HALF_NEAR },
        counterAmount: { assetId: `${chainId}/nep141:wrap.near`, amountRaw: HALF_NEAR },
        recipient: { address: 'alice.near' }
      }
    })
    expect(items[0].segments.map(segment => segment.evidence.transactionHash)).toEqual([hash])
  })

  test('records an incoming near withdraw as an unwrap swap', async () => {
    const hash = 'unwrap-hash'
    const { items } = await readNear([
      transfer({
        hash,
        direction: 'incoming',
        amount: HALF_NEAR,
        assetId: 'native:near',
        timestamp: 1_700_000_800_000,
        otherAccountId: 'wrap.near',
        methodName: 'near_withdraw'
      })
    ])

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: `rpc:near:${hash}`,
      kind: 'swap',
      snapshot: {
        primaryAmount: { assetId: `${chainId}/nep141:wrap.near`, amountRaw: HALF_NEAR },
        counterAmount: { assetId: `${chainId}/slip44:397`, amountRaw: HALF_NEAR },
        recipient: { address: 'alice.near' }
      }
    })
    expect(items[0].segments).toHaveLength(1)
  })

  test('groups a ref swap and its storage deposit as one swap', async () => {
    const startedAt = 1_700_000_900_000
    const { items } = await readNear([
      transfer({
        hash: 'ref-storage',
        direction: 'outgoing',
        amount: STORAGE_NEAR,
        assetId: 'native:near',
        timestamp: startedAt,
        otherAccountId: 'wrap.near',
        methodName: 'storage_deposit'
      }),
      transfer({
        hash: 'ref-storage',
        direction: 'incoming',
        amount: STORAGE_NEAR,
        assetId: 'native:near',
        timestamp: startedAt,
        otherAccountId: 'wrap.near',
        transferIndex: 1
      }),
      transfer({
        hash: 'ref-swap',
        direction: 'outgoing',
        amount: USDT_AMOUNT,
        assetId: `nep141:${USDT}`,
        timestamp: startedAt + 3_000,
        otherAccountId: 'v2.ref-finance.near',
        methodName: 'swap'
      }),
      transfer({
        hash: 'ref-swap',
        direction: 'incoming',
        amount: HALF_NEAR,
        assetId: 'nep141:wrap.near',
        timestamp: startedAt + 3_000,
        otherAccountId: 'v2.ref-finance.near',
        methodName: 'swap',
        transferIndex: 1
      }),
      transfer({
        hash: 'ref-swap',
        direction: 'incoming',
        amount: '1',
        assetId: 'native:near',
        timestamp: startedAt + 3_000,
        otherAccountId: 'v2.ref-finance.near',
        transferIndex: 2
      })
    ])

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      kind: 'swap',
      snapshot: {
        primaryAmount: { assetId: `${chainId}/nep141:${USDT}`, amountRaw: USDT_AMOUNT },
        counterAmount: { assetId: `${chainId}/nep141:wrap.near`, amountRaw: HALF_NEAR },
        recipient: { address: 'alice.near' }
      }
    })
    expect(items[0].segments.map(segment => segment.evidence.transactionHash).sort()).toEqual([
      'ref-storage',
      'ref-swap'
    ])
  })

  test('keeps a later swap outside the preparation window', async () => {
    const startedAt = 1_700_000_300_000
    const { items } = await readNear([
      ...swapLegs('first-swap', startedAt),
      ...swapLegs('later-swap', startedAt + 40_000, '999')
    ])

    expect(items.map(item => item.id).sort()).toEqual([
      'rpc:near:first-swap',
      'rpc:near:later-swap'
    ])
    expect(items.every(item => item.kind === 'swap')).toBe(true)
  })

  test('adds NearBlocks key actions and drops the sibling transfer receipt', async () => {
    const addHash = '54J3LUSaddKey000000000000000000000000000'
    const deleteHash = '4D7sTjjdeleteKey00000000000000000000000'
    const addKey = 'ed25519:AqMkGCSgKTJ59C4pHEMPp9Ppkc3oHN5hrR1zEQqGETxy'
    const deleteKey = 'ed25519:BdMkGCSgKTJ59C4pHEMPp9Ppkc3oHN5hrR1zEQqGETxy'
    const { items } = await readNear(
      [],
      {
        txns: [
          keyTxn(addHash, 'ADD_KEY', 1_700_000_400_000),
          keyTxn(addHash, 'TRANSFER', 1_700_000_400_000),
          keyTxn(deleteHash, 'DELETE_KEY', 1_700_000_390_000)
        ]
      },
      {
        [addHash]: keyDetail('ADD_KEY', addKey),
        [deleteHash]: keyDetail('DELETE_KEY', deleteKey)
      }
    )

    expect(items).toHaveLength(2)
    expect(items.map(item => item.id)).toEqual([
      `rpc:near:key:${addHash}`,
      `rpc:near:key:${deleteHash}`
    ])
    expect(items.map(item => item.snapshot.nearAction)).toEqual([
      { schemaVersion: 1, action: 'add-key', publicKey: addKey },
      { schemaVersion: 1, action: 'delete-key', publicKey: deleteKey }
    ])
    expect(
      items.every(item => item.kind === 'contract-call' && item.snapshot.direction === 'self')
    ).toBe(true)
    expect(items.some(item => item.kind === 'transfer')).toBe(false)
    expect(items.every(item => item.snapshot.primaryAmount === undefined)).toBe(true)
  })

  test('reports a NearBlocks list failure separately from a successful empty key list', async () => {
    const failed = await readNear([], { status: 503 })
    const empty = await readNear([], { txns: [] })
    expect(failed).toMatchObject({ items: [], keyActionsFailed: true })
    expect(empty).toMatchObject({ items: [], keyActionsFailed: false })
  })

  test('returns FastNear rows when the NearBlocks list fails', async () => {
    const { items } = await readNear(
      [
        transfer({
          hash: 'plain-send',
          direction: 'outgoing',
          amount: '1',
          assetId: 'native:near',
          timestamp: 1_700_000_500_000,
          otherAccountId: 'bob.near'
        })
      ],
      { status: 500 }
    )

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: 'rpc:near:plain-send:0',
      kind: 'transfer',
      snapshot: { direction: 'outgoing' }
    })
  })

  test('keeps a key row when its NearBlocks detail fails', async () => {
    const hash = 'detailFailKey000000000000000000000000000'
    const { items } = await readNear(
      [],
      {
        txns: [keyTxn(hash, 'ADD_KEY', 1_700_000_600_000)]
      },
      { [hash]: 'fail' }
    )

    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({
      id: `rpc:near:key:${hash}`,
      kind: 'contract-call',
      snapshot: {
        direction: 'self',
        nearAction: { schemaVersion: 1, action: 'add-key' }
      }
    })
    expect(items[0].snapshot.nearAction.publicKey).toBeUndefined()
    expect(items[0].snapshot.primaryAmount).toBeUndefined()
  })
})

const chainId = NEAR_NETWORKS.mainnet.chainId
const USDT = 'usdt.tether-token.near'
const HALF_NEAR = '500000000000000000000000'
const DIFFERENT_NEAR = '400000000000000000000000'
const STORAGE_NEAR = '1250000000000000000000'
const USDT_AMOUNT = '1259151'

function nanos(milliseconds) {
  return String(BigInt(milliseconds) * 1_000_000n)
}

function transfer({
  hash,
  direction,
  amount,
  assetId,
  timestamp,
  otherAccountId,
  methodName = null,
  transferIndex = 0
}) {
  return {
    amount: direction === 'incoming' ? amount : `-${amount}`,
    asset_id: assetId,
    block_height: '100',
    block_timestamp: nanos(timestamp),
    other_account_id: otherAccountId,
    receipt_id: `${hash}-receipt-${transferIndex}`,
    transaction_id: hash,
    transfer_index: transferIndex,
    ...(methodName ? { method_name: methodName, transfer_type: methodName } : {}),
    signer_id: 'alice.near'
  }
}

function swapLegs(hash, timestamp, counterAmount = USDT_AMOUNT) {
  return [
    transfer({
      hash,
      direction: 'outgoing',
      amount: HALF_NEAR,
      assetId: 'nep141:wrap.near',
      timestamp,
      otherAccountId: 'wrap.near',
      methodName: 'ft_transfer_call'
    }),
    transfer({
      hash,
      direction: 'incoming',
      amount: counterAmount,
      assetId: `nep141:${USDT}`,
      timestamp,
      otherAccountId: 'rhea.near',
      methodName: 'ft_transfer',
      transferIndex: 1
    })
  ]
}

function keyTxn(hash, action, timestamp) {
  return {
    transaction_hash: hash,
    block_timestamp: nanos(timestamp),
    block: { block_height: 42 },
    actions: [{ action }]
  }
}

function keyDetail(action, publicKey) {
  return {
    data: {
      actions: [
        {
          action,
          args: { access_key: { nonce: 0, permission: 'FullAccess' }, public_key: publicKey }
        }
      ]
    }
  }
}

function readNear(legs, nearblocks = { txns: [] }, details = {}) {
  const source = createNearActivityHistorySource({
    chainId,
    fetchImpl: async (url, init) => {
      const href = String(url)
      if (href.endsWith('/v0/transfers')) {
        const body = JSON.parse(init.body)
        const outgoing = body.direction === 'sender'
        expect(body.ignore_system).toBe(true)
        return new Response(
          JSON.stringify({
            resume_token: null,
            transfers: legs.filter(row => String(row.amount).startsWith('-') === outgoing)
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      }
      if (href.includes('/v1/account/') && href.includes('/txns?')) {
        if (nearblocks.status) return new Response('unavailable', { status: nearblocks.status })
        return new Response(JSON.stringify(nearblocks), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }
      if (href.includes('/v3/txns/')) {
        const hash = decodeURIComponent(href.slice(href.indexOf('/v3/txns/') + '/v3/txns/'.length))
        if (details[hash] === 'fail') return new Response('unavailable', { status: 500 })
        return new Response(JSON.stringify(details[hash] ?? { data: { actions: [] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }
      throw new Error(`Unexpected activity URL ${href}`)
    }
  })
  return source.readAddressActivity({ scope, address: 'alice.near' })
}

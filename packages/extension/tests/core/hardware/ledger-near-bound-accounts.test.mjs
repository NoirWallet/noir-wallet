import assert from 'node:assert/strict'
import { it } from 'node:test'
import { nearPublicKeyFromImplicitAccountId } from '../../../src/core/chains/near/index.ts'
import {
  LEDGER_NEAR_BOUND_DEBOUNCE_MS,
  LEDGER_NEAR_BOUND_RPC_CONCURRENCY,
  applyLedgerNearBoundResult,
  ledgerNearBoundRows,
  assertLedgerNearDelegatedFullAccess,
  loadLedgerNearBoundAccounts,
  openLedgerNearBound,
  selectedLedgerNearBoundAccountIds,
  toggleLedgerNearBoundAccount
} from '../../../src/services/hardware/ledger-near-bound-accounts.ts'

function account(byte) {
  const implicitAccountId = byte.toString(16).padStart(2, '0').repeat(32)
  return {
    implicitAccountId,
    publicKey: nearPublicKeyFromImplicitAccountId(implicitAccountId)
  }
}

function selection(identity, derivationPath = "m/44'/397'/0'/0'/0'") {
  return {
    derivationPath,
    network: 'mainnet',
    publicKey: identity.publicKey,
    implicitAccountId: identity.implicitAccountId
  }
}

function fastNear(publicKey, accountIds) {
  return async () =>
    new Response(JSON.stringify({ public_key: publicKey, account_ids: accountIds }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
}

function snapshot(accountId, amountRaw) {
  return {
    accountId,
    amountRaw,
    lockedRaw: '0',
    storageUsage: 0,
    codeHash: '1'.repeat(32),
    blockHash: '1'.repeat(32),
    blockHeight: 1
  }
}

function tick() {
  return new Promise(resolve => setTimeout(resolve, 0))
}

it('keeps the implicit account first and orders named balances', () => {
  assert.equal(LEDGER_NEAR_BOUND_DEBOUNCE_MS, 200)
  const rows = ledgerNearBoundRows({
    implicitAccountId: 'implicit',
    implicitBalanceYocto: null,
    delegated: [
      { accountId: 'b.near', kind: 'named', balanceYocto: '2' },
      { accountId: 'a.near', kind: 'named', balanceYocto: '2' },
      { accountId: 'c.near', kind: 'named', balanceYocto: '9' }
    ],
    importedAccountIds: new Set(['a.near'])
  })
  assert.deepEqual(
    rows.map(row => [row.kind, row.accountId, row.balanceYocto, row.imported]),
    [
      ['implicit', 'implicit', '0', false],
      ['named', 'c.near', '9', false],
      ['named', 'a.near', '2', true],
      ['named', 'b.near', '2', false]
    ]
  )
})

it('lists full-access accounts from a truncated lookup and ignores stale or aborted results', async () => {
  const identity = account(0xe2)
  const queried = []
  const rpc = {
    async getAccount(accountId) {
      queried.push(accountId)
      if (accountId === identity.implicitAccountId) return null
      if (accountId === 'limited.near') return snapshot(accountId, '100')
      if (accountId === 'rich.near') return snapshot(accountId, '10')
      if (accountId === 'zebra.near') return snapshot(accountId, '10')
      if (accountId === 'poor.near') return snapshot(accountId, '1')
      return null
    },
    async getAccessKey(accountId, publicKey) {
      queried.push(`${accountId}:${publicKey}`)
      if (accountId === 'limited.near') {
        return {
          ...snapshot(accountId, '0'),
          publicKey,
          nonce: '1',
          permission: {
            kind: 'function-call',
            allowanceRaw: null,
            receiverId: 'app.near',
            methodNames: []
          }
        }
      }
      return {
        ...snapshot(accountId, '0'),
        publicKey,
        nonce: '1',
        permission: { kind: 'full-access' }
      }
    }
  }
  const result = await loadLedgerNearBoundAccounts({
    selection: selection(identity),
    generation: 4,
    signal: new AbortController().signal,
    rpc,
    fetch: fastNear(identity.publicKey, [
      'limited.near',
      identity.implicitAccountId,
      'poor.near',
      'zebra.near',
      ...Array.from({ length: 27 }, (_, index) => `missing${index}.near`),
      'rich.near',
      'overflow.near'
    ]),
    importedAccountIds: new Set(['poor.near', identity.implicitAccountId])
  })
  assert.equal(result.status, 'ready')
  if (result.status !== 'ready') return
  assert.deepEqual(
    result.rows.map(row => [row.kind, row.accountId, row.balanceYocto, row.imported]),
    [
      ['implicit', identity.implicitAccountId, '0', true],
      ['named', 'rich.near', '10', false],
      ['named', 'zebra.near', '10', false],
      ['named', 'poor.near', '1', true]
    ]
  )
  assert.equal(queried.includes('limited.near'), true)
  assert.equal(queried.includes('overflow.near'), false)

  const idle = { status: 'idle' }
  assert.equal(applyLedgerNearBoundResult(idle, result), idle)

  const pending = openLedgerNearBound(
    openLedgerNearBound(idle, selection(identity)),
    selection(identity, "m/44'/397'/2'/0'/0'")
  )
  assert.equal(pending.generation, 2)
  assert.equal(pending.load.status, 'pending')
  const stale = applyLedgerNearBoundResult(pending, { ...result, generation: 1 })
  assert.equal(stale, pending)
  assert.equal(stale.selection.derivationPath, "m/44'/397'/2'/0'/0'")

  const current = openLedgerNearBound(idle, selection(identity))
  const aborted = applyLedgerNearBoundResult(current, { status: 'aborted', generation: 1 })
  assert.equal(aborted, current)
  assert.equal(current.load.status, 'pending')

  const rows = ledgerNearBoundRows({
    implicitAccountId: 'implicit',
    implicitBalanceYocto: '3',
    delegated: [
      { accountId: 'rich.near', kind: 'named', balanceYocto: '5' },
      { accountId: 'old.near', kind: 'named', balanceYocto: '1' }
    ],
    importedAccountIds: new Set(['old.near'])
  })
  const ready = applyLedgerNearBoundResult(current, { status: 'ready', generation: 1, rows })
  assert.equal(ready.load.status, 'ready')
  assert.deepEqual(selectedLedgerNearBoundAccountIds(ready), ['implicit'])
  assert.equal(toggleLedgerNearBoundAccount(ready, 'old.near'), ready)
  assert.equal(toggleLedgerNearBoundAccount(ready, 'missing.near'), ready)
  const richOnly = toggleLedgerNearBoundAccount(
    toggleLedgerNearBoundAccount(ready, 'implicit'),
    'rich.near'
  )
  const both = toggleLedgerNearBoundAccount(richOnly, 'implicit')
  assert.deepEqual(selectedLedgerNearBoundAccountIds(both), ['implicit', 'rich.near'])
})

it('keeps at most two named account RPCs in flight', async () => {
  assert.equal(LEDGER_NEAR_BOUND_RPC_CONCURRENCY, 2)
  const identity = account(0xe1)
  const named = ['a.near', 'b.near', 'c.near']
  const waiters = []
  let active = 0
  let max = 0
  let namedStarts = 0
  const occupy = () => {
    namedStarts += 1
    active += 1
    max = Math.max(max, active)
    return new Promise(resolve => {
      waiters.push(() => {
        active -= 1
        resolve()
      })
    })
  }
  const rpc = {
    async getAccount(accountId) {
      if (accountId === identity.implicitAccountId) return null
      await occupy()
      return snapshot(accountId, '1')
    },
    async getAccessKey(accountId, publicKey) {
      await occupy()
      return {
        ...snapshot(accountId, '0'),
        publicKey,
        nonce: '1',
        permission: { kind: 'full-access' }
      }
    }
  }
  const pending = loadLedgerNearBoundAccounts({
    selection: selection(identity, "m/44'/397'/0'/0'/1'"),
    generation: 1,
    signal: new AbortController().signal,
    rpc,
    fetch: fastNear(identity.publicKey, [identity.implicitAccountId, ...named]),
    importedAccountIds: new Set()
  })
  for (let step = 0; step < 20 && namedStarts < 2; step += 1) await tick()
  assert.equal(namedStarts, 2)
  assert.equal(waiters.length, 2)
  assert.equal(max, 2)
  for (let step = 0; step < 40 && (namedStarts < 6 || waiters.length > 0); step += 1) {
    assert.ok(waiters.length <= 2)
    const release = waiters.shift()
    if (!release) {
      await tick()
      continue
    }
    release()
    await tick()
  }
  const result = await pending
  assert.equal(namedStarts, 6)
  assert.equal(max, 2)
  assert.equal(result.status, 'ready')
  if (result.status !== 'ready') return
  assert.deepEqual(
    result.rows.map(row => row.accountId),
    [identity.implicitAccountId, ...named]
  )
})

it('returns a selectable implicit account when FastNear fails', async () => {
  const identity = account(0xe3)
  let fetches = 0
  const rpc = {
    async getAccount(accountId) {
      if (accountId !== identity.implicitAccountId) throw new Error('named scan')
      return snapshot(accountId, '4')
    },
    async getAccessKey() {
      throw new Error('named scan')
    }
  }
  const failed = await loadLedgerNearBoundAccounts({
    selection: selection(identity),
    generation: 3,
    signal: new AbortController().signal,
    rpc,
    fetch: async () => {
      fetches += 1
      throw new Error('FastNear unavailable')
    },
    importedAccountIds: new Set()
  })
  assert.equal(fetches, 2)
  assert.equal(failed.status, 'failed')
  if (failed.status !== 'failed') return
  assert.equal(failed.message, 'Named and bound NEAR accounts are unavailable.')
  assert.deepEqual(failed.implicit, {
    accountId: identity.implicitAccountId,
    kind: 'implicit',
    balanceYocto: '4',
    imported: false
  })
  const opened = openLedgerNearBound({ status: 'idle' }, selection(identity))
  const applied = applyLedgerNearBoundResult(opened, { ...failed, generation: 1 })
  assert.deepEqual(selectedLedgerNearBoundAccountIds(applied), [identity.implicitAccountId])

  const controller = new AbortController()
  controller.abort()
  let abortedFetches = 0
  const aborted = await loadLedgerNearBoundAccounts({
    selection: selection(identity, "m/44'/397'/1'/0'/0'"),
    generation: 8,
    signal: controller.signal,
    rpc,
    fetch: async () => {
      abortedFetches += 1
      throw new Error('should not fetch')
    },
    importedAccountIds: new Set()
  })
  assert.deepEqual(aborted, { status: 'aborted', generation: 8 })
  assert.equal(abortedFetches, 0)
})

it('lists a Full Access bound implicit account and drops function-call or foreign 64-hex rows', async () => {
  const identity = account(0xe4)
  const bound = account(0xb1)
  const foreign = account(0xf1)
  const limited = account(0xc1)
  const queried = []
  const rpc = {
    async getAccount(accountId) {
      queried.push(accountId)
      if (accountId === identity.implicitAccountId) return snapshot(accountId, '3')
      if (accountId === bound.implicitAccountId) return snapshot(accountId, '8')
      if (accountId === 'rich.near') return snapshot(accountId, '5')
      if (accountId === limited.implicitAccountId) return snapshot(accountId, '9')
      if (accountId === foreign.implicitAccountId) return snapshot(accountId, '11')
      if (accountId === '0x' + 'ab'.repeat(20)) return snapshot(accountId, '1')
      return null
    },
    async getAccessKey(accountId, publicKey) {
      queried.push(`${accountId}:${publicKey}`)
      if (accountId === limited.implicitAccountId) {
        return {
          ...snapshot(accountId, '0'),
          publicKey,
          nonce: '1',
          permission: {
            kind: 'function-call',
            allowanceRaw: null,
            receiverId: 'app.near',
            methodNames: []
          }
        }
      }
      if (accountId === foreign.implicitAccountId) {
        return {
          ...snapshot(accountId, '0'),
          publicKey: foreign.publicKey,
          nonce: '1',
          permission: { kind: 'full-access' }
        }
      }
      return {
        ...snapshot(accountId, '0'),
        publicKey,
        nonce: '1',
        permission: { kind: 'full-access' }
      }
    }
  }
  const result = await loadLedgerNearBoundAccounts({
    selection: selection(identity),
    generation: 5,
    signal: new AbortController().signal,
    rpc,
    fetch: fastNear(identity.publicKey, [
      identity.implicitAccountId,
      bound.implicitAccountId,
      limited.implicitAccountId,
      foreign.implicitAccountId,
      'rich.near',
      '0x' + 'ab'.repeat(20)
    ]),
    importedAccountIds: new Set()
  })
  assert.equal(result.status, 'ready')
  if (result.status !== 'ready') return
  assert.deepEqual(
    result.rows.map(row => [row.kind, row.accountId, row.balanceYocto, row.imported]),
    [
      ['implicit', identity.implicitAccountId, '3', false],
      ['bound-implicit', bound.implicitAccountId, '8', false],
      ['named', 'rich.near', '5', false]
    ]
  )
  const opened = openLedgerNearBound({ status: 'idle' }, selection(identity))
  const ready = applyLedgerNearBoundResult(opened, { ...result, generation: 1 })
  assert.deepEqual(selectedLedgerNearBoundAccountIds(ready), [identity.implicitAccountId])
  const checked = toggleLedgerNearBoundAccount(ready, bound.implicitAccountId)
  assert.deepEqual(selectedLedgerNearBoundAccountIds(checked), [
    identity.implicitAccountId,
    bound.implicitAccountId
  ])

  await assertLedgerNearDelegatedFullAccess({
    publicKey: identity.publicKey,
    implicitAccountId: identity.implicitAccountId,
    accountIds: [identity.implicitAccountId, bound.implicitAccountId, 'rich.near'],
    rpc,
    signal: new AbortController().signal
  })
  await assert.rejects(
    () =>
      assertLedgerNearDelegatedFullAccess({
        publicKey: identity.publicKey,
        implicitAccountId: identity.implicitAccountId,
        accountIds: [limited.implicitAccountId],
        rpc,
        signal: new AbortController().signal
      }),
    /Ledger account changed/
  )
})

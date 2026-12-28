import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  pruneMempoolReceives,
  loadMempoolActivity,
  reconcileMempoolReceives
} from '../../../src/background/chains/zcash/zcash-mempool-activity.ts'
import { CREDENTIAL_SESSION_DESCRIPTOR_KEY } from '../../../src/core/wallet/credential-session-state.ts'
import { parseActivityReadModel } from '../../../src/core/activity/activity-read-model.ts'
import {
  createAssetRegistry,
  createInitialProductChainRegistry,
  getBundledEvmAssetDefinitions,
  parseChainId
} from '../../../src/core/chains/registry/index.ts'
import {
  parseTransactionEventId,
  parseTransactionId,
  parseTransactionSegmentId
} from '../../../src/core/transactions/domain/index.ts'
import { mergeTransactionsWithWasmHistory } from '../../../src/core/wallet/transparent-history.ts'
import { ActivityCoordinator } from '../../../src/services/activity/activity-coordinator.ts'
import { createEvmTransferGraph } from '../../../src/infrastructure/chains/evm/index.ts'
import { InMemoryTransactionRepository } from '../../../src/infrastructure/persistence/repositories/index.ts'
import { filterActivityItems } from '../../../src/services/activity/activity-list-model.ts'
import { selectActivityObservation } from '../../../src/services/activity/activity-observation.ts'
import { getActivityStatusPresentation } from '../../../src/services/activity/multichain-activity-presentation.ts'
import { resolveScopedZcashActivityTransaction } from '../../../src/services/activity/zcash-activity-detail.ts'

const chains = createInitialProductChainRegistry('mainnet')
const assets = createAssetRegistry(chains, getBundledEvmAssetDefinitions('mainnet'))
const scope = { keyDomainId: 'wallet:activity', accountId: 'account:activity' }
const pointer = {
  schemaVersion: 2,
  generationId: 'metadata:generation:activity',
  sourceFingerprint: 'a'.repeat(64),
  committedAt: 1_000
}
const snapshot = {
  manifest: {
    schemaVersion: 2,
    generationId: pointer.generationId,
    status: 'verified',
    sourceFingerprint: pointer.sourceFingerprint,
    createdAt: 1_000,
    verifiedAt: 1_000,
    entityCounts: { keyDomains: 1, accounts: 1, chainAccounts: 0, addresses: 0 },
    activeAccount: scope
  },
  keyDomains: [],
  accounts: [],
  chainAccounts: [],
  addresses: []
}

function storage(overrides = {}) {
  return {
    getActivePointer: async () => pointer,
    getSnapshot: async () => snapshot,
    ...overrides
  }
}

function zcashTransaction(overrides = {}) {
  return {
    id: 'zcash-v1:activity',
    txHash: 'abc123',
    status: 'success',
    type: 'receive',
    amount: '0.5',
    to: 'u1recipient',
    from: '',
    fromType: 'shielded',
    fee: '0',
    timestamp: 1_200,
    network: 'mainnet',
    ...overrides
  }
}

async function mempoolActivity(context, network = 'mainnet', addresses, siblingSends = []) {
  const previous = globalThis.chrome
  context.after(() => {
    globalThis.chrome = previous
  })
  const descriptor = {
    schemaVersion: 1,
    globalUnlockEpoch: 'global-unlock:1',
    offscreenInstanceId: 'offscreen:1',
    unlockedCredentials: [],
    startedAt: 1_000,
    lastUserActivityAt: 1_000
  }
  const session = { [CREDENTIAL_SESSION_DESCRIPTOR_KEY]: descriptor }
  const messages = []
  globalThis.chrome = {
    storage: {
      local: { get: async () => ({}) },
      onChanged: { addListener() {} },
      session: {
        get: async () => structuredClone(session),
        set: async values => Object.assign(session, structuredClone(values)),
        remove: async key => delete session[key]
      }
    },
    runtime: { sendMessage: async message => messages.push(message) }
  }
  const { acceptMempoolHits } =
    await import('../../../src/background/chains/zcash/zcash-mempool.ts')
  const history = []
  const local = addresses && {
    account: { id: scope.accountId, networkAddresses: { [network]: addresses } },
    siblingSends
  }
  const sources = {
    loadProvisionalItems: (...args) => loadMempoolActivity(network, ...args, local),
    storageRepository: storage(),
    transactionRepository: new InMemoryTransactionRepository(),
    loadZcashTransactions: async () => history
  }
  const subscription = { id: 'current', network, walletId: scope.keyDomainId }
  const target = {
    subscription,
    supportsBonsai: true,
    epoch: descriptor.globalUnlockEpoch,
    accounts: new Map([
      [7, scope.accountId],
      [8, 'other']
    ])
  }
  const hit = { accountIndex: 7, txid: 'a'.repeat(64), amountZatoshis: '1', expiryHeight: 120 }
  const receive = (
    entries = [hit],
    { isActive = () => true, source = target, id = subscription.id } = {}
  ) => acceptMempoolHits(source, { subscriptionId: id, entries }, 119, isActive)
  const scan = (height = hit.expiryHeight, bonsai = false) =>
    reconcileMempoolReceives({ ...subscription, accountId: scope.accountId }, history, {
      scan: { height, isActive: () => true, bonsai }
    })
  const coordinator = new ActivityCoordinator(sources)
  const read = async (options = {}) =>
    (await coordinator.readActive({ forDisplay: true, ...options })).items
  const credits = async options => (await read(options)).filter(item => item.kind === 'receive')
  return { descriptor, messages, history, sources, target, hit, read, receive, credits, scan }
}

async function receiptMonitor(context) {
  const activity = await mempoolActivity(context)
  globalThis.location = new URL('chrome-extension://test/index.html')
  context.after(() => delete globalThis.location)
  const { ZcashTxMonitor } =
    await import('../../../src/background/chains/zcash/zcash-tx-monitor.ts')
  const { useWalletStore } = await import('../../../src/store/wallet-store.ts')
  const { useAccountDataStore } = await import('../../../src/store/account-data-store.ts')
  const { network, walletId } = activity.target.subscription
  const { accountId } = scope
  const wallet = { id: walletId, accounts: [{ id: 'other' }, { id: accountId }] }
  const selection = {
    ...useWalletStore.getState(),
    currentAccountId: accountId,
    getCurrentWallet: () => wallet
  }
  context.mock.method(useWalletStore, 'getState', () => selection)
  const balance = {}
  const sync = {}
  const data = useAccountDataStore.getState()
  context.mock.method(data, 'getBalance', (chain, wallet, account) =>
    chain === network && wallet === walletId && account === accountId ? balance : null
  )
  context.mock.method(data, 'getSyncState', () => sync)
  context.mock.method(data, 'setSyncStateFor', (_network, _wallet, _account, patch) =>
    Object.assign(sync, patch)
  )
  const createMonitor = () => {
    const monitor = new ZcashTxMonitor()
    const observe = (transactions, id = accountId) =>
      monitor.observeReceives(
        { walletId, accountId: id, accountKey: `${network}_${walletId}_${id}` },
        transactions
      )
    for (const account of wallet.accounts) observe([], account.id)
    const active = (height, unlocked = true, now = Date.now()) =>
      monitor.hasActiveTransactions(network, walletId, height, now, unlocked)
    return { observe, active }
  }
  return { ...activity, createMonitor, selection, balance, sync }
}

async function repositoryWithEvmTransfer(transactionHash) {
  const repository = new InMemoryTransactionRepository()
  const graph = createEvmTransferGraph({
    prepared: {
      kind: 'native-transfer',
      chainId: parseChainId('eip155:1').id,
      addressIndex: 0,
      from: `0x${'1'.repeat(40)}`,
      assetId: 'eip155:1/slip44:60',
      recipient: `0x${'2'.repeat(40)}`,
      amountRaw: '1000000000000000000',
      observedBlockNumber: '100',
      transaction: {
        type: 'eip1559',
        chainId: '1',
        nonce: '1',
        maxFeePerGas: '5000000000',
        maxPriorityFeePerGas: '1000000000',
        gasLimit: '21000',
        to: `0x${'2'.repeat(40)}`,
        value: '1000000000000000000',
        input: '0x',
        accessList: []
      },
      createdAt: 1_100
    },
    scope,
    transactionId: parseTransactionId('transaction:evm:activity'),
    segmentId: parseTransactionSegmentId('segment:evm:activity'),
    assets
  })
  await repository.create(graph)
  if (transactionHash) {
    const result = await repository.applySegmentEvent({
      scope,
      transactionId: graph.root.id,
      segmentId: graph.segments[0].id,
      event: {
        id: parseTransactionEventId('event:evm:activity-broadcast'),
        status: 'broadcast',
        cause: 'progress',
        observedAt: 1_150,
        evidence: { transactionHash }
      },
      expectedRootRevision: 0,
      expectedSegmentRevision: 0
    })
    expect(result.status).toBe('applied')
  }
  return repository
}

function rpcActivity(transactionHash, overrides = {}) {
  return {
    id: `rpc:evm:${transactionHash}:native`,
    source: 'rpc',
    scope,
    kind: 'transfer',
    status: 'final',
    snapshot: {
      schemaVersion: 1,
      direction: 'outgoing',
      primaryAmount: { assetId: 'eip155:1/slip44:60', amountRaw: '42' },
      sender: { chainId: 'eip155:1', address: `0x${'3'.repeat(40)}` },
      recipient: { chainId: 'eip155:1', address: `0x${'1'.repeat(40)}` }
    },
    segments: [
      {
        id: `rpc:evm:${transactionHash}:origin`,
        role: 'origin',
        target: { kind: 'onchain', chainId: 'eip155:1' },
        status: 'final',
        evidence: { transactionHash, blockHash: `0x${'b'.repeat(64)}`, blockHeight: 100 }
      }
    ],
    completeness: 'complete',
    createdAt: 1_300,
    updatedAt: 1_300,
    ...overrides
  }
}

test.describe('Activity coordinator', () => {
  test('isolates concurrent shielded receipts by account, network and unlock session', async context => {
    const { hit, read, messages, descriptor, history, target, receive } =
      await mempoolActivity(context)
    context.mock.timers.enable({ apis: ['Date'], now: 1_500 })
    const earlier = receive([{ ...hit, txid: 'b'.repeat(64), amountZatoshis: '100000001' }])
    context.mock.timers.tick(100)
    await Promise.all([
      earlier,
      receive([
        { ...hit, txid: hit.txid.toUpperCase() },
        { ...hit, accountIndex: 8, txid: 'd'.repeat(64) },
        { ...hit, accountIndex: 9, txid: 'f'.repeat(64) },
        { ...hit, amountZatoshis: '-1', txid: 'c'.repeat(64) },
        { ...hit, expiryHeight: 119, txid: 'e'.repeat(64) }
      ]),
      receive()
    ])
    expect(messages).toEqual([{ type: 'TRANSACTION_UPDATED' }, { type: 'TRANSACTION_UPDATED' }])
    for (const [change, hash] of [
      [{ walletId: 'other' }, 'c'],
      [{ network: 'testnet' }, 'e']
    ]) {
      const other = { ...target, subscription: { ...target.subscription, ...change } }
      const entries = [{ ...hit, txid: hash.repeat(64) }]
      await receive(entries, { source: other })
    }
    const items = await read({ includeSupplemental: false })
    const parsed = parseActivityReadModel({ scope, items, partialItemCount: 0 })
    expect(getActivityStatusPresentation(parsed.items[0]).label).toBe('Pending')
    expect(items).toMatchObject([
      {
        id: `wasm_${hit.txid}`,
        kind: 'receive',
        source: 'zcash-v1',
        status: 'broadcast',
        segments: [{ evidence: { transactionHash: hit.txid } }],
        assetDomains: ['shield'],
        createdAt: 1_600,
        snapshot: { direction: 'incoming', primaryAmount: { amountRaw: '1' } }
      },
      { createdAt: 1_500, snapshot: { primaryAmount: { amountRaw: '100000001' } } }
    ])
    context.mock.timers.tick(100)
    await receive()
    expect(await read()).toEqual(items)
    expect(
      filterActivityItems({
        items,
        selectedChainIds: [items[1].segments[0].target.chainId],
        domain: 'shield',
        status: 'pending'
      })
    ).toEqual(items)
    expect(await read({ forDisplay: false })).toEqual([])
    expect(await read({ accountMode: 'private' })).toEqual([])
    expect(history).toEqual([])
    descriptor.globalUnlockEpoch = 'global-unlock:2'
    await receive()
    expect(await read()).toEqual([])
    descriptor.globalUnlockEpoch = 'global-unlock:1'
    await pruneMempoolReceives(() => false)
    await receive([hit], { isActive: () => false })
    await receive([hit], { id: 'old' })
    expect(await read()).toEqual([])
  })

  test('bounds unmined acceleration and keeps scanning through receipt settlement', async context => {
    const { hit, history, read, receive, scan, createMonitor, selection, balance } =
      await receiptMonitor(context)
    context.mock.timers.enable({ apis: ['Date'], now: 1_500 })
    const { active, observe } = createMonitor()
    await receive()
    expect(await active(119)).toBe(true)
    expect(await active(119, false)).toBe(false)
    context.mock.timers.tick(600_000)
    await receive()
    expect(await active(119)).toBe(false)
    expect((await read())[0].provisional).toBe(true)
    history.push(
      zcashTransaction({
        id: `wasm_${hit.txid}`,
        txHash: hit.txid,
        blockHeight: 120,
        status: 'confirming',
        confirmations: 1
      })
    )
    observe(history)
    expect((await read())[0].provisional).toBeFalsy()
    expect(await active(121, false)).toBe(true)
    expect(await active(122, false)).toBe(false)
    balance.bonsaiAccount = { pendingZats: '5' }
    expect(await active(122)).toBe(true)
    expect(await active(122, false)).toBe(false)
    selection.currentAccountId = 'other'
    expect(await active(122)).toBe(false)
    selection.currentAccountId = scope.accountId
    balance.bonsaiAccount.pendingZats = '0'
    expect(await active(123)).toBe(false)
    await receive([{ ...hit, txid: 'b'.repeat(64), expiryHeight: 124 }])
    expect(await active(123)).toBe(true)
    await scan(124)
    expect(await active(124)).toBe(false)
  })

  test('keeps Legacy receipts active through balance refresh and bounds missing-height recovery across restarts', async context => {
    const { createMonitor, sync, balance } = await receiptMonitor(context)
    const active = (height, now, blockHeight, unlocked = true) => {
      const monitor = createMonitor()
      monitor.observe([
        zcashTransaction({ fromType: 'transparent', confirmations: 8, blockHeight })
      ])
      return monitor.active(height, unlocked, now)
    }
    sync.balanceHeight = 101
    expect(await active(102, 1000, 100)).toBe(true)
    sync.balanceHeight = 102
    balance.pending = { transparent: '0.005428' }
    expect(await active(102, 2000, 100)).toBe(true)
    balance.pending.transparent = '0'
    expect(await active(102, 3000, 100)).toBe(false)
    balance.pending.transparent = '0.005428'
    expect(await active(102, 4000, undefined, false)).toBe(false)
    expect(await active(102, 4000)).toBe(true)
    expect(await active(104, 603999)).toBe(true)
    expect(await active(104, 604000)).toBe(false)
    expect(await active(104, 605000, 104)).toBe(true)
  })

  test('keeps EVM confirmation evidence and new shielded receipts in a full history window', async context => {
    const { hit, read, history, sources, receive } = await mempoolActivity(context)
    const localHash = `0x${'f'.repeat(64)}`
    sources.transactionRepository = await repositoryWithEvmTransfer(localHash)
    for (let index = 0; index < 200; index++) {
      const txHash = index.toString(16).padStart(64, '0')
      history.push(zcashTransaction({ id: `wasm_${txHash}`, txHash }))
    }
    sources.loadSupplementalItems = async () => [
      ...Array.from({ length: 9_999 }, (_, index) =>
        rpcActivity(`0x${index.toString(16).padStart(64, '0')}`, { createdAt: 1_000 })
      ),
      rpcActivity(localHash, { createdAt: 900 })
    ]
    await receive()
    const items = await read({ chainIds: ['eip155:1'] })
    expect(items[0]).toMatchObject({ id: `wasm_${hit.txid}`, provisional: true })
    expect(items.find(item => item.source === 'wallet-v2')).toMatchObject({ status: 'final' })
    expect(items).toHaveLength(2_000)
  })

  test('settles Bonsai outputs individually and cancels only on a Bonsai expiry scan', async context => {
    const { hit, read, history, target, receive, scan } = await mempoolActivity(context, 'testnet')
    const outputs = [0, 1].map(outputIndex => ({
      ...hit,
      bonsaiAddress: `utest1receiver${outputIndex}`,
      outputIndex
    }))
    await receive(outputs, { source: { ...target, supportsBonsai: false } })
    expect(await read()).toEqual([])
    await receive([hit, ...outputs, ...outputs])
    expect(await read()).toHaveLength(3)
    history.push(zcashTransaction({ network: 'testnet', txHash: hit.txid, id: `wasm_${hit.txid}` }))
    await scan(121)
    const pending = (await read()).filter(item => item.provisional)
    expect(pending.map(item => item.id).sort()).toEqual(
      [0, 1].map(index => `wasm_bonsai_${hit.txid}:output:${index}`)
    )
    expect(
      pending.every(item => item.assetDomains[0] === 'public' && item.status === 'broadcast')
    ).toBe(true)
    for (const [index, item] of pending.entries()) {
      history.push(
        zcashTransaction({
          network: 'testnet',
          txHash: hit.txid,
          id: item.id,
          fromType: 'bonsai',
          to: item.snapshot.recipient.address
        })
      )
      expect((await read()).filter(row => row.provisional).map(row => row.id)).toEqual(
        pending.slice(index + 1).map(row => row.id)
      )
    }
    await receive([...outputs, { ...hit, txid: 'c'.repeat(64), bonsaiAddress: 'utest1receiver0' }])
    expect((await read()).filter(item => item.provisional)).toHaveLength(1)
    await scan(121, true)
    expect((await read()).filter(item => item.provisional)).toMatchObject([
      { status: 'failed', failureCode: 'cancelled' }
    ])
  })

  test('credits only the broadcast recipient, then defers to its own pool history', async context => {
    const network = 'testnet'
    const addresses = { shielded: 'utest1shield', bonsai: 'utest1pq' }
    const siblingSends = []
    const { hit, read, history, receive, credits } = await mempoolActivity(
      context,
      network,
      addresses,
      siblingSends
    )
    const send = zcashTransaction({
      id: 'local:send',
      network,
      txHash: hit.txid,
      type: 'send',
      status: 'pending',
      to: addresses.bonsai
    })
    history.push(send)
    await receive([hit, { ...hit, bonsaiAddress: addresses.bonsai }])
    expect(await credits()).toMatchObject([
      {
        id: `wasm_bonsai_${hit.txid}`,
        provisional: true,
        status: 'broadcast',
        assetDomains: ['public'],
        snapshot: { primaryAmount: { amountRaw: '50000000' } }
      }
    ])
    send.status = 'confirming'
    send.confirmations = 0
    expect(await credits()).toMatchObject([{ status: 'broadcast' }])
    send.confirmations = 2
    expect((await read()).map(item => getActivityStatusPresentation(item).label)).toEqual([
      'Confirming',
      'Confirming'
    ])
    send.requiredConfirmations = 3
    const { items } = parseActivityReadModel({ scope, items: await read(), partialItemCount: 0 })
    expect(items.map(item => getActivityStatusPresentation(item).label)).toEqual([
      'Confirming · 2/3',
      'Confirming · 2/3'
    ])
    expect(items.find(item => item.kind === 'receive')?.provisional).toBe(true)
    expect(await read({ forDisplay: false })).toHaveLength(1)
    history.push(
      zcashTransaction({
        network,
        txHash: hit.txid,
        id: `wasm_bonsai_${hit.txid}`,
        fromType: 'bonsai',
        to: addresses.bonsai
      })
    )
    expect(await credits()).toMatchObject([{ status: 'final' }])
    history.length = 0
    siblingSends.push({ ...send, to: addresses.shielded, status: 'pending' })
    expect(await credits()).toMatchObject([
      { provisional: true, status: 'broadcast', assetDomains: ['shield'] }
    ])
    siblingSends[0].status = 'confirming'
    await receive()
    expect(await credits()).toMatchObject([
      { provisional: true, status: 'confirming', assetDomains: ['shield'] }
    ])
    siblingSends.length = 0
    expect(await credits()).toMatchObject([{ id: `wasm_${hit.txid}`, status: 'broadcast' }])
    history.push(
      { ...send, submissionUnknown: true },
      { ...send, id: 'other', to: 'utest1external' }
    )
    expect(await credits()).toEqual([])
  })

  test('defers to formal Zcash history and suppresses change from multistep sends', async context => {
    const { hit, read, history, receive } = await mempoolActivity(context)
    const change = 'b'.repeat(64)
    const add = () => receive([hit, { ...hit, txid: change }])
    await add()
    const pending = (await read()).find(item => item.id === `wasm_${hit.txid}`)
    history.push(
      zcashTransaction({
        id: `wasm_${hit.txid}`,
        txHash: hit.txid,
        confirmations: 10,
        timestamp: 1_200
      }),
      zcashTransaction({
        id: 'local:send',
        type: 'send',
        chainHashes: [{ chain: 'zcash', hash: change.toUpperCase() }]
      })
    )
    const formal = await read({ forDisplay: false })
    const confirmed = formal.find(item => item.id === pending.id)
    expect(selectActivityObservation(pending, confirmed)).toBe(confirmed)
    expect(selectActivityObservation(confirmed, pending)).toBe(confirmed)
    expect(await read()).toEqual(formal)
    await add()
    expect(await read()).toEqual(formal)
    history.length = 0
    expect(await read()).toEqual([])
  })

  test('rejects stale writes and retains expired receipts as cancelled during a slow refresh', async context => {
    const { hit, read, sources, messages, receive, scan } = await mempoolActivity(context)
    let active = true
    const session = chrome.storage.session
    const save = session.set
    session.set = async values => {
      await save(values)
      active = false
    }
    await receive([hit], { isActive: () => active })
    expect(await read()).toEqual([])
    expect(messages).toEqual([])
    session.set = save
    const unbounded = { ...hit, txid: 'c'.repeat(64), expiryHeight: undefined }
    await receive([hit, unbounded])
    sources.loadSupplementalItems = () => scan()
    const { items } = parseActivityReadModel({ scope, items: await read(), partialItemCount: 0 })
    const cancelled = items.find(item => item.id === `wasm_${hit.txid}`)
    expect(getActivityStatusPresentation(cancelled).label).toBe('Cancelled')
    expect(items.find(item => item.id === `wasm_${unbounded.txid}`).status).toBe('broadcast')
    await receive()
    expect(await read()).toEqual(items)
    expect(messages).toEqual([{ type: 'TRANSACTION_UPDATED' }, { type: 'TRANSACTION_UPDATED' }])
    await pruneMempoolReceives(() => false)
    expect(await read({ includeSupplemental: false })).toEqual([])
  })

  test('reads the active Account partition and combines Zcash V1 with non-Zcash V2', async () => {
    const loadedScopes = []
    const coordinator = new ActivityCoordinator({
      storageRepository: storage(),
      transactionRepository: await repositoryWithEvmTransfer(),
      loadZcashTransactions: async activeScope => {
        loadedScopes.push(activeScope)
        return [zcashTransaction()]
      }
    })

    await expect(coordinator.readActive()).resolves.toMatchObject({
      scope,
      items: [
        { id: 'zcash-v1:activity', source: 'zcash-v1' },
        { id: 'transaction:evm:activity', source: 'wallet-v2' }
      ]
    })
    expect(loadedScopes).toEqual([scope])
  })

  test('keeps readable history and recovers legacy amounts alongside invalid records', async () => {
    const legacy = zcashTransaction({
      id: 'zcash-v1:legacy',
      txHash: 'legacy',
      amount: '1e-8',
      memo: 'Fixture memo'
    })
    const transactions = [
      null,
      zcashTransaction({ id: 'zcash-v1:invalid', txHash: 'invalid', timestamp: -1 }),
      legacy,
      zcashTransaction()
    ]
    const coordinator = new ActivityCoordinator({
      storageRepository: storage(),
      transactionRepository: new InMemoryTransactionRepository(),
      loadZcashTransactions: async () => transactions
    })

    const model = await coordinator.readActive({ includeSupplemental: false, forDisplay: true })
    expect(model).toMatchObject({
      scope,
      items: [
        { id: 'zcash-v1:activity', snapshot: { primaryAmount: { amountRaw: '50000000' } } },
        { id: 'zcash-v1:legacy', snapshot: { primaryAmount: { amountRaw: '1' } } }
      ]
    })
    expect(
      resolveScopedZcashActivityTransaction(model.items[1], transactions, {
        walletId: scope.keyDomainId,
        accountId: scope.accountId,
        network: 'mainnet'
      })?.memo
    ).toBe(legacy.memo)
  })

  test('tracks external ZEC credits to ten in Activity without delaying settlement or self-transfers', async () => {
    const credit = zcashTransaction({ confirmations: 3, requiredConfirmations: 3 })
    const transactions = [credit]
    const coordinator = new ActivityCoordinator({
      storageRepository: storage(),
      transactionRepository: new InMemoryTransactionRepository(),
      loadZcashTransactions: async () => transactions
    })
    const display = async () => (await coordinator.readActive({ forDisplay: true })).items
    expect(getActivityStatusPresentation((await display())[0]).label).toBe('Confirming · 3/10')
    expect((await coordinator.readActive()).items[0].status).toBe('final')
    transactions.push({ ...credit, type: 'send', id: 'tx_send' })
    expect((await display()).map(item => item.status)).toEqual(['final', 'final'])
    transactions.pop()
    credit.confirmations = 10
    expect((await display())[0].status).toBe('final')
  })

  test('projects confirmed Zcash destination receipts into the matching transfer only', async () => {
    const destinationHash = 'b'.repeat(64)
    const destinationAsset = 'bip122:00040fe8ec8471911baa1db1266ea15d/slip44:133'
    const transfer = zcashTransaction({
      id: 'zcash-v1:private-transfer',
      txHash: 'a'.repeat(64),
      destinationTxHash: destinationHash,
      type: 'swap',
      amount: '0.0017',
      fromType: 'transparent',
      timestamp: 1_100,
      quoteBinding: {
        provider: 'rhea-cross-chain-dex',
        userAction: 'transfer',
        destinationAsset: 'nep141:zec.omft.near',
        expectedAmountOut: '137600',
        recipient: 't1owned'
      }
    })
    const receive = zcashTransaction({
      id: 'zcash-v1:destination-receive',
      txHash: destinationHash,
      type: 'receive',
      status: 'confirming',
      confirmations: 1,
      requiredConfirmations: 10,
      amount: '0.0014466',
      to: 't1owned',
      fromType: 'transparent',
      timestamp: 1_200
    })
    const read = async (receipts, source = transfer) => {
      const coordinator = new ActivityCoordinator({
        storageRepository: storage(),
        transactionRepository: new InMemoryTransactionRepository(),
        loadZcashTransactions: async () => [source, ...receipts]
      })
      return coordinator.readActive()
    }
    const settled = await read([receive])
    const item = settled.items.find(activity => activity.id === transfer.id)
    expect(settled.items.map(activity => activity.id)).toEqual([receive.id, transfer.id])
    expect(item.snapshot.counterAmount).toEqual({ assetId: destinationAsset, amountRaw: '137600' })
    expect(
      item.segments.find(segment => segment.role === 'destination')?.evidence?.settledAmount
    ).toEqual({ assetId: destinationAsset, amountRaw: '144660' })

    for (const mismatched of [
      { ...receive, confirmations: 0, status: 'pending' },
      { ...receive, network: 'testnet' },
      { ...receive, txHash: 'c'.repeat(64) },
      { ...receive, to: 't1other' }
    ]) {
      const result = await read([mismatched])
      expect(
        result.items
          .find(activity => activity.id === transfer.id)
          ?.segments.find(segment => segment.role === 'destination')?.evidence?.settledAmount
      ).toBeUndefined()
    }
    const noRecipient = await read([receive], {
      ...transfer,
      quoteBinding: { ...transfer.quoteBinding, recipient: undefined }
    })
    expect(
      noRecipient.items
        .find(activity => activity.id === transfer.id)
        ?.segments.find(segment => segment.role === 'destination')?.evidence?.settledAmount
    ).toBeUndefined()
    const otherRecipient = { ...receive, id: 'zcash-v1:other-receive', to: 't1other' }
    const sameHash = await read([receive, otherRecipient])
    expect(
      sameHash.items
        .find(activity => activity.id === transfer.id)
        ?.segments.find(segment => segment.role === 'destination')?.evidence?.settledAmount
    ).toEqual({ assetId: destinationAsset, amountRaw: '144660' })
  })

  test('replaces the display-only Shield estimate with the observed credit', async context => {
    const { hit, history, credits } = await mempoolActivity(context, 'mainnet', {
      shielded: 'u1recipient'
    })
    const shield = zcashTransaction({
      id: 'tx_shield',
      txHash: hit.txid,
      type: 'shield',
      status: 'pending',
      fromType: 'transparent',
      fee: '0.01'
    })
    history.push(shield)
    expect(await credits({ forDisplay: false })).toEqual([])
    expect(await credits()).toMatchObject([
      { provisional: true, snapshot: { primaryAmount: { amountRaw: '49000000' } } }
    ])
    const observed = {
      ...shield,
      id: `wasm_${shield.txHash}`,
      status: 'confirming',
      confirmations: 1,
      amount: '0.48'
    }
    const { transactions } = mergeTransactionsWithWasmHistory(history, [observed], [])
    history.splice(0, history.length, ...transactions)
    const settled = await credits({ forDisplay: false })
    expect(await credits()).toEqual(settled)
    expect(settled).toMatchObject([
      {
        id: `receive:${shield.id}`,
        status: 'confirming',
        assetDomains: ['shield'],
        snapshot: { primaryAmount: { amountRaw: '48000000' } }
      }
    ])
  })

  test('uses the observed transparent credit for Unshield when present and the settled fallback otherwise', async context => {
    const { hit, history, credits } = await mempoolActivity(context, 'mainnet', {
      transparent: 't1recipient'
    })
    const unshield = zcashTransaction({
      id: 'tx_unshield',
      txHash: hit.txid,
      to: 't1recipient',
      type: 'unshield',
      settledSelfTransferAmount: '0.49',
      confirmations: 4
    })
    const receipt = zcashTransaction({
      id: `rpc_treceive_${unshield.txHash}`,
      txHash: unshield.txHash,
      type: 'receive',
      to: unshield.to,
      fromType: 'transparent',
      amount: '4.9e-1',
      confirmations: 5,
      timestamp: unshield.timestamp - 1
    })
    history.push(unshield, receipt)
    expect(await credits({ forDisplay: false })).toMatchObject([
      { id: receipt.id, assetDomains: ['public'] }
    ])
    history.pop()
    expect(await credits({ forDisplay: false })).toMatchObject([
      { id: `receive:${unshield.id}`, assetDomains: ['public'] }
    ])
  })

  test('returns null without an active generation or Account', async () => {
    const repository = await repositoryWithEvmTransfer()
    const noPointer = new ActivityCoordinator({
      storageRepository: storage({ getActivePointer: async () => null }),
      transactionRepository: repository,
      loadZcashTransactions: async () => []
    })
    await expect(noPointer.readActive()).resolves.toBeNull()

    const noAccount = new ActivityCoordinator({
      storageRepository: storage({
        getSnapshot: async () => ({
          ...snapshot,
          manifest: { ...snapshot.manifest, activeAccount: undefined }
        })
      }),
      transactionRepository: repository,
      loadZcashTransactions: async () => []
    })
    await expect(noAccount.readActive()).resolves.toBeNull()
  })

  test('adds external chain history and keeps the local transaction for a duplicate hash', async () => {
    const localHash = `0x${'a'.repeat(64)}`
    const remoteOnlyHash = `0x${'c'.repeat(64)}`
    const loadedRequests = []
    const coordinator = new ActivityCoordinator({
      storageRepository: storage(),
      transactionRepository: await repositoryWithEvmTransfer(localHash),
      loadZcashTransactions: async () => [],
      loadSupplementalItems: async (activeScope, accountMode, chainIds) => {
        loadedRequests.push({ activeScope, accountMode, chainIds })
        return [
          rpcActivity(localHash, { updatedAt: 9_000 }),
          rpcActivity(remoteOnlyHash, { createdAt: 1_400, updatedAt: 1_400 })
        ]
      }
    })

    const result = await coordinator.readActive({ chainIds: ['eip155:1'] })
    expect(loadedRequests).toEqual([
      { activeScope: scope, accountMode: 'main', chainIds: ['eip155:1'] }
    ])
    expect(result.items).toEqual([
      expect.objectContaining({ id: `rpc:evm:${remoteOnlyHash}:native`, source: 'rpc' }),
      expect.objectContaining({
        id: 'transaction:evm:activity',
        source: 'wallet-v2',
        status: 'final',
        segments: [
          expect.objectContaining({
            status: 'final',
            evidence: expect.objectContaining({ transactionHash: localHash, blockHeight: 100 })
          })
        ]
      })
    ])
    expect(result.items).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: `rpc:evm:${localHash}:native` })])
    )
  })

  test('returns cached supplemental Activity without waiting for a remote refresh', async () => {
    let supplementalReads = 0
    let cachedSupplementalReads = 0
    const cachedHash = `0x${'d'.repeat(64)}`
    const coordinator = new ActivityCoordinator({
      storageRepository: storage(),
      transactionRepository: await repositoryWithEvmTransfer(),
      loadZcashTransactions: async () => [zcashTransaction()],
      loadSupplementalItems: async () => {
        supplementalReads += 1
        return []
      },
      loadCachedSupplementalItems: async () => {
        cachedSupplementalReads += 1
        return [rpcActivity(cachedHash)]
      }
    })

    const result = await coordinator.readActive({ includeSupplemental: false })
    expect(supplementalReads).toBe(0)
    expect(cachedSupplementalReads).toBe(1)
    expect(result.items).toEqual([
      expect.objectContaining({ id: `rpc:evm:${cachedHash}:native`, source: 'rpc' }),
      expect.objectContaining({ id: 'zcash-v1:activity', source: 'zcash-v1' }),
      expect.objectContaining({ id: 'transaction:evm:activity', source: 'wallet-v2' })
    ])
  })

  test('fails closed when the active pointer and snapshot do not match', async () => {
    const coordinator = new ActivityCoordinator({
      storageRepository: storage({
        getSnapshot: async () => ({
          ...snapshot,
          manifest: { ...snapshot.manifest, sourceFingerprint: 'b'.repeat(64) }
        })
      }),
      transactionRepository: await repositoryWithEvmTransfer(),
      loadZcashTransactions: async () => []
    })

    await expect(coordinator.readActive()).rejects.toThrow(/does not match/)
  })

  test('retains local transactions and cached history when supplemental refresh throws', async () => {
    const cachedHash = `0x${'d'.repeat(64)}`
    const coordinator = new ActivityCoordinator({
      storageRepository: storage(),
      transactionRepository: await repositoryWithEvmTransfer(),
      loadZcashTransactions: async () => [zcashTransaction()],
      loadSupplementalItems: async () => {
        throw new Error('History source unavailable')
      },
      loadCachedSupplementalItems: async () => [rpcActivity(cachedHash)]
    })

    const result = await coordinator.readActive()
    expect(result.items.map(item => item.id)).toEqual([
      `rpc:evm:${cachedHash}:native`,
      'zcash-v1:activity',
      'transaction:evm:activity'
    ])
    await expect(coordinator.readActive({ historyPageCount: 2 })).rejects.toThrow(
      'History source unavailable'
    )
  })

  test('retains local transactions when refresh, cache, and private address derivation fail', async () => {
    const coordinator = new ActivityCoordinator({
      storageRepository: storage(),
      transactionRepository: await repositoryWithEvmTransfer(),
      loadZcashTransactions: async () => [zcashTransaction()],
      loadSupplementalItems: async () => {
        throw new Error('History source unavailable')
      },
      loadCachedSupplementalItems: async () => {
        throw new Error('History cache unavailable')
      },
      loadPrivateExecutionAddresses: async () => {
        throw new Error('Signer unavailable')
      }
    })

    for (const includeSupplemental of [true, false]) {
      const result = await coordinator.readActive({ includeSupplemental })
      expect(result.items.map(item => item.id)).toEqual([
        'zcash-v1:activity',
        'transaction:evm:activity'
      ])
    }
  })

  test('does not hide authoritative transaction storage or account filtering failures', async () => {
    const coordinator = new ActivityCoordinator({
      storageRepository: storage(),
      transactionRepository: {
        list: async () => {
          throw new Error('Local transaction storage unavailable')
        }
      },
      loadZcashTransactions: async () => []
    })
    await expect(coordinator.readActive()).rejects.toThrow('Local transaction storage unavailable')

    const filtered = new ActivityCoordinator({
      storageRepository: storage(),
      transactionRepository: await repositoryWithEvmTransfer(),
      loadZcashTransactions: async () => [],
      filterLocalGraphs: async () => {
        throw new Error('Account filter unavailable')
      }
    })
    await expect(filtered.readActive()).rejects.toThrow('Account filter unavailable')
  })
})

import assert from 'node:assert/strict'
import { it } from 'node:test'
import { privateKeyToAccount } from 'viem/accounts'
import {
  createRheaSwapSignedOrderGraph,
  parseTransactionId,
  parseTransactionSegmentId
} from '../../../src/core/transactions/domain/index.ts'
import { IndexedDbTransactionRepository } from '../../../src/infrastructure/persistence/repositories/indexed-db-transaction-repository.ts'
import { createStoredTransactionGraphRecord } from '../../../src/infrastructure/persistence/repositories/indexed-db-transaction-database.ts'
import {
  RHEA_SWAP_TRANSACTION_MONITOR_ALARM,
  RheaSwapTransactionMonitor,
  recoverSignedRheaSwapsAndPoll
} from '../../../src/background/swap/rhea/rhea-swap-transaction-monitor.ts'
import { ChromeRheaSwapQuoteStore } from '../../../src/background/swap/rhea/rhea-swap.ts'
import {
  ChromeSessionRheaSwapPendingStore,
  omniReceiptStore
} from '../../../src/background/swap/rhea/rhea-swap-pending-store.ts'
import { resolveOmniAccount } from '../../../src/services/swap/omni-trade/account.ts'
import { RHEA_MCA_MANAGER } from '../../../src/config/intents.ts'
import { prepareRheaSwapZcashDestinationCatchUp } from '../../../src/background/swap/rhea/rhea-swap-zcash-sync.ts'
import { getZcashChainId } from '../../../src/core/chains/registry/index.ts'
import { normalizeOrderStatus } from '../../../src/services/clients/crosschain-dex/protocol.ts'
import { parseOmniAccountResult } from '../../../src/services/swap/rhea/rhea-swap-runtime.ts'
import { parseConfidentialOneClickStatus } from '../../../src/services/clients/near-intents/confidential/funding-api.ts'
import { resolveRheaSwapCanonicalAssetId } from '../../../src/core/transactions/rhea-swap-asset-identity.ts'
import { parseOmniAccountAction } from '../../../src/core/swap/rhea-swap-request.ts'
import {
  getRheaSwapQuoteDeadline,
  assertRheaSwapSubmissionDeadline,
  isRheaSwapQuoteFresh
} from '../../../src/core/transactions/rhea-swap-quote-validity.ts'
import { resolveRheaSwapDestinationIdentity } from '../../../src/services/swap/quote-deposit-transfer-client.ts'
import { MemoryRheaSwapQuoteSessionStore } from '../../helpers/rhea-quote-sessions.ts'
import { RheaSwapSessionCoordinator } from '../../../src/background/swap/rhea/rhea-swap-session-coordinator.ts'

const protocolUsdc = 'nep141:arb-0xaf88d065e77c8cc2239327c5edb3a432268e5831.omft.near'
const canonicalUsdc = 'eip155:42161/erc20:0xaf88d065e77c8cc2239327c5edb3a432268e5831'
const scope = {
  accountKey: 'mainnet_wallet:monitor_account:monitor',
  walletId: 'wallet:monitor',
  accountId: 'account:monitor'
}

function storage(area = 'local') {
  const values = new Map()
  globalThis.chrome = {
    storage: {
      [area]: {
        async get(key) {
          if (key === null) return Object.fromEntries(values)
          return { [key]: values.get(key) }
        },
        async set(updates) {
          for (const [key, value] of Object.entries(updates)) values.set(key, value)
        },
        async remove(keys) {
          for (const key of Array.isArray(keys) ? keys : [keys]) values.delete(key)
        }
      }
    },
    alarms: {
      async create() {},
      async clear() {}
    }
  }
  return values
}

for (const [operation, fromChain] of [
  ['create', 'solana'],
  ['create', '56'],
  ['upgrade', 'solana']
]) {
  it(`does not repeat an MCA ${operation} from ${fromChain} after submission loses its response`, async test => {
    const values = storage()
    for (const key of ['__RHEA_SEND_ACCESS_TOKEN__', '__RHEA_SWAP_ACCESS_TOKEN__']) {
      const original = Object.getOwnPropertyDescriptor(globalThis, key)
      globalThis[key] = 'offline'
      test.after(() => {
        if (original) Object.defineProperty(globalThis, key, original)
        else delete globalThis[key]
      })
    }
    const account = `wallet.${RHEA_MCA_MANAGER}`
    const evm = fromChain === '56' ? privateKeyToAccount(`0x${'11'.repeat(32)}`) : null
    const depositAddress = evm
      ? `0x${'12'.repeat(20)}`
      : 'So11111111111111111111111111111111111111112'
    const ethUsdt = '0xdac17f958d2ee523a2206206994597c13d831ec7'
    let paid
    let settlement
    let bound = operation === 'upgrade'
    let current = false
    let signatures = 0
    let submissions = 0
    let marker
    async function loseResponse() {
      submissions++
      marker = [...values.values()][0]
      throw new Error('Timeout after broadcast')
    }
    const context = {
      quoteHandle: 'rhea-quote:setup',
      unlockEpoch: 'active',
      walletId: 'wallet:omni',
      accountId: 'account:omni',
      fromChain,
      sender: evm?.address.toLowerCase() ?? '11111111111111111111111111111111',
      rpcUrl: 'https://near.test',
      assertActive: async () => {},
      async payment(chainId) {
        if (evm && !['eip155:56', 'eip155:1'].includes(chainId)) throw new Error('Disabled network')
        return {
          assertActive: async () => {},
          balance: async address => (!evm || address === ethUsdt ? '5000000' : '0'),
          async fund({ tokenAddress, beforeBroadcast }) {
            paid = { chainId, tokenAddress }
            await beforeBroadcast()
            return loseResponse()
          }
        }
      },
      async signMessage(message) {
        signatures++
        return evm ? evm.signMessage({ message }) : 'mock-business-signature'
      }
    }
    test.mock.method(globalThis, 'fetch', async (url, init) => {
      const path = new URL(url).pathname
      if (path === '/multichain_lending_requests') return loseResponse()
      if (path === '/get_multichain_lending_config')
        return Response.json([{ key: 'GAS_FEE', value: '{"near":"100"}' }])
      if (path === '/api/1click/status') return Response.json({ status: 'SUCCESS' })
      const body = JSON.parse(init.body)
      if (path === '/api/1click/quote') {
        if (evm && body.destinationAsset.endsWith('usdt.tether-token.near'))
          return Response.json({ message: 'No liquidity available' }, { status: 400 })
        if (!body.dry) settlement = body.destinationAsset
        return Response.json({
          quoteRequest: body,
          quote: {
            amountIn: '1500000',
            amountOut: body.amount,
            depositAddress,
            deadline: body.deadline
          }
        })
      }
      if (body.params.request_type === 'view_account') {
        return Response.json({ result: { code_hash: (current ? 'A' : 'B').repeat(44) } })
      }
      const result = {
        get_mca_by_wallet: bound ? account : null,
        get_create_mca_fee: '1000000',
        get_near_value: '3000000',
        get_nonce: 1,
        get_latest_mca_wasm_code_hash: 'A'.repeat(44)
      }[body.params.method_name]
      return Response.json({
        result: { result: [...new TextEncoder().encode(JSON.stringify(result))] }
      })
    })
    const run = action => resolveOmniAccount(context, action, omniReceiptStore)
    const review = parseOmniAccountResult(await run({ kind: 'check' }))
    assert.equal(review.kind, operation)
    if (evm) {
      assert.equal(review.fees.length, 4)
      assert.equal(review.fees[0].chainId, 'eip155:1')
      assert.equal(review.fees[0].token, 'USDT')
      await assert.rejects(
        run({
          kind: 'create',
          chainId: 'eip155:137',
          token: 'USDT',
          maxAmount: review.fees[0].amount
        }),
        /Refresh/
      )
      await run({ kind: 'check' })
    } else if (operation === 'create') {
      assert.equal(review.fees.length, 2)
      assert.ok(review.fees.every(fee => fee.chainId.startsWith('solana:')))
    }
    assert.equal(signatures, 0)
    const action =
      operation === 'create'
        ? parseOmniAccountAction({
            kind: operation,
            chainId: review.fees[0].chainId,
            token: review.fees[0].token,
            maxAmount: review.fees[0].amount
          })
        : { kind: operation, maxAmount: review.amount }
    const [first, retry] = await Promise.all([run(action), run(action)])
    assert.deepEqual(parseOmniAccountResult(first), {
      kind: operation === 'create' ? 'creating' : 'upgrading'
    })
    assert.deepEqual(
      marker,
      operation === 'create'
        ? { kind: 'creating', depositAddress }
        : { kind: 'upgrading', mcaAccountId: account }
    )
    assert.deepEqual(retry, first)
    assert.deepEqual(await run({ kind: 'check' }), first)
    assert.equal(submissions, 1)
    assert.equal(signatures, 1)
    if (evm) {
      assert.deepEqual(paid, { chainId: 'eip155:1', tokenAddress: ethUsdt })
      assert.equal(
        settlement,
        '1cs_v1:near:nep141:17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1'
      )
    }
    bound = current = true
    assert.deepEqual(await run({ kind: 'check' }), { kind: 'ready', mcaAccountId: account })
    assert.equal(values.size, 0)
  })
}

it('recovers existing pending swap records by chain and deletes only the completed record', async () => {
  const values = storage('session')
  const quoteHandle = 'rhea-quote:monitor'
  const nearRecord = { quoteHandle, signedTransactions: ['near-signed'] }
  const solanaRecord = { quoteHandle, signedTransaction: 'solana-signed' }
  const evmRecord = { quoteHandle, signature: 'evm-signed' }
  values.set('rhea_swap_near:rhea-quote%3Amonitor', nearRecord)
  values.set('rhea_swap_solana:rhea-quote%3Amonitor', solanaRecord)
  values.set('rhea_swap_solana:other', solanaRecord)
  values.set('rhea_swap_solana:ambiguous', {
    quoteHandle: 'ambiguous',
    transaction: 'AQ==',
    ledgerTransaction: 'Ag=='
  })
  values.set('rhea_swap_signature:rhea-quote%3Amonitor', evmRecord)

  const near = new ChromeSessionRheaSwapPendingStore('near', record => record)
  const solana = new ChromeSessionRheaSwapPendingStore('solana', record => record)
  const evm = new ChromeSessionRheaSwapPendingStore('evm', record => record)

  assert.deepEqual(await near.list(), [nearRecord])
  assert.deepEqual(await solana.list(), [solanaRecord])
  assert.deepEqual(await evm.list(), [evmRecord])
  assert.deepEqual(await solana.get(quoteHandle), solanaRecord)
  await assert.rejects(solana.get('other'), /handle changed/)
  await assert.rejects(solana.get('ambiguous'), /Ambiguous/)

  const broadcastSolanaRecord = { ...solanaRecord, broadcastAt: 1000 }
  await solana.put(broadcastSolanaRecord)
  assert.deepEqual(values.get('rhea_swap_solana:rhea-quote%3Amonitor'), broadcastSolanaRecord)
  await solana.delete(quoteHandle)
  assert.equal(await solana.get(quoteHandle), null)
  assert.deepEqual(await near.get(quoteHandle), nearRecord)
  assert.deepEqual(await evm.get(quoteHandle), evmRecord)
})

function transaction() {
  return {
    id: 'tx:zcash-rhea:monitor',
    txHash: 'a'.repeat(64),
    type: 'swap',
    status: 'pending',
    quoteBinding: {
      provider: 'rhea-cross-chain-dex',
      quoteHandle: 'rhea-quote:monitor',
      isCrossChain: true,
      destinationAsset: protocolUsdc,
      destinationChain: 'arb'
    }
  }
}

it('re-arms the one-shot monitor alarm after a transient graph scope failure', async () => {
  storage()
  const scheduled = []
  const cleared = []
  chrome.alarms.create = (name, options) => scheduled.push({ name, options })
  chrome.alarms.clear = name => cleared.push(name)
  let unavailable = true
  const monitor = new RheaSwapTransactionMonitor({
    async retryPendingReports() {
      return false
    }
  })
  monitor.storageRepository = {
    async getActivePointer() {
      if (unavailable) throw new Error('Storage V2 temporarily unavailable')
      return null
    }
  }

  await assert.rejects(monitor.handleAlarm(), /Storage V2 temporarily unavailable/)
  assert.deepEqual(
    scheduled.map(item => item.name),
    [RHEA_SWAP_TRANSACTION_MONITOR_ALARM]
  )
  assert.equal(scheduled[0].options.delayInMinutes > 0, true)

  unavailable = false
  await monitor.handleAlarm()
  assert.deepEqual(cleared, [RHEA_SWAP_TRANSACTION_MONITOR_ALARM])
})

it('schedules a retry when the initial persisted monitor load fails', async () => {
  storage()
  const scheduled = []
  chrome.alarms.create = name => scheduled.push(name)
  const get = chrome.storage.local.get
  let unavailable = true
  chrome.storage.local.get = async key => {
    if (unavailable) throw new Error('Monitor storage temporarily unavailable')
    return get(key)
  }
  const monitor = new RheaSwapTransactionMonitor({
    async retryPendingReports() {
      return false
    }
  })
  monitor.storageRepository = {
    async getActivePointer() {
      return null
    }
  }

  await assert.rejects(monitor.init(), /Monitor storage temporarily unavailable/)
  assert.deepEqual(scheduled, [RHEA_SWAP_TRANSACTION_MONITOR_ALARM])

  unavailable = false
  await monitor.handleAlarm()
  assert.equal(monitor.loaded, true)
})

it('polls after one signed recovery fails and still attempts the other chains', async () => {
  storage()
  const calls = []
  const errors = []
  const failure = new Error('EVM storage unavailable')
  const scheduled = []
  const cleared = []
  let resolveClearStarted
  const clearStarted = new Promise(resolve => {
    resolveClearStarted = resolve
  })
  let resolveClear
  chrome.alarms.create = (name, options) => scheduled.push({ name, options })
  chrome.alarms.clear = name => {
    cleared.push(name)
    resolveClearStarted()
    return new Promise(resolve => {
      resolveClear = resolve
    })
  }
  const originalError = console.error
  console.error = (...args) => errors.push(args)
  try {
    const recovery = recoverSignedRheaSwapsAndPoll(
      [
        async () => {
          calls.push('evm')
          throw failure
        },
        async () => {
          calls.push('solana')
        },
        async () => {
          calls.push('near')
        }
      ],
      {
        async handleAlarm() {
          calls.push('monitor')
          await chrome.alarms.clear(RHEA_SWAP_TRANSACTION_MONITOR_ALARM)
        }
      }
    )
    await clearStarted
    assert.deepEqual(scheduled, [])
    resolveClear()
    await recovery
  } finally {
    resolveClear?.()
    console.error = originalError
  }
  assert.equal(calls.at(-1), 'monitor')
  assert.deepEqual(calls.slice(0, -1).sort(), ['evm', 'near', 'solana'])
  assert.deepEqual(errors, [[failure]])
  assert.deepEqual(cleared, [RHEA_SWAP_TRANSACTION_MONITOR_ALARM])
  assert.deepEqual(
    scheduled.map(item => item.name),
    [RHEA_SWAP_TRANSACTION_MONITOR_ALARM]
  )
  assert.equal(scheduled[0].options.delayInMinutes > 0, true)
})

it('maps supported RHEA destinations to wallet asset identities', () => {
  assert.equal(resolveRheaSwapCanonicalAssetId(protocolUsdc), canonicalUsdc)
  for (const [alias, chain, contract] of [
    ['bnb', 56, '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d'],
    ['pol', 137, '0xc2132d05d31c914a87c6611c10748aeb04b58e8f'],
    ['avax', 43114, '0x9702230a8ea53601f5cd2dc00fdbc13d4df4a8c7']
  ]) {
    const protocolId = `nep141:${alias}-${contract}.omdep.near`
    assert.equal(resolveRheaSwapCanonicalAssetId(protocolId), `eip155:${chain}/erc20:${contract}`)
    assert.equal(resolveRheaSwapCanonicalAssetId(protocolId, 'testnet'), null)
  }
  assert.equal(
    resolveRheaSwapCanonicalAssetId(
      'nep141:unsupported-0x1111111111111111111111111111111111111111.omdep.near'
    ),
    null
  )
  assert.equal(
    resolveRheaSwapCanonicalAssetId('nep141:zec.omft.near'),
    'bip122:00040fe8ec8471911baa1db1266ea15d/slip44:133'
  )
  assert.equal(resolveRheaSwapCanonicalAssetId('unknown:asset'), null)
  assert.equal(resolveRheaSwapCanonicalAssetId(protocolUsdc, 'testnet'), null)
  assert.equal(
    resolveRheaSwapCanonicalAssetId('nep141:example.testnet', 'testnet'),
    'near:testnet/nep141:example.testnet'
  )
  assert.deepEqual(
    resolveRheaSwapDestinationIdentity(
      { assetId: 'nep141:zec.omft.near', tokenListChainId: 900010 },
      null
    ),
    {
      chainId: 'bip122:00040fe8ec8471911baa1db1266ea15d',
      assetId: 'bip122:00040fe8ec8471911baa1db1266ea15d/slip44:133'
    }
  )
})

it('uses the earlier of the SDK age limit and provider expiration', () => {
  assert.equal(getRheaSwapQuoteDeadline({ receivedAt: 1_000, expiresAt: 400_000 }), 301_000)
  assert.equal(getRheaSwapQuoteDeadline({ receivedAt: 1_000, expiresAt: 20_000 }), 20_000)
  assert.equal(isRheaSwapQuoteFresh({ receivedAt: 1_000, expiresAt: null }, 300_999), true)
  assert.equal(isRheaSwapQuoteFresh({ receivedAt: 1_000, expiresAt: null }, 301_000), false)
  assert.equal(isRheaSwapQuoteFresh({ receivedAt: 1_000, expiresAt: null }, 301_001), false)
  assert.equal(isRheaSwapQuoteFresh({ receivedAt: 1_000, expiresAt: null }, 999), false)
  assert.equal(isRheaSwapQuoteFresh({ receivedAt: Number.NaN, expiresAt: null }, 1_000), false)
})

it('rejects expired Zcash submissions after signing or queued wallet work', () => {
  assert.doesNotThrow(() => assertRheaSwapSubmissionDeadline(undefined, 31_000))
  assert.doesNotThrow(() => assertRheaSwapSubmissionDeadline(31_000, 30_999))
  for (const [deadline, now] of [
    [31_000, 31_000],
    [31_000, 31_001],
    [NaN, 1_000],
    [Infinity, 1_000]
  ]) {
    assert.throws(() => assertRheaSwapSubmissionDeadline(deadline, now), /quote expired/)
  }
})

it('restores a Zcash swap monitor from its persisted transaction and scope', async () => {
  const values = storage()
  const tx = transaction()
  const monitor = new RheaSwapTransactionMonitor(
    {
      async canRecoverTransactionSubmission() {
        return true
      }
    },
    {
      loadZcashTransactions: async key => (key === scope.accountKey ? [tx] : [])
    }
  )

  assert.equal(await monitor.restorePendingZcashSwaps([scope]), 1)
  assert.deepEqual(values.get('rhea_swap_pending_transactions'), [
    {
      quoteHandle: tx.quoteBinding.quoteHandle,
      accountKey: scope.accountKey,
      walletId: scope.walletId,
      accountId: scope.accountId,
      transactionId: tx.id,
      isCrossChain: true,
      destinationAsset: canonicalUsdc,
      destinationChain: 'arb'
    }
  ])
  assert.equal(await monitor.restorePendingZcashSwaps([scope]), 0)
  assert.equal(
    await monitor.restorePendingZcashSwaps([
      { ...scope, accountKey: 'testnet_wallet:monitor_account:monitor' }
    ]),
    0
  )
  await assert.rejects(
    monitor.add({
      ...values.get('rhea_swap_pending_transactions')[0],
      accountKey: 'testnet_wallet:monitor_account:monitor'
    }),
    /does not match Mainnet/
  )
})

it('restores the transfer action only from the matching private-send quote session', async () => {
  for (const quoteScope of [
    { walletId: scope.walletId, accountId: scope.accountId, purpose: 'public-private-send' },
    { walletId: scope.walletId, accountId: scope.accountId, purpose: 'wallet-swap' },
    { walletId: scope.walletId, accountId: 'account:other', purpose: 'public-private-send' }
  ]) {
    const values = storage()
    const tx = transaction()
    const service = {
      async canRecoverTransactionSubmission() {
        return true
      },
      async readPrivateSwapRequest(handle) {
        assert.equal(handle, tx.quoteBinding.quoteHandle)
        return { scope: quoteScope }
      },
      async recordTransactionSubmission() {},
      async reportSubmission() {},
      async getOrderStatus() {
        return { status: 'processing' }
      }
    }
    const monitor = new RheaSwapTransactionMonitor(service, {
      loadZcashTransactions: async () => [tx],
      updateZcashTransaction: async (_key, id, updates) => {
        assert.equal(id, tx.id)
        Object.assign(tx, updates)
      }
    })
    assert.equal(await monitor.restorePendingZcashSwaps([scope]), 1)
    await monitor.check(values.get('rhea_swap_pending_transactions')[0])
    assert.equal(tx.type, 'swap')
    assert.equal(
      tx.quoteBinding.userAction,
      quoteScope.purpose === 'public-private-send' && quoteScope.accountId === scope.accountId
        ? 'transfer'
        : undefined
    )
    assert.equal(values.get('rhea_swap_pending_transactions').length, 1)
  }
})

it('settles an external Zcash private send when catch-up marker storage is unavailable', async () => {
  const values = storage()
  const tx = transaction()
  const destinationHash = 'b'.repeat(64)
  const recipient = 'fixture-external-recipient'
  const ownerRequest = {
    confidentiality: 'basic',
    depositType: 'ORIGIN_CHAIN',
    recipientType: 'DESTINATION_CHAIN',
    recipient
  }
  tx.quoteBinding = {
    ...tx.quoteBinding,
    userAction: 'transfer',
    isCrossChain: false,
    destinationAsset: `${getZcashChainId('mainnet')}/slip44:133`,
    destinationChain: 'zcash'
  }
  let markerAttempt
  const monitor = new RheaSwapTransactionMonitor(
    {
      async canRecoverTransactionSubmission() {
        return true
      },
      async recordTransactionSubmission() {},
      async reportSubmission() {},
      async getOrderStatus() {
        const order = parseConfidentialOneClickStatus(
          {
            status: 'SUCCESS',
            quoteResponse: { quoteRequest: ownerRequest, quote: { depositAddress: 'deposit' } },
            swapDetails: { destinationChainTxHashes: [{ hash: destinationHash, explorerUrl: '' }] }
          },
          'deposit'
        )
        return { status: normalizeOrderStatus(order), destinationHash: order.transactionHash }
      },
      async discard() {}
    },
    {
      loadZcashTransactions: async key => (key === scope.accountKey ? [tx] : []),
      updateZcashTransaction: async (key, id, updates) => {
        assert.equal(key, scope.accountKey)
        assert.equal(id, tx.id)
        Object.assign(tx, updates)
      },
      prepareZcashDestinationCatchUp: destinationScope =>
        prepareRheaSwapZcashDestinationCatchUp(destinationScope, {
          getNetwork: () => 'mainnet',
          getActiveScope: () => ({ network: 'mainnet', ...scope }),
          accountExists: () => true,
          markNeedsCatchUp: async (walletId, accountId) => {
            markerAttempt = { walletId, accountId, status: tx.status, hash: tx.destinationTxHash }
            throw new Error('catch-up marker unavailable')
          },
          catchUp: async () => assert.fail('Unexpected wallet catch-up'),
          onCatchUpError: assert.fail
        })
    }
  )
  assert.equal(await monitor.restorePendingZcashSwaps([scope]), 1)
  await monitor.check(values.get('rhea_swap_pending_transactions')[0])
  assert.equal(tx.status, 'success')
  assert.equal(tx.destinationTxHash, destinationHash)
  assert.equal(tx.txHash, 'a'.repeat(64))
  assert.deepEqual(markerAttempt, {
    walletId: scope.walletId,
    accountId: scope.accountId,
    status: 'success',
    hash: destinationHash
  })
  assert.deepEqual(values.get('rhea_swap_pending_transactions'), [])
})

it('recovers only the bound hardware Zcash broadcast after activity writes fail', async test => {
  const values = storage()
  for (const [key, value] of Object.entries({
    __ENABLED_CHAIN_FEATURE_FLAGS__: ['chain.zcash'],
    __MULTICHAIN_CONFORMANCE_RPC_ENABLED__: false,
    location: { href: 'chrome-extension://test/index.html', pathname: '/index.html' }
  })) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key)
    globalThis[key] = value
    test.after(() => {
      if (original) Object.defineProperty(globalThis, key, original)
      else delete globalThis[key]
    })
  }
  chrome.runtime = {
    id: 'test',
    getURL: path => `chrome-extension://test${path}`,
    async sendMessage() {}
  }
  chrome.storage.onChanged = { addListener() {} }
  const { recordHardwareBroadcast } =
    await import('../../../src/background/chains/zcash/background-zcash-tx.ts')
  const { backgroundServices } = await import('../../../src/background/bootstrap/services.ts')
  const { transactionRecorder } =
    await import('../../../src/background/transactions/transaction-recorder.ts')
  const { zcashTxMonitor } =
    await import('../../../src/background/chains/zcash/zcash-tx-monitor.ts')
  const tx = transaction()
  const sourceHash = tx.txHash
  tx.txHash = ''
  const executionId = 'execution:hardware'
  tx.quoteBinding.executionId = executionId
  const { quoteHandle } = tx.quoteBinding
  const sessions = new MemoryRheaSwapQuoteSessionStore()
  await sessions.put({
    schemaVersion: 1,
    quoteHandle,
    build: { executionId },
    request: { fromChain: 'zcash' },
    privateSwapScope: scope
  })
  const restart = () => {
    const service = new RheaSwapSessionCoordinator({}, sessions)
    test.mock.method(service, 'readBuild', () => ({
      executionId,
      execution: { kind: 'zcash-transfer', depositAddress: 'deposit' },
      request: {},
      router: 'nearintents'
    }))
    return service
  }
  const service = restart()
  const previous = { ...backgroundServices }
  test.after(() => Object.assign(backgroundServices, previous))
  backgroundServices.rheaSwapSessions = service
  backgroundServices.rheaSwapTransactionMonitor = new RheaSwapTransactionMonitor(service, {
    loadZcashTransactions: async () => [tx]
  })
  test.mock.method(zcashTxMonitor, 'addTransaction', async () => {})
  test.mock.method(transactionRecorder, 'updateTransaction', async () => {
    throw new Error('offline')
  })
  await recordHardwareBroadcast(
    { ...scope, kind: 'swap', quoteBinding: tx.quoteBinding },
    { ...scope, transactionId: tx.id, amount: '1' },
    sourceHash
  )
  assert.equal((await sessions.get(quoteHandle)).submission.sourceHash, sourceHash)
  assert.equal(tx.txHash, '')
  await assert.rejects(
    restart().readZcashTransferDeadline(quoteHandle, { hardwareAccount: scope }),
    /already submitted/
  )
  const writes = []
  const monitor = new RheaSwapTransactionMonitor(restart(), {
    loadZcashTransactions: async () => [tx],
    updateZcashTransaction: async (...args) => writes.push(args)
  })
  const other = { ...scope, accountId: 'other', accountKey: 'mainnet_wallet:monitor_other' }
  assert.equal(await monitor.restorePendingZcashSwaps([other]), 0)
  tx.quoteBinding.executionId = 'another'
  assert.equal(await monitor.restorePendingZcashSwaps([scope]), 0)
  tx.quoteBinding.executionId = executionId
  tx.txHash = 'b'.repeat(64)
  assert.equal(await monitor.restorePendingZcashSwaps([scope]), 0)
  tx.txHash = ''
  tx.status = 'failed'
  assert.equal(await monitor.restorePendingZcashSwaps([scope]), 0)
  tx.status = 'pending'
  assert.equal(await monitor.restorePendingZcashSwaps([scope]), 1)
  assert.deepEqual(writes, [[scope.accountKey, tx.id, { txHash: sourceHash }]])
  assert.equal(values.get('rhea_swap_pending_transactions')[0].transactionId, tx.id)
})

it('recovers Zcash registration after restart and retries reporting without polling a terminal order', async () => {
  const values = storage()
  const tx = transaction()
  const calls = []
  let registrationAvailable = false
  let reportAvailable = false
  const service = {
    async canRecoverTransactionSubmission() {
      return true
    },
    async retryPendingReports() {
      return false
    },
    async recordTransactionSubmission(handle, hash) {
      if (!registrationAvailable) throw new Error('registration unavailable')
      calls.push(`record:${handle}:${hash}`)
    },
    async reportSubmission() {
      calls.push('report')
      if (!reportAvailable) throw new Error('report unavailable')
    },
    async getOrderStatus() {
      calls.push('status')
      return { status: 'completed', destinationHash: '0x' + 'b'.repeat(64) }
    },
    async discard() {
      calls.push('discard')
    }
  }
  const options = {
    loadZcashAccountScopes: () => [scope],
    loadZcashTransactions: async () => [tx],
    revealDestinationAsset: async assetId => calls.push(`reveal:${assetId}`),
    updateZcashTransaction: async (_key, id, updates) => {
      assert.equal(id, tx.id)
      Object.assign(tx, updates)
    }
  }
  const restart = () => {
    const monitor = new RheaSwapTransactionMonitor(service, options)
    monitor.storageRepository = {
      async getActivePointer() {
        return null
      }
    }
    return monitor
  }
  await restart().handleAlarm()
  assert.equal(tx.status, 'pending')
  assert.equal(values.get('rhea_swap_pending_transactions')[0].transactionId, tx.id)
  assert.equal(calls.includes('report'), false)

  registrationAvailable = true
  await restart().handleAlarm()
  assert.ok(calls.includes(`record:${tx.quoteBinding.quoteHandle}:${tx.txHash}`))
  assert.equal(tx.status, 'success')
  assert.equal(tx.destinationTxHash, '0x' + 'b'.repeat(64))
  assert.equal(calls.filter(call => call === `reveal:${canonicalUsdc}`).length, 1)
  assert.equal(values.get('rhea_swap_pending_transactions')[0].settled, true)
  assert.equal(calls.includes('discard'), false)

  reportAvailable = true
  await restart().recheckNow()
  assert.equal(calls.filter(call => call === `reveal:${canonicalUsdc}`).length, 1)
  assert.deepEqual(values.get('rhea_swap_pending_transactions'), [])
  assert.equal(calls.filter(call => call === 'status').length, 1)
  assert.equal(calls.filter(call => call === 'report').length, 2)
  assert.equal(calls.filter(call => call === 'discard').length, 1)
})

it('loads a persisted monitor with a legacy RHEA protocol destination', async () => {
  const values = storage()
  const tx = transaction()
  values.set('rhea_swap_pending_transactions', [
    {
      quoteHandle: tx.quoteBinding.quoteHandle,
      accountKey: scope.accountKey,
      walletId: scope.walletId,
      accountId: scope.accountId,
      transactionId: tx.id,
      isCrossChain: true,
      destinationAsset: protocolUsdc
    }
  ])
  const monitor = new RheaSwapTransactionMonitor(
    {
      async retryPendingReports() {
        return false
      }
    },
    { loadZcashTransactions: async () => [] }
  )
  await monitor.restorePendingZcashSwaps([])
  assert.equal(monitor.pending.get(tx.quoteBinding.quoteHandle).destinationAsset, canonicalUsdc)
})

it('keeps both pending jobs when monitor registration overlaps', async () => {
  const values = storage()
  const monitor = new RheaSwapTransactionMonitor({})
  const job = {
    quoteHandle: 'rhea-quote:first',
    ...scope,
    transactionId: 'tx:first',
    isCrossChain: true,
    destinationAsset: canonicalUsdc
  }
  await Promise.all([
    monitor.add(job),
    monitor.add({ ...job, quoteHandle: 'rhea-quote:second', transactionId: 'tx:second' })
  ])
  assert.equal(values.get('rhea_swap_pending_transactions').length, 2)
})

it('retains older quote timing budgets when saving new sessions and rejects invalid timings', async () => {
  const values = storage()
  const legacy = {
    schemaVersion: 1,
    quoteHandle: 'rhea-quote:legacy-timing',
    request: {
      fromChain: '1',
      toChain: 'near',
      tokenIn: { chain: '1', address: `0x${'2'.repeat(40)}` },
      tokenOut: { chain: 'near', address: 'wrap.near' },
      amountIn: '1000000',
      slippageBps: 50,
      sender: `0x${'1'.repeat(40)}`,
      recipient: 'alice.near',
      extensions: { referral: 'noir_swap' },
      quoteWaitingTimeMs: 3000,
      sameChainTimeoutMs: 500,
      crossChainTimeoutMs: 3000
    },
    quoteRaw: {
      isCrossChain: true,
      chainType: 'evm',
      bestQuote: {
        router: 'nearintents',
        amountOut: '2000000000000000000000000',
        minAmountOut: '1900000000000000000000000',
        preSwap: null,
        bridge: null
      }
    },
    receivedAt: 1000,
    expiresAt: 31000
  }
  const key = `rhea_swap_quote:${encodeURIComponent(legacy.quoteHandle)}`
  values.set(key, legacy)
  const store = new ChromeRheaSwapQuoteStore()
  const current = {
    ...legacy,
    quoteHandle: 'rhea-quote:current-timing',
    privateSwapScope: {
      walletId: 'wallet:monitor',
      accountId: 'account:monitor',
      purpose: 'private-transfer'
    },
    request: {
      ...legacy.request,
      quoteWaitingTimeMs: 6000,
      sameChainTimeoutMs: 1500,
      crossChainTimeoutMs: 6000
    }
  }
  await store.put(current)
  // A signed NEAR batch must keep its quote even when the quote cache reaches capacity.
  const sessionRecords = new Map([
    [
      `rhea_swap_near:${encodeURIComponent(legacy.quoteHandle)}`,
      { quoteHandle: legacy.quoteHandle, signedTransactions: [{ sourceHash: 'signed' }] }
    ]
  ])
  chrome.storage.session = {
    async get() {
      return Object.fromEntries(sessionRecords)
    }
  }
  for (let index = 0; index < 15; index += 1) {
    await store.put({
      ...current,
      quoteHandle: `rhea-quote:capacity-${index}`,
      receivedAt: index + 2
    })
  }
  assert.ok(await store.get(legacy.quoteHandle))
  assert.deepEqual(
    (await new ChromeRheaSwapQuoteStore().get(legacy.quoteHandle)).request,
    legacy.request
  )
  const exactInput = {
    ...current,
    quoteHandle: 'rhea-quote:exact-input',
    request: {
      ...current.request,
      confidentiality: 'basic',
      swapType: 'EXACT_INPUT'
    }
  }
  await store.put(exactInput)
  assert.equal((await store.get(exactInput.quoteHandle)).request.swapType, 'EXACT_INPUT')
  assert.deepEqual((await store.get(current.quoteHandle)).request, current.request)
  assert.deepEqual(
    (await store.get(current.quoteHandle)).privateSwapScope,
    current.privateSwapScope
  )
  const zcashShielded = {
    ...current,
    quoteHandle: 'rhea-quote:zcash-shielded-source',
    request: {
      ...current.request,
      fromChain: 'zcash',
      tokenIn: { chain: 'zcash', address: 'nep141:zec.omft.near' },
      sender: 'u1source'
    },
    privateSwapScope: {
      walletId: 'wallet:monitor',
      accountId: 'account:monitor',
      purpose: 'wallet-swap',
      zcashFundingSource: 'shielded'
    }
  }
  await store.put(zcashShielded)
  assert.deepEqual(
    (await new ChromeRheaSwapQuoteStore().get(zcashShielded.quoteHandle)).privateSwapScope,
    zcashShielded.privateSwapScope
  )
  const legacyZcash = {
    ...zcashShielded,
    quoteHandle: 'rhea-quote:legacy-zcash-source',
    request: { ...zcashShielded.request, sender: 't1source' },
    privateSwapScope: { ...current.privateSwapScope, purpose: 'wallet-swap' }
  }
  values.set(`rhea_swap_quote:${encodeURIComponent(legacyZcash.quoteHandle)}`, legacyZcash)
  assert.deepEqual(await new ChromeRheaSwapQuoteStore().get(legacyZcash.quoteHandle), legacyZcash)

  for (const [field, value] of [
    ['quoteWaitingTimeMs', -1],
    ['quoteWaitingTimeMs', 1.5],
    ['sameChainTimeoutMs', '3000'],
    ['sameChainTimeoutMs', undefined],
    ['crossChainTimeoutMs', Number.MAX_SAFE_INTEGER + 1]
  ]) {
    await assert.rejects(
      store.put({ ...current, request: { ...current.request, [field]: value } }),
      /Stored RHEA Swap quote timing is invalid/
    )
  }
})

it('clears pending monitoring and RHEA sessions on wallet reset', async () => {
  const values = storage()
  values.set('rhea_swap_quote:rhea-quote:old', { invalid: true })
  values.set('wallet_settings', { networkMode: 'mainnet' })
  const sessions = new MemoryRheaSwapQuoteSessionStore()
  await sessions.put({ schemaVersion: 1, quoteHandle: 'rhea-quote:old' })
  const service = new RheaSwapSessionCoordinator({}, sessions)
  const monitor = new RheaSwapTransactionMonitor(service)
  await monitor.add({
    quoteHandle: 'rhea-quote:old',
    ...scope,
    transactionId: 'tx:old',
    isCrossChain: true
  })
  await monitor.clear()
  assert.deepEqual(values.get('rhea_swap_pending_transactions'), [])
  assert.equal(await sessions.get('rhea-quote:old'), null)
  assert.deepEqual(values.get('wallet_settings'), { networkMode: 'mainnet' })

  await new ChromeRheaSwapQuoteStore().clear()
  assert.equal(values.has('rhea_swap_quote:rhea-quote:old'), false)
  assert.deepEqual(values.get('wallet_settings'), { networkMode: 'mainnet' })
})

it('can reset a damaged persisted monitor without parsing its old entries', async () => {
  const values = storage()
  values.set('rhea_swap_pending_transactions', [{ malformed: true }])
  const monitor = new RheaSwapTransactionMonitor({ async clearSessions() {} })
  await monitor.clear()
  assert.deepEqual(values.get('rhea_swap_pending_transactions'), [])
})

it('finds a RHEA quote at the end of a full account graph window', async () => {
  const graphScope = { keyDomainId: 'wallet:window', accountId: 'account:window' }
  const ordinary = createStoredTransactionGraphRecord({
    root: {
      id: 'tx:ordinary',
      scope: graphScope,
      kind: 'transfer',
      status: 'broadcast',
      segmentIds: ['segment:ordinary'],
      createdAt: 2_000,
      updatedAt: 2_000,
      revision: 0
    },
    segments: [
      {
        id: 'segment:ordinary',
        transactionId: 'tx:ordinary',
        role: 'origin',
        target: { kind: 'onchain', chainId: 'eip155:1' },
        status: 'broadcast',
        requiredForFinality: true,
        dependsOn: [],
        evidence: { transactionHash: '0x1234' },
        createdAt: 2_000,
        updatedAt: 2_000,
        revision: 0
      }
    ]
  })
  const binding = {
    schemaVersion: 1,
    provider: 'rhea-cross-chain-dex',
    kind: 'swap',
    quoteHandle: 'rhea-quote:oldest',
    executionId: 'execution-oldest',
    router: 'router',
    sourceTarget: '0x2222222222222222222222222222222222222222',
    sender: '0x1111111111111111111111111111111111111111',
    originAmountRaw: '1000',
    expiresAt: 10_000,
    isCrossChain: true,
    origin: {
      chainId: 'eip155:1',
      assetId: 'eip155:1/slip44:60',
      protocolChainId: '1',
      protocolAssetId: 'native'
    },
    destination: {
      chainId: 'zcash:mainnet',
      assetId: 'zcash:mainnet/slip44:133',
      protocolChainId: 'zcash',
      protocolAssetId: 'nep141:zec.omft.near',
      recipient: 'u1destination',
      expectedAmountRaw: '900',
      minimumAmountRaw: '850'
    }
  }
  const oldQuote = createStoredTransactionGraphRecord(
    createRheaSwapSignedOrderGraph({
      transactionId: parseTransactionId('tx:rhea:oldest'),
      scope: graphScope,
      binding,
      orderId: 'order-oldest',
      segmentIds: {
        origin: parseTransactionSegmentId('segment:rhea:origin:oldest'),
        relay: parseTransactionSegmentId('segment:rhea:relay:oldest'),
        destination: parseTransactionSegmentId('segment:rhea:destination:oldest'),
        refund: parseTransactionSegmentId('segment:rhea:refund:oldest')
      },
      now: 1_000
    })
  )
  const records = [
    ...Array.from({ length: 9_999 }, (_, index) => {
      const id = `tx:ordinary:${index}`
      const segmentId = `segment:ordinary:${index}`
      return {
        ...ordinary,
        transactionId: id,
        graph: {
          ...ordinary.graph,
          root: { ...ordinary.graph.root, id, segmentIds: [segmentId] },
          segments: [{ ...ordinary.graph.segments[0], id: segmentId, transactionId: id }]
        }
      }
    }),
    oldQuote
  ]
  const originalIndexedDb = globalThis.indexedDB
  const originalKeyRange = globalThis.IDBKeyRange
  const seen = []
  globalThis.IDBKeyRange = { only: value => value }
  globalThis.indexedDB = {
    open() {
      const request = {}
      queueMicrotask(() => {
        request.result = {
          transaction() {
            const transaction = {
              objectStore() {
                return {
                  index() {
                    return {
                      getAll(key, limit) {
                        seen.push({ key, limit })
                        const result = {}
                        queueMicrotask(() => {
                          result.result = records.slice(0, limit)
                          result.onsuccess()
                          queueMicrotask(() => transaction.oncomplete())
                        })
                        return result
                      }
                    }
                  }
                }
              }
            }
            return transaction
          },
          close() {}
        }
        request.onsuccess()
      })
      return request
    }
  }
  try {
    const repository = new IndexedDbTransactionRepository({ databaseName: 'test-rhea-window' })
    assert.deepEqual(await repository.listRheaSwapQuoteHandlesByAccountScope(graphScope), [
      'rhea-quote:oldest'
    ])
    assert.deepEqual(seen, [
      { key: JSON.stringify(['wallet:window', 'account:window']), limit: 10_001 }
    ])
  } finally {
    globalThis.indexedDB = originalIndexedDb
    globalThis.IDBKeyRange = originalKeyRange
  }
})

it('discards deleted account quotes while retaining other account sessions and jobs', async () => {
  const values = storage()
  const sessions = new MemoryRheaSwapQuoteSessionStore()
  for (const quoteHandle of ['rhea-quote:graph', 'rhea-quote:pending', 'rhea-quote:other']) {
    await sessions.put({ schemaVersion: 1, quoteHandle })
  }
  const service = new RheaSwapSessionCoordinator({}, sessions)
  const monitor = new RheaSwapTransactionMonitor(service)
  monitor.repository = {
    async listRheaSwapQuoteHandlesByAccountScope(accountScope) {
      return accountScope.accountId === 'account:monitor' ? ['rhea-quote:graph'] : []
    }
  }
  for (const [quoteHandle, accountId] of [
    ['rhea-quote:pending', 'account:monitor'],
    ['rhea-quote:other', 'account:other']
  ]) {
    await monitor.add({
      quoteHandle,
      accountKey: `mainnet_wallet:monitor_${accountId}`,
      walletId: 'wallet:monitor',
      accountId,
      transactionId: `tx:${accountId}`,
      isCrossChain: true
    })
  }
  await monitor.removeAccounts('wallet:monitor', ['account:monitor'])
  assert.equal(await sessions.get('rhea-quote:graph'), null)
  assert.equal(await sessions.get('rhea-quote:pending'), null)
  assert.notEqual(await sessions.get('rhea-quote:other'), null)
  assert.deepEqual(
    values.get('rhea_swap_pending_transactions').map(item => item.quoteHandle),
    ['rhea-quote:other']
  )
})

it('retains deleted account monitor jobs when quote disposal fails so removal can retry', async () => {
  const values = storage()
  let fail = true
  const discarded = []
  const monitor = new RheaSwapTransactionMonitor({
    async discard(handle) {
      if (fail) throw new Error('quote store unavailable')
      discarded.push(handle)
    }
  })
  monitor.repository = {
    async listRheaSwapQuoteHandlesByAccountScope() {
      return ['rhea-quote:graph']
    }
  }
  await monitor.add({
    quoteHandle: 'rhea-quote:pending',
    ...scope,
    transactionId: 'tx:pending',
    isCrossChain: true
  })
  await assert.rejects(
    monitor.removeAccounts(scope.walletId, [scope.accountId]),
    /quote store unavailable/
  )
  assert.deepEqual(
    values.get('rhea_swap_pending_transactions').map(item => item.quoteHandle),
    ['rhea-quote:pending']
  )
  fail = false
  await monitor.removeAccounts(scope.walletId, [scope.accountId])
  assert.deepEqual(discarded.sort(), ['rhea-quote:graph', 'rhea-quote:pending'])
  assert.deepEqual(values.get('rhea_swap_pending_transactions'), [])
})

it('removes every account of one wallet without affecting another wallet', async () => {
  const values = storage()
  const sessions = new MemoryRheaSwapQuoteSessionStore()
  const jobs = [
    ['rhea-quote:wallet-a-one', 'wallet:a', 'account:one'],
    ['rhea-quote:wallet-a-two', 'wallet:a', 'account:two'],
    ['rhea-quote:wallet-b-one', 'wallet:b', 'account:one']
  ]
  const monitor = new RheaSwapTransactionMonitor(new RheaSwapSessionCoordinator({}, sessions))
  monitor.repository = {
    async listRheaSwapQuoteHandlesByAccountScope(accountScope) {
      return jobs
        .filter(
          ([, walletId, accountId]) =>
            walletId === accountScope.keyDomainId && accountId === accountScope.accountId
        )
        .map(([handle]) => handle)
    }
  }
  for (const [quoteHandle, walletId, accountId] of jobs) {
    await sessions.put({ schemaVersion: 1, quoteHandle })
    await monitor.add({
      quoteHandle,
      accountKey: `mainnet_${walletId}_${accountId}`,
      walletId,
      accountId,
      transactionId: `tx:${quoteHandle}`,
      isCrossChain: true
    })
  }
  await monitor.removeAccounts('wallet:a', ['account:one', 'account:two'])
  assert.equal(await sessions.get('rhea-quote:wallet-a-one'), null)
  assert.equal(await sessions.get('rhea-quote:wallet-a-two'), null)
  assert.notEqual(await sessions.get('rhea-quote:wallet-b-one'), null)
  assert.deepEqual(
    values.get('rhea_swap_pending_transactions').map(item => item.quoteHandle),
    ['rhea-quote:wallet-b-one']
  )
})

it('preserves canonical external RHEA destinations through monitor registration and restore', async () => {
  const identity = resolveRheaSwapDestinationIdentity(
    { assetId: 'nep141:tron-trx.omft.near', tokenListChainId: 195 },
    null
  )
  assert.equal(identity.chainId, 'rhea:195')
  assert.match(identity.assetId, /^rhea:195\/rhea:/)
  const values = storage()
  const tx = transaction()
  tx.quoteBinding.destinationAsset = identity.assetId
  const job = {
    quoteHandle: tx.quoteBinding.quoteHandle,
    ...scope,
    transactionId: tx.id,
    isCrossChain: true,
    destinationAsset: identity.assetId
  }
  const monitor = new RheaSwapTransactionMonitor({})
  await monitor.add(job)
  assert.equal(values.get('rhea_swap_pending_transactions')[0].destinationAsset, identity.assetId)
  const reloaded = new RheaSwapTransactionMonitor({})
  await reloaded.restorePendingZcashSwaps([])
  assert.equal(reloaded.pending.get(job.quoteHandle).destinationAsset, identity.assetId)

  storage()
  const restored = new RheaSwapTransactionMonitor(
    {
      async canRecoverTransactionSubmission() {
        return true
      }
    },
    { loadZcashTransactions: async () => [tx] }
  )
  assert.equal(await restored.restorePendingZcashSwaps([scope]), 1)
  assert.equal(restored.pending.get(job.quoteHandle).destinationAsset, identity.assetId)
})

it('retries a terminal graph report after restart and deduplicates concurrent sends', async () => {
  const sessions = new MemoryRheaSwapQuoteSessionStore()
  const handle = 'rhea-quote:retry'
  await sessions.put({
    schemaVersion: 1,
    quoteHandle: handle,
    request: {},
    build: { executionId: 'execution:retry' },
    submission: {
      sourceHash: 'source:retry',
      orderId: 'order:retry',
      router: 'router:retry',
      statusChainId: '42161',
      reportRequest: {},
      reportStatus: 'failed'
    }
  })
  let attempts = 0
  let available = false
  const client = {
    async reportRaw() {
      attempts += 1
      await Promise.resolve()
      if (!available) throw new Error('offline')
    }
  }
  const initial = new RheaSwapSessionCoordinator(client, sessions)
  await initial.retireReportedSubmission(handle)
  assert.equal(await initial.retryPendingReports(), true)
  assert.equal((await sessions.get(handle)).submission.disposeAfterReport, true)

  available = true
  const resumed = new RheaSwapSessionCoordinator(client, sessions)
  await Promise.all([resumed.reportSubmission(handle), resumed.reportSubmission(handle)])
  assert.equal(attempts, 2)
  assert.equal(await sessions.get(handle), null)
  assert.equal(await resumed.retryPendingReports(), false)
})

it('keeps terminal disposal when retirement overlaps an in-flight report', async () => {
  const sessions = new MemoryRheaSwapQuoteSessionStore()
  const handle = 'rhea-quote:overlap'
  await sessions.put({
    schemaVersion: 1,
    quoteHandle: handle,
    request: {},
    build: { executionId: 'execution:overlap' },
    submission: {
      sourceHash: 'source:overlap',
      orderId: 'order:overlap',
      router: 'router:overlap',
      statusChainId: '42161',
      reportRequest: {},
      reportStatus: 'pending'
    }
  })
  let started
  const reportStarted = new Promise(resolve => {
    started = resolve
  })
  let release
  const gate = new Promise(resolve => {
    release = resolve
  })
  const service = new RheaSwapSessionCoordinator(
    {
      async reportRaw() {
        started()
        await gate
      }
    },
    sessions
  )
  const report = service.reportSubmission(handle)
  await reportStarted
  const retire = service.retireReportedSubmission(handle)
  release()
  await Promise.all([report, retire])
  assert.equal(await sessions.get(handle), null)
  assert.equal(service.sessionQueues.size, 0)
})

it('waits for an in-flight report before clearing wallet sessions', async () => {
  const sessions = new MemoryRheaSwapQuoteSessionStore()
  const handle = 'rhea-quote:reset-overlap'
  await sessions.put({
    schemaVersion: 1,
    quoteHandle: handle,
    request: {},
    build: { executionId: 'execution:reset-overlap' },
    submission: {
      sourceHash: 'source:reset-overlap',
      orderId: 'order:reset-overlap',
      router: 'router:reset-overlap',
      statusChainId: '42161',
      reportRequest: {},
      reportStatus: 'pending'
    }
  })
  let reportStarted
  const started = new Promise(resolve => {
    reportStarted = resolve
  })
  let finishReport
  const gate = new Promise(resolve => {
    finishReport = resolve
  })
  const service = new RheaSwapSessionCoordinator(
    {
      async reportRaw() {
        reportStarted()
        await gate
      }
    },
    sessions
  )
  const report = service.reportSubmission(handle)
  await started
  const clear = service.clearSessions()
  await assert.rejects(service.quote({}), /being cleared/)
  finishReport()
  await Promise.all([report, clear])
  assert.equal(await sessions.get(handle), null)
})

it('skips a missing quote session without inventing order completion', async () => {
  const values = storage()
  const tx = transaction()
  const monitor = new RheaSwapTransactionMonitor(
    {
      async canRecoverTransactionSubmission() {
        return false
      },
      async recordTransactionSubmission() {
        throw new Error('quote session unavailable')
      },
      async reportSubmission() {
        throw new Error('must not report')
      },
      async getOrderStatus() {
        throw new Error('must not poll')
      }
    },
    { loadZcashTransactions: async () => [tx] }
  )
  assert.equal(await monitor.restorePendingZcashSwaps([scope]), 0)
  assert.equal(tx.status, 'pending')
  assert.equal(values.has('rhea_swap_pending_transactions'), false)
})

it('does not bind a persisted quote to a different Zcash transaction', async () => {
  const values = storage()
  const tx = transaction()
  const monitor = new RheaSwapTransactionMonitor(
    {
      async canRecoverTransactionSubmission() {
        return true
      },
      async recordTransactionSubmission() {
        throw new Error('must not submit')
      },
      async discard() {}
    },
    { loadZcashTransactions: async () => [tx] }
  )
  await monitor.restorePendingZcashSwaps([scope])
  tx.quoteBinding.quoteHandle = 'rhea-quote:another'
  await monitor.check(values.get('rhea_swap_pending_transactions')[0])
  assert.equal(tx.status, 'pending')
  assert.equal(values.get('rhea_swap_pending_transactions').length, 0)
})

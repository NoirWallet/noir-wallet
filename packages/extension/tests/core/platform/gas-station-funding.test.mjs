import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import {
  calculateGasFunding,
  calculateNearGasFunding
} from '../../../src/services/gas-station/requirement.ts'
import {
  defaultGasPayer,
  resolveGasStationFamily,
  supportsGasStation,
  swapFormStationPaysGas
} from '../../../src/services/gas-station/dispatch.ts'
import { previewGasFunding } from '../../../src/services/gas-station/funding.ts'
import { getFundedTransfer } from '../../../src/services/gas-station/funding-client.ts'
import {
  requestGas,
  waitForGasSettlement,
  gasRequestPollDelay
} from '../../../src/services/gas-station/request-gas.ts'
import {
  exceedsGasStationBalance,
  feeGwei,
  fixedFour,
  gasTokenUsd,
  indicativeFreezeUsd,
  referenceTierFreezeUsd
} from '../../../src/services/gas-station/fee-display.ts'
import { resolveGasPayerBalanceNotice } from '../../../src/popup/pages/gas-station/gas-panel/balance-notice.ts'
import { createEvmGasStationPreview } from '../../../src/popup/pages/gas-station/gas-panel/evm.ts'
import { openEvmGasStationReview } from '../../../src/services/gas-station/review.ts'
import { confirmWithGasStation } from '../../../src/services/gas-station/confirm.ts'
import { gasStationSubmissionCopy } from '../../../src/popup/pages/gas-station/gas-panel/submission.ts'
import {
  ensureGasStationAddressBound,
  ensureGasStationDepositBindings
} from '../../../src/services/gas-station/ensure-binding.ts'
import {
  gasStationBalanceScope,
  useGasStationBindingStore,
  useGasStationChainStore
} from '../../../src/store/gas-station-store.ts'
function catalogChain(chain, chainId, extras = {}) {
  return {
    chain,
    chain_family: 'evm',
    chain_id: chainId,
    native_symbol: 'ETH',
    native_decimals: 18,
    deposit_address: '',
    enabled: true,
    deposit_enabled: false,
    gas_enabled: true,
    withdraw_enabled: true,
    gas_min_amount: '0',
    gas_max_amount: '0',
    withdraw_max_usd: '100',
    freeze_buffer_rate: '0.02',
    service_fee_rate: '0.01',
    tokens: [],
    ...extras
  }
}

const gasStationCatalog = [
  catalogChain('eth', 1, { gas_min_amount: '10', gas_max_amount: '30' }),
  catalogChain('bnb', 56),
  catalogChain('base', 8453),
  catalogChain('op', 10),
  catalogChain('near', 0, {
    chain_family: 'near',
    native_symbol: 'NEAR',
    native_decimals: 24,
    gas_min_amount: '1',
    gas_max_amount: '100000000000000000000000000'
  })
]

test('fee payer balance notices distinguish native gas from Gas Station funding', () => {
  const base = {
    payer: 'token',
    nativeSymbol: 'BNB',
    nativeAvailableRaw: '0',
    feeRaw: '100',
    stationAvailable: null,
    stationFreezeUsd: null
  }
  assert.equal(resolveGasPayerBalanceNotice(base), 'Insufficient BNB balance')
  assert.equal(
    resolveGasPayerBalanceNotice({ ...base, stationAvailable: '0' }),
    'Insufficient BNB balance. Gas Station balance is also insufficient.'
  )
  assert.equal(
    resolveGasPayerBalanceNotice({ ...base, stationAvailable: '0.5', stationFreezeUsd: '0.6' }),
    'Insufficient BNB balance. Gas Station balance is also insufficient.'
  )
  assert.equal(
    resolveGasPayerBalanceNotice({ ...base, stationAvailable: '1', stationFreezeUsd: '0.6' }),
    'Insufficient BNB balance'
  )
  assert.equal(
    resolveGasPayerBalanceNotice({ ...base, payer: 'station', stationAvailable: '0' }),
    'No balance in the Gas Station'
  )
  assert.equal(
    resolveGasPayerBalanceNotice({
      ...base,
      payer: 'station',
      stationAvailable: '0.5',
      stationFreezeUsd: '0.6'
    }),
    'Insufficient Gas Station balance'
  )
  assert.equal(
    resolveGasPayerBalanceNotice({
      ...base,
      payer: 'station',
      stationAvailable: '1',
      stationFreezeUsd: '0.6'
    }),
    null
  )
  assert.equal(resolveGasPayerBalanceNotice({ ...base, feeRaw: null }), null)
  assert.equal(
    resolveGasPayerBalanceNotice({ ...base, nativeAvailableRaw: '100', l1FeeWei: '1' }),
    'Insufficient BNB balance'
  )
  assert.equal(
    resolveGasPayerBalanceNotice({
      ...base,
      payer: 'station',
      nativeAvailableRaw: null,
      stationAvailable: '0'
    }),
    'No balance in the Gas Station'
  )
})

test('Gas Station fee display rounds rates and USD to four decimals without floating-point loss', () => {
  assert.equal(feeGwei('23190000000000', '100000'), '0.2319 Gwei')
  assert.equal(feeGwei('1', '21000'), '0.0000 Gwei')
  assert.equal(gasTokenUsd('1250000000000000', 18, '3500.12345'), '4.3751543125')
  assert.equal(gasTokenUsd('9007199254740993', 18, '1'), '0.009007199254740993')
  assert.equal(fixedFour('0.025249'), '0.0252')
  const quote = {
    price: '2',
    estimated_freeze_usd: '0.0252',
    freeze_buffer_rate: '0.02',
    service_fee_rate: '0.01'
  }
  assert.equal(indicativeFreezeUsd('20000000000000000', '10000000000000000', quote, 18), '0.0458')
  assert.equal(indicativeFreezeUsd('5000000000000000', '10000000000000000', quote, 18), '0.0149')
  const reference = referenceTierFreezeUsd(
    '10000000000000000',
    '10000000000000000',
    null,
    quote,
    18
  )
  assert.equal(reference, quote.estimated_freeze_usd)
  assert.equal(
    referenceTierFreezeUsd('20000000000000000', '10000000000000000', null, quote, 18),
    indicativeFreezeUsd('24000000000000000', '12000000000000000', quote, 18)
  )
  assert.equal(referenceTierFreezeUsd('invalid', '100', null, quote, 18), null)
  assert.equal(exceedsGasStationBalance('0.0253', '0.0252'), true)
  assert.equal(exceedsGasStationBalance('0.0252', '0.0252'), false)
})

test('Gas Station tier amounts do not inherit the currently selected fee', () => {
  const input = {
    walletId: 'wallet',
    accountId: 'account',
    networkMode: 'mainnet',
    chainId: 'eip155:1',
    feeSelection: { kind: 'tier', tier: 'fast' },
    feePreview: {
      amountRaw: '500',
      loading: false,
      details: { tierMaximumFeeWei: { low: '100', standard: '200', fast: '300' } }
    },
    nativeDecimals: 18,
    nativeSymbol: 'ETH',
    payer: 'station',
    onPayerChange: () => undefined,
    onSelectSpeed: () => undefined,
    onFeeSelectionChange: () => undefined,
    chains: gasStationCatalog
  }
  const preview = createEvmGasStationPreview(input)
  assert.equal(preview.operation.amount, '500')
  assert.deepEqual(preview.fee.tierAmounts, { low: '100', standard: '200', fast: '300' })
})

test('Gas Station funds the full network fee regardless of native balance and never covers principal', () => {
  assert.equal(
    calculateGasFunding({ nativeBalance: '105', nativePrincipal: '100', maximumNetworkFee: '20' }),
    '24'
  )
  assert.equal(
    calculateGasFunding({ nativeBalance: '120', nativePrincipal: '100', maximumNetworkFee: '20' }),
    '24'
  )
  assert.equal(
    calculateGasFunding({
      nativeBalance: '9007199254740993',
      nativePrincipal: '0',
      maximumNetworkFee: '20'
    }),
    '24'
  )
  assert.throws(
    () =>
      calculateGasFunding({ nativeBalance: '99', nativePrincipal: '100', maximumNetworkFee: '20' }),
    /principal/
  )
  assert.equal(
    calculateNearGasFunding({
      nativeBalance: '1000',
      nativePrincipal: '0',
      maximumNetworkFee: '20',
      storageReserve: '100',
      attachedDeposits: '1'
    }),
    '125'
  )
  assert.equal(
    calculateNearGasFunding({
      nativeBalance: '2000',
      nativePrincipal: '500',
      maximumNetworkFee: '20',
      storageReserve: '100',
      attachedDeposits: '1250000000000000000001'
    }),
    '1250000000000000000125'
  )
  assert.throws(
    () =>
      calculateNearGasFunding({
        nativeBalance: '99',
        nativePrincipal: '100',
        maximumNetworkFee: '20',
        storageReserve: '100',
        attachedDeposits: '1'
      }),
    /principal/
  )
  assert.equal(resolveGasStationFamily('eip155:1', gasStationCatalog), 'evm')
  assert.equal(resolveGasStationFamily('eip155:8453', gasStationCatalog), 'evm')
  assert.equal(resolveGasStationFamily('solana:mainnet', gasStationCatalog), null)
  assert.equal(
    supportsGasStation(
      { chainId: 'eip155:1', family: 'evm', sourceDomain: 'public' },
      gasStationCatalog
    ),
    true
  )
  assert.equal(
    supportsGasStation(
      { chainId: 'eip155:56', family: 'evm', sourceDomain: 'private' },
      gasStationCatalog
    ),
    true
  )
  assert.equal(
    supportsGasStation(
      { chainId: 'eip155:1', family: 'evm', sourceDomain: 'shield' },
      gasStationCatalog
    ),
    false
  )
  assert.equal(
    supportsGasStation(
      { chainId: 'eip155:8453', family: 'evm', sourceDomain: 'public' },
      gasStationCatalog
    ),
    true
  )
  assert.equal(
    supportsGasStation(
      { chainId: 'eip155:10', family: 'evm', sourceDomain: 'public' },
      gasStationCatalog
    ),
    false
  )
  assert.equal(
    supportsGasStation({ chainId: 'solana:mainnet', family: 'solana' }, gasStationCatalog),
    false
  )
  assert.equal(
    supportsGasStation(
      { chainId: 'near:mainnet', family: 'near', sourceDomain: 'public' },
      gasStationCatalog
    ),
    true
  )
  assert.equal(
    supportsGasStation(
      { chainId: 'near:mainnet', family: 'near', sourceDomain: 'private' },
      gasStationCatalog
    ),
    true
  )
  assert.equal(
    supportsGasStation(
      { chainId: 'near:mainnet', family: 'near', sourceDomain: 'shield' },
      gasStationCatalog
    ),
    false
  )
  assert.equal(supportsGasStation({}, gasStationCatalog), false)
  assert.equal(
    supportsGasStation({ chainId: 'eip155:1', family: 'evm', sourceDomain: 'public' }, null),
    false
  )
  assert.equal(defaultGasPayer({ priority: false, supported: true }), 'token')
  assert.equal(defaultGasPayer({ priority: true, supported: false }), 'token')
  assert.equal(defaultGasPayer({ priority: true, supported: true }), 'station')
  assert.equal(defaultGasPayer({ priority: false, supported: false }), 'token')
  assert.equal(swapFormStationPaysGas({ supported: true, payer: 'token' }), false)
  assert.equal(swapFormStationPaysGas({ supported: true, payer: 'station' }), true)
  assert.equal(swapFormStationPaysGas({ supported: false, payer: 'station' }), false)
  const draft = {
    intentKey: 'send:1',
    sourceAddress: '0xabc',
    nativeBalance: '105',
    nativePrincipal: '100',
    maximumNetworkFee: '20',
    chainId: 'eip155:1',
    feeKey: 'send:1:fast',
    chains: gasStationCatalog
  }
  const opened = openEvmGasStationReview(draft)
  assert.equal(opened.ok, true)
  if (opened.ok) {
    assert.deepEqual(opened.review, {
      intentKey: 'send:1',
      chainId: 'eip155:1',
      chain: 'eth',
      sourceAddress: '0xabc',
      feeRaw: '24',
      feeKey: 'send:1:fast'
    })
  }
  for (const change of [
    { nativeBalance: '99' },
    { chainId: 'eip155:10' },
    { chains: undefined },
    { maximumNetworkFee: '0' }
  ]) {
    assert.equal(openEvmGasStationReview({ ...draft, ...change }).ok, false)
  }
  const baseOpened = openEvmGasStationReview({
    intentKey: 'send:base',
    sourceAddress: '0xabc',
    nativeBalance: '105',
    nativePrincipal: '100',
    maximumNetworkFee: '20',
    l1FeeWei: '3',
    chainId: 'eip155:8453',
    feeKey: 'send:base:fast',
    chains: gasStationCatalog
  })
  assert.equal(baseOpened.ok, true)
  if (baseOpened.ok) {
    assert.equal(baseOpened.review.chain, 'base')
    assert.equal(baseOpened.review.feeRaw, '28')
  }
})

const stationContinuation = {
  kind: 'public-send',
  assetId: 'eip155:1/slip44:60',
  recipient: '0xabc',
  amountRaw: '1',
  feeSelection: { kind: 'tier', tier: 'fast' },
  sourceAddress: '0xabc'
}
const stationActivity = {
  kind: 'transfer',
  senderAddress: '0xabc',
  recipientAddress: '0xabc',
  recipientChainId: 'eip155:1',
  assetId: 'eip155:1/slip44:60',
  amountRaw: '1',
  feeAssetId: 'eip155:1/slip44:60',
  feeLimitRaw: '1'
}
const signedGasRequest = async () => ({ time: 1, signature: 'sig' })

test('Gas Station confirm continues token payers and funds station payers only when the fee key matches', async () => {
  useGasStationChainStore.getState().setChains('mainnet', gasStationCatalog)
  let continued = 0
  const token = await confirmWithGasStation({
    payer: 'token',
    chainId: 'eip155:1',
    review: null,
    openReview: () => ({ ok: false, error: 'unused' }),
    fund: async () => {
      throw new Error('token payer must not fund')
    },
    feeKey: 'send:1:fast',
    continuation: stationContinuation,
    activity: stationActivity,
    expiresAt: 1,
    continue: async () => {
      continued += 1
    },
    describeError: () => 'failed'
  })
  assert.equal(token.error, null)
  assert.equal(continued, 1)

  const review = {
    intentKey: 'send:1',
    chainId: 'eip155:1',
    chain: 'eth',
    sourceAddress: '0xabc',
    feeRaw: '20',
    feeKey: 'send:1:fast'
  }
  const funded = []
  const station = await confirmWithGasStation({
    payer: 'station',
    chainId: 'eip155:1',
    review,
    openReview: () => ({ ok: true, review }),
    fund: async request => {
      funded.push(request.feeKey)
      if (request.review.feeKey !== request.feeKey) {
        return { error: 'The transaction changed. Refresh the Gas Station quote.' }
      }
      await request.continue()
      return { error: null }
    },
    feeKey: 'send:1:fast',
    continuation: stationContinuation,
    activity: stationActivity,
    expiresAt: 1,
    continue: async () => {
      continued += 1
    },
    describeError: () => 'failed'
  })
  assert.equal(station.error, null)
  assert.equal(continued, 2)
  assert.deepEqual(funded, ['send:1:fast'])

  const stale = await confirmWithGasStation({
    payer: 'station',
    chainId: 'eip155:1',
    review,
    openReview: () => ({ ok: true, review }),
    fund: async request => {
      if (request.review.feeKey !== request.feeKey) {
        return { error: 'The transaction changed. Refresh the Gas Station quote.' }
      }
      await request.continue()
      return { error: null }
    },
    feeKey: 'send:1:standard',
    continuation: stationContinuation,
    activity: stationActivity,
    expiresAt: 1,
    continue: async () => {
      continued += 1
    },
    describeError: () => 'failed'
  })
  assert.equal(stale.error, 'The transaction changed. Refresh the Gas Station quote.')
  assert.equal(continued, 2)
  assert.deepEqual(gasStationSubmissionCopy('funding', 'SENT'), {
    submissionTitle: 'Requesting gas',
    submissionDescription: 'Sent, waiting for confirmation'
  })
  assert.deepEqual(gasStationSubmissionCopy('funding', 'PENDING'), {
    submissionTitle: 'Requesting gas',
    submissionDescription: 'Processing'
  })
  assert.equal(gasStationSubmissionCopy('submitting', 'SETTLED'), undefined)
})

test('Gas Station quote requests only the chain and amount', async () => {
  const calls = []
  const request = { chain: 'eth', amount: '20' }
  const api = {
    quote: async (chain, amount) => {
      calls.push([chain, amount])
      return {
        price: '1',
        price_time: 1,
        amount_usd: '1',
        freeze_buffer_rate: '0',
        service_fee_rate: '0',
        estimated_freeze_usd: '1'
      }
    }
  }
  assert.equal((await previewGasFunding(request, () => request, api)).estimated_freeze_usd, '1')
  assert.deepEqual(calls, [['eth', '24']])
  await assert.rejects(
    previewGasFunding(request, () => ({ chain: 'eth', amount: '21' }), api),
    /changed/
  )
})

test('Gas request polling continues only after SETTLED and reuses the supplied key', async () => {
  assert.equal(gasRequestPollDelay(0, 2_500), 2_500)
  assert.equal(gasRequestPollDelay(0, 180_001), 15_000)
  const statuses = ['PENDING', 'SENT', 'SETTLED']
  let reads = 0
  let continued = 0
  const keys = []
  const api = {
    createGasRequest: async body => {
      keys.push(body.idempotency_key)
      return { id: '9', status: 'PENDING' }
    },
    gasRequest: async () => ({ status: statuses[reads++ % statuses.length], error: null })
  }
  const input = {
    api,
    request: {
      idempotency_key: 'same-key',
      chain: 'eth',
      recipient: '0xabc',
      amount: '20',
      time: 1,
      signature: 'sig'
    },
    signal: new AbortController().signal,
    wait: async () => {}
  }
  const onFunded = () => {
    continued += 1
  }
  await requestGas(input).then(onFunded)
  await requestGas(input).then(onFunded)
  assert.equal(continued, 2)
  assert.deepEqual(keys, ['same-key', 'same-key'])
  assert.equal(reads, 6)
})

test('Gas request terminal failures do not continue the transaction', async () => {
  for (const status of ['RELEASED', 'REJECTED', 'FAILED']) {
    let continued = 0
    await assert.rejects(
      requestGas({
        api: {
          createGasRequest: async () => ({ id: '9', status: 'PENDING' }),
          gasRequest: async () => ({
            status,
            error: status === 'REJECTED' || status === 'FAILED' ? 'Recipient is not bound' : null
          })
        },
        request: {
          idempotency_key: 'once',
          chain: 'eth',
          recipient: '0xabc',
          amount: '20',
          time: 1,
          signature: 'sig'
        },
        signal: new AbortController().signal,
        wait: async () => {}
      }).then(() => {
        continued += 1
      }),
      status === 'RELEASED' ? /released/ : /not bound/
    )
    assert.equal(continued, 0)
  }
})

test('An aborted gas request does not continue the transaction', async () => {
  let continued = 0
  const controller = new AbortController()
  await assert.rejects(
    requestGas({
      api: {
        createGasRequest: async () => ({ id: '9', status: 'PENDING' }),
        gasRequest: async () => ({ status: 'SETTLED', error: null })
      },
      request: {
        idempotency_key: 'once',
        chain: 'eth',
        recipient: '0xabc',
        amount: '20',
        time: 1,
        signature: 'sig'
      },
      signal: controller.signal,
      wait: async () => {
        controller.abort()
      }
    }).then(() => {
      continued += 1
    })
  )
  assert.equal(continued, 0)
})

test('a locked wallet pauses gas settlement before querying the pending request', async () => {
  let unlocked = true
  let reads = 0
  const result = await waitForGasSettlement({
    api: {
      gasRequest: async () => {
        reads += 1
        return { status: 'SETTLED' }
      }
    },
    request: { id: '9', status: 'PENDING' },
    wait: async () => {
      unlocked = false
    },
    canPoll: async () => unlocked
  })
  assert.equal(result, 'paused')
  assert.equal(reads, 0)
})

test('Gas Station reuses a cached address binding and binds only when the account is unbound', async () => {
  const scope = gasStationBalanceScope('mainnet', 'wallet-1', 'account-1')
  const address = '0xAbCd000000000000000000000000000000000001'
  const normalized = address.toLowerCase()
  const store = useGasStationBindingStore.getState()
  try {
    store.setVerifiedBinding(scope, 'evm', normalized)
    let lookups = 0
    let binds = 0
    const cached = await ensureGasStationAddressBound({
      scope,
      family: 'evm',
      address,
      api: {
        bindings: async () => {
          lookups += 1
          return { supported_families: ['evm'], items: [] }
        }
      },
      bindAddress: async () => {
        binds += 1
      }
    })
    assert.equal(cached, normalized)
    assert.equal(lookups, 0)
    assert.equal(binds, 0)

    store.clearVerifiedBindings()
    const alreadyBound = await ensureGasStationAddressBound({
      scope,
      family: 'evm',
      address,
      api: {
        bindings: async requested => {
          lookups += 1
          assert.deepEqual(requested, [`evm:${normalized}`])
          return {
            supported_families: ['evm'],
            items: [{ chain_family: 'evm', address: normalized, bound: true }]
          }
        }
      },
      bindAddress: async () => {
        binds += 1
      }
    })
    assert.equal(alreadyBound, normalized)
    assert.equal(lookups, 1)
    assert.equal(binds, 0)
    assert.equal(store.hasVerifiedBinding(scope, 'evm', normalized), true)

    store.clearVerifiedBindings()
    const bound = await ensureGasStationAddressBound({
      scope,
      family: 'evm',
      address,
      api: {
        bindings: async () => {
          lookups += 1
          return {
            supported_families: ['evm'],
            items: [{ chain_family: 'evm', address: normalized, bound: false }]
          }
        }
      },
      bindAddress: async (family, boundAddress) => {
        binds += 1
        assert.equal(family, 'evm')
        assert.equal(boundAddress, normalized)
      }
    })
    assert.equal(bound, normalized)
    assert.equal(lookups, 2)
    assert.equal(binds, 1)
    assert.equal(store.hasVerifiedBinding(scope, 'evm', normalized), true)

    store.clearVerifiedBindings()
    await assert.rejects(
      ensureGasStationAddressBound({
        scope,
        family: 'evm',
        address,
        api: {
          bindings: async () => ({
            supported_families: ['evm'],
            items: [{ chain_family: 'evm', address: normalized, bound: false }]
          })
        },
        bindAddress: async () => {
          throw new Error('bind failed')
        }
      }),
      /bind failed/
    )
    assert.equal(store.hasVerifiedBinding(scope, 'evm', normalized), false)
  } finally {
    useGasStationBindingStore.getState().clearVerifiedBindings()
  }
})

test('Gas Station deposits bind primary credit for every payer and only bind refunds for the signing wallet', async () => {
  const refund = { family: 'evm', address: '0x' + 'ab'.repeat(20) }
  const credit = { family: 'evm', address: '0x' + '12'.repeat(20) }
  const store = useGasStationBindingStore.getState()
  const requests = []
  const bind = (walletId, source) =>
    ensureGasStationDepositBindings({
      mainKeyDomainId: 'wallet-1',
      keyDomainId: walletId,
      scope: gasStationBalanceScope('mainnet', walletId, 'account-1'),
      refund: source,
      credit,
      api: { bindings: async () => ({ supported_families: ['evm'], items: [] }) },
      bindAddress: async (family, address, _failure, primary) => {
        requests.push({ family, address, primary })
      }
    })
  try {
    store.clearVerifiedBindings()
    await bind('wallet-other', refund)
    assert.deepEqual(requests.splice(0), [{ ...credit, primary: true }])
    await bind('wallet-1', refund)
    assert.deepEqual(requests.splice(0), [
      { ...refund, primary: false },
      { ...credit, primary: true }
    ])
    store.clearVerifiedBindings()
    await bind('wallet-1', credit)
    assert.deepEqual(requests, [{ ...credit, primary: false }])
  } finally {
    store.clearVerifiedBindings()
  }
})

test('a stale Gas Station credit check cannot authorize or cache a binding', async () => {
  const scope = gasStationBalanceScope('mainnet', 'wallet-other', 'account-1')
  const credit = { family: 'near', address: 'primary.near' }
  let current = true
  await assert.rejects(
    ensureGasStationDepositBindings({
      mainKeyDomainId: 'wallet-1',
      keyDomainId: 'wallet-other',
      scope,
      credit,
      refund: null,
      isCurrent: () => current,
      api: {
        bindings: async () => {
          current = false
          return { supported_families: ['near'], items: [] }
        }
      },
      bindAddress: async () => assert.fail('stale binding')
    }),
    /Active account changed/
  )
  assert.equal(
    useGasStationBindingStore.getState().hasVerifiedBinding(scope, credit.family, credit.address),
    false
  )
})

test('Gas Station ZEC binding queries the lowercase compressed identity pubkey', async () => {
  const address = '02' + 'AB'.repeat(32)
  const normalized = address.toLowerCase()
  const scope = 'mainnet:wallet-1:account-1'
  const store = useGasStationBindingStore.getState()
  try {
    store.clearVerifiedBindings()
    let queried = ''
    await ensureGasStationAddressBound({
      scope,
      family: 'zec',
      address,
      api: {
        bindings: async keys => {
          queried = keys[0]
          return {
            supported_families: ['zec'],
            items: [{ chain_family: 'zec', address: normalized, bound: true }]
          }
        }
      },
      bindAddress: async () => {
        throw new Error('unexpected bind')
      }
    })
    assert.equal(queried, `zec:${normalized}`)
    assert.equal(store.hasVerifiedBinding(scope, 'zec', normalized), true)
    await assert.rejects(
      ensureGasStationAddressBound({
        scope,
        family: 'zec',
        address: 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F',
        api: {
          bindings: async () => {
            throw new Error('unexpected lookup')
          }
        }
      }),
      /ZEC Gas Station address unavailable/
    )
  } finally {
    store.clearVerifiedBindings()
  }
})

async function verifyGasStationFundingContinuation(failWriteAt) {
  const { InMemoryTransactionRepository } =
    await import('../../../src/infrastructure/persistence/repositories/in-memory-transaction-repository.ts')
  const { GasStationFundingCoordinator } =
    await import('../../../src/background/gas-station/gas-station-funding-coordinator.ts')
  const repository = new InMemoryTransactionRepository()
  const stored = new Map()
  const { initialStatus, failedWriteStatus, expectedWriteFailures } = {
    'initial-settlement': {
      initialStatus: 'SETTLED',
      failedWriteStatus: 'SETTLED',
      expectedWriteFailures: 2
    },
    'polled-progress': {
      initialStatus: 'PENDING',
      failedWriteStatus: 'SENT',
      expectedWriteFailures: 1
    },
    'polled-settlement': {
      initialStatus: 'SENT',
      failedWriteStatus: 'SETTLED',
      expectedWriteFailures: 1
    }
  }[failWriteAt] ?? { initialStatus: 'SETTLED', expectedWriteFailures: 0 }
  let writeFailures = 0
  const storage = {
    async get(key) {
      return { [key]: stored.get(key) }
    },
    async set(value) {
      if (
        failedWriteStatus &&
        writeFailures < expectedWriteFailures &&
        Object.values(value).some(tasks => tasks.some(task => task.gasStatus === failedWriteStatus))
      ) {
        writeFailures += 1
        throw new Error('Temporary task storage failure')
      }
      for (const [key, entry] of Object.entries(value)) stored.set(key, entry)
    }
  }
  const continued = []
  let releaseContinue
  const continueGate = new Promise(resolve => {
    releaseContinue = resolve
  })
  let createdIds = 0
  const submittedKeys = []
  const polledRequestIds = []
  const scope = { network: 'mainnet', keyDomainId: 'wallet', accountId: 'account' }
  const activityScope = { keyDomainId: 'wallet', accountId: 'account' }
  const coordinator = new GasStationFundingCoordinator({
    network: 'mainnet',
    repository,
    readActiveScope: async () => scope,
    readUnlockEpoch: async () => 'epoch',
    isUnlocked: async () => true,
    isUnavailable: () => false,
    apiFor: () => ({
      createGasRequest: async request => {
        submittedKeys.push(request.idempotency_key)
        return { id: 'gas-1', status: initialStatus }
      },
      gasRequest: async id => {
        polledRequestIds.push(id)
        if (failWriteAt === 'polled-progress' && polledRequestIds.length === 1) {
          return { id, status: 'SENT', error: null, tx_hash: null }
        }
        return { id, status: 'SETTLED', error: null, tx_hash: `0x${'a'.repeat(64)}` }
      }
    }),
    signGasRequest: signedGasRequest,
    now: () => 1_000,
    createId: () => `task-${++createdIds}`,
    storage,
    continueTask: async task => {
      await continueGate
      continued.push([task.gasRequestId, task.idempotencyKey])
      return { kind: 'public-send', transactionId: task.transactionId, status: 'broadcast' }
    }
  })
  const input = {
    chainId: 'eip155:1',
    chain: 'eth',
    recipient: '0xabc',
    amount: '20',
    intentKey: 'send:1',
    expiresAt: 2_000,
    continuation: { ...stationContinuation, recipient: '0xdef' },
    activity: stationActivity
  }
  const [started, duplicate] = failWriteAt
    ? [await coordinator.start(input), await coordinator.start(input)]
    : await Promise.all([coordinator.start(input), coordinator.start(input)])
  assert.equal(duplicate.id, started.id)
  const graphs = await repository.list({ scope: activityScope })
  assert.equal(graphs.length, 1)
  assert.equal(graphs[0].root.status, 'created')
  releaseContinue()
  await coordinator.resume()
  if (failWriteAt === 'initial-settlement' || failWriteAt === 'polled-settlement') {
    const pending = await coordinator.get(started.id)
    assert.equal(pending.status, 'funding')
    assert.equal(pending.gasRequestId, failWriteAt === 'initial-settlement' ? null : 'gas-1')
    assert.equal(continued.length, 0)
    const retried = await coordinator.start(input)
    assert.equal(retried.id, started.id)
    await coordinator.resume()
  }
  await coordinator.resume()
  const expectedPollCount = failWriteAt?.startsWith('polled-') ? 2 : 1
  assert.equal(writeFailures, expectedWriteFailures)
  assert.deepEqual(polledRequestIds, Array(expectedPollCount).fill('gas-1'))
  assert.deepEqual(submittedKeys, [started.idempotencyKey])
  assert.deepEqual(continued, [['gas-1', started.idempotencyKey]])
  const completed = await coordinator.get(started.id)
  assert.equal(completed.status, 'completed')
  assert.equal(getFundedTransfer(completed)?.graph.root.id, started.transactionId)
  assert.equal(completed.gasTxHash, `0x${'a'.repeat(64)}`)
}

test('Concurrent gas requests for one intent create one Activity record and continue after the popup is gone', async () => {
  await verifyGasStationFundingContinuation()
})

test('Request gas resumes the same payment after a temporary settlement write failure', async () => {
  await verifyGasStationFundingContinuation('polled-settlement')
})

test('Request gas preserves an immediately settled payment when the receipt write fails', async () => {
  await verifyGasStationFundingContinuation('initial-settlement')
})

test('Request gas keeps polling the same payment when a progress write fails', async () => {
  await verifyGasStationFundingContinuation('polled-progress')
})

test('Request gas signs an unbound recipient instead of checking or binding the address', async () => {
  const { InMemoryTransactionRepository } =
    await import('../../../src/infrastructure/persistence/repositories/in-memory-transaction-repository.ts')
  const { GasStationFundingCoordinator } =
    await import('../../../src/background/gas-station/gas-station-funding-coordinator.ts')
  const stored = new Map()
  const storage = {
    async get(key) {
      return { [key]: stored.get(key) }
    },
    async set(value) {
      for (const [key, entry] of Object.entries(value)) stored.set(key, entry)
    }
  }
  let submitted = 0
  let submittedRecipient = ''
  let submittedSignature = ''
  const scope = { network: 'mainnet', keyDomainId: 'wallet', accountId: 'child' }
  const coordinator = new GasStationFundingCoordinator({
    network: 'mainnet',
    repository: new InMemoryTransactionRepository(),
    readActiveScope: async () => scope,
    readUnlockEpoch: async () => 'epoch',
    isUnlocked: async () => true,
    isUnavailable: () => false,
    apiFor: () => ({
      createGasRequest: async input => {
        submitted++
        submittedRecipient = input.recipient
        submittedSignature = input.signature
        return { id: 'gas', status: 'SETTLED' }
      },
      gasRequest: async () => ({ id: 'gas', status: 'SETTLED', error: null, tx_hash: null })
    }),
    signGasRequest: async input => {
      assert.equal(input.recipient, '0x' + 'ab'.repeat(20))
      assert.equal(input.amount, '20')
      assert.equal(input.chain, 'eth')
      return { time: 1, signature: 'unbound-sig' }
    },
    now: () => 1_000,
    createId: () => crypto.randomUUID(),
    storage,
    continueTask: async task => ({
      kind: 'public-send',
      transactionId: task.transactionId,
      status: 'broadcast'
    })
  })
  const task = await coordinator.start({
    chainId: 'eip155:1',
    chain: 'eth',
    recipient: '0x' + 'ab'.repeat(20),
    amount: '20',
    intentKey: 'child-send',
    expiresAt: 2_000,
    continuation: stationContinuation,
    activity: stationActivity
  })
  await coordinator.resume()
  const completed = await coordinator.get(task.id)
  assert.equal(completed.status, 'completed')
  assert.equal(submitted, 1)
  assert.equal(submittedRecipient, '0x' + 'ab'.repeat(20))
  assert.equal(submittedSignature, 'unbound-sig')
})

test('Request gas marks the same Activity record failed when gas is released', async () => {
  const { InMemoryTransactionRepository } =
    await import('../../../src/infrastructure/persistence/repositories/in-memory-transaction-repository.ts')
  const { GasStationFundingCoordinator } =
    await import('../../../src/background/gas-station/gas-station-funding-coordinator.ts')
  const repository = new InMemoryTransactionRepository()
  const stored = new Map()
  const storage = {
    async get(key) {
      return { [key]: stored.get(key) }
    },
    async set(value) {
      for (const [key, entry] of Object.entries(value)) stored.set(key, entry)
    }
  }
  let continued = false
  let createdIds = 0
  const scope = { network: 'mainnet', keyDomainId: 'wallet', accountId: 'account' }
  const activityScope = { keyDomainId: 'wallet', accountId: 'account' }
  const coordinator = new GasStationFundingCoordinator({
    network: 'mainnet',
    repository,
    readActiveScope: async () => scope,
    readUnlockEpoch: async () => 'epoch',
    isUnlocked: async () => true,
    isUnavailable: () => false,
    apiFor: () => ({
      createGasRequest: async () => ({ id: 'gas-2', status: 'RELEASED' }),
      gasRequest: async () => ({ id: 'gas-2', status: 'RELEASED', error: null })
    }),
    signGasRequest: signedGasRequest,
    continueTask: async () => {
      continued = true
      assert.fail('Released gas must not continue the transaction')
    },
    now: () => 1_000,
    createId: () => `task-fail-${++createdIds}`,
    storage
  })
  const started = await coordinator.start({
    chainId: 'eip155:1',
    chain: 'eth',
    recipient: '0xabc',
    amount: '20',
    intentKey: 'send:2',
    expiresAt: 2_000,
    continuation: stationContinuation,
    activity: stationActivity
  })
  await coordinator.resume()
  const task = await coordinator.get(started.id)
  assert.equal(continued, false)
  assert.equal(task.status, 'failed')
  const graphs = await repository.list({ scope: activityScope })
  assert.equal(graphs.length, 1)
  assert.equal(graphs[0].root.status, 'failed')
})

async function gasStationSwapFixture() {
  const { continueGasStationFunding } =
    await import('../../../src/background/gas-station/gas-station-funding-continuation.ts')
  const owner = `0x${'2'.repeat(40)}`
  const token = `0x${'3'.repeat(40)}`
  const target = `0x${'4'.repeat(40)}`
  const approvalId = 'transaction:evm:approval'
  const binding = {
    schemaVersion: 1,
    provider: 'rhea-cross-chain-dex',
    kind: 'swap',
    quoteHandle: 'rhea-quote:incognito',
    executionId: 'execution:incognito',
    router: 'test-router',
    sourceTarget: target,
    sender: owner,
    originAmountRaw: '1000',
    expiresAt: 10_000,
    isCrossChain: false,
    origin: {
      chainId: 'eip155:1',
      assetId: `eip155:1/erc20:${token}`,
      protocolChainId: '1',
      protocolAssetId: token
    },
    destination: {
      chainId: 'eip155:1',
      assetId: 'eip155:1/slip44:60',
      protocolChainId: '1',
      protocolAssetId: 'native',
      recipient: owner,
      expectedAmountRaw: '900',
      minimumAmountRaw: '850'
    }
  }
  const calls = []
  const fixture = {
    task: {
      id: 'gas-task',
      idempotencyKey: 'gas-key',
      network: 'mainnet',
      keyDomainId: 'wallet',
      accountId: 'account',
      unlockEpoch: 'epoch',
      chainId: 'eip155:1',
      chain: 'eth',
      recipient: owner,
      amount: '20',
      intentKey: binding.quoteHandle,
      expiresAt: 10_000,
      transactionId: 'transaction:evm:gas-station',
      segmentId: 'segment:evm:gas-station',
      continuation: {
        kind: 'swap',
        quoteHandle: binding.quoteHandle,
        binding,
        executionMode: 'private',
        feeSelection: { kind: 'tier', tier: 'standard' },
        allowCombinedApproval: true,
        approvalMode: 'combined',
        sourceChainId: 'eip155:1',
        sourceAssetId: binding.origin.assetId,
        sourceAddress: owner,
        sourceAssetKind: 'token',
        nativeBalanceRaw: '0',
        amountIn: '1000',
        destinationAssetId: binding.destination.assetId,
        recipientAddress: owner,
        destinationMode: 'main',
        customRecipient: false
      },
      activity: {
        kind: 'swap',
        senderAddress: owner,
        recipientAddress: owner,
        recipientChainId: 'eip155:1',
        assetId: binding.origin.assetId,
        amountRaw: '1000',
        feeAssetId: 'eip155:1/slip44:60',
        feeLimitRaw: '20'
      },
      createdAt: 1,
      updatedAt: 1,
      status: 'submitting',
      gasStatus: 'SETTLED',
      gasRequestId: 'gas-1',
      error: null,
      result: null
    },
    deps: {
      now: () => 1_000,
      isUnlocked: async () => true,
      readActiveScope: async () => ({
        network: 'mainnet',
        keyDomainId: 'wallet',
        accountId: 'account'
      }),
      router: () => ({
        recoverFundedTransfer: async () => null,
        getTokenAllowance: async (_chain, _token, _spender, allowanceOwner, mode) => {
          assert.equal(allowanceOwner, owner)
          assert.equal(mode, 'private')
          return '0'
        },
        prepareContractCall: async (_intent, _fee, reviewedBinding, mode) => {
          assert.equal(reviewedBinding, undefined)
          assert.equal(mode, 'private')
          calls.push('prepare-approval')
          return {
            graph: { root: { id: approvalId } },
            review: {
              payloadFingerprint: { digestHex: 'a'.repeat(64) },
              summary: {
                schema: 'evm.transaction.v1',
                fields: {
                  maximumFeeWei: '50000',
                  maxFeePerGasWei: '1',
                  gasPriceWei: null
                }
              }
            }
          }
        },
        approve: async () => {
          calls.push('approve-approval')
          throw new Error('combined Swap must keep the approval pending')
        }
      }),
      rhea: {
        readQuoteView: async () => ({}),
        readEvmTransactionPlan: async () => ({
          executionId: binding.executionId,
          transaction: { chainId: 1, to: target, data: '0x1234', value: '0' },
          approval: {
            transaction: { chainId: 1, to: token, data: '0xdeadbeef', value: '0' },
            spender: target,
            amountRaw: '1000'
          },
          walletGasLimit: '500000'
        }),
        estimateEvmTransactionPlan: async () => ({
          executionId: binding.executionId,
          transaction: { chainId: 1, to: target, data: '0x1234', value: '0' },
          approval: {
            transaction: { chainId: 1, to: token, data: '0xdeadbeef', value: '0' },
            spender: target,
            amountRaw: '1000'
          },
          walletGasLimit: '500000'
        })
      },
      combined: {
        getByReservedTransactionId: async () => null,
        start: async input => {
          assert.equal(input.approvalId, approvalId)
          assert.equal(input.executionMode, 'private')
          assert.equal(input.existingTransactionId, 'transaction:evm:gas-station')
          assert.equal(input.existingSegmentId, 'segment:evm:gas-station')
          assert.equal(input.gasStationBuffer, true)
          assert.equal(input.feeBudgetWei, '600000')
          calls.push('start-combined')
          return { status: 'approving', approvalId }
        }
      },
      confidential: () => null,
      openHardwareSignTab: async () => {}
    }
  }
  const { task, deps } = fixture
  return {
    task,
    deps,
    calls,
    approvalId,
    run: () => continueGasStationFunding(task, deps, async id => assert.equal(id, approvalId))
  }
}

test('Gas Station combined Swap starts from the pending Incognito approval', async () => {
  const { calls, approvalId, run } = await gasStationSwapFixture()
  assert.deepEqual(await run(), {
    kind: 'swap',
    transactionId: approvalId,
    status: 'approving',
    combined: true
  })
  assert.deepEqual(calls, ['prepare-approval', 'start-combined'])
})

test('resuming a funded swap keeps its original combined or separate approval', async () => {
  const { calls, approvalId, task, deps, run } = await gasStationSwapFixture()
  deps.combined.getByReservedTransactionId = async id => {
    assert.equal(id, task.transactionId)
    return { status: 'submitting', approvalId }
  }
  assert.deepEqual(await run(), {
    kind: 'swap',
    transactionId: approvalId,
    status: 'submitting',
    combined: true
  })
  task.continuation.approvalMode = 'separate'
  task.result = {
    kind: 'swap',
    transactionId: approvalId,
    status: 'approving',
    approvalPending: true
  }
  let queries = 0
  let now = 1000
  deps.now = () => now
  const router = deps.router()
  router.getTokenAllowance = async () => {
    if (++queries > 1) now = task.expiresAt
    return '0'
  }
  deps.router = () => router
  await assert.rejects(run(), /not confirmed in time/)
  assert.deepEqual(calls, [])
})

test('Gas Station separate approval requires timely allowance and a current review before swap', async () => {
  for (const scenario of ['timeout', 'late', 'account', 'expired', 'revoked', 'ready']) {
    const { task, deps, calls, approvalId, run } = await gasStationSwapFixture()
    task.continuation.approvalMode = 'separate'
    task.expiresAt = 120_000
    task.continuation.binding.expiresAt = 100_000
    let now = 1_000
    deps.now = () => now
    const router = deps.router()
    const prepare = router.prepareContractCall
    let submitted = false
    let prepared = false
    router.getTokenAllowance = async () => {
      if (!submitted) return '0'
      if (scenario === 'timeout' || scenario === 'late') now = 61_000
      if (scenario === 'account') deps.readActiveScope = async () => null
      return scenario === 'timeout' || (prepared && scenario === 'revoked') ? '999' : '1000'
    }
    router.prepareContractCall = async (...args) => {
      if (!args[2]) return prepare(...args)
      prepared = true
      if (scenario === 'expired') now = 100_000
      calls.push('prepare-swap')
      return {
        graph: { root: { id: task.transactionId } },
        review: { payloadFingerprint: { digestHex: 'b'.repeat(64) } }
      }
    }
    router.resumeBroadcast = assert.fail
    router.approve = async (id, _fingerprint, authorize) => {
      await authorize()
      submitted = true
      calls.push(id === approvalId ? 'approve-approval' : 'approve-swap')
      return { status: 'broadcast', graph: { root: { id }, segments: [] } }
    }
    router.reject = async id => calls.push(`reject:${id}`)
    deps.router = () => router
    const expected = ['prepare-approval', 'approve-approval']
    if (scenario === 'ready') {
      assert.equal((await run()).status, 'broadcast')
      expected.push('prepare-swap', 'approve-swap')
    } else if (scenario === 'revoked' || scenario === 'expired') {
      await assert.rejects(
        run(),
        scenario === 'expired' ? /quote expired/ : /approved amount is too low/
      )
      expected.push('prepare-swap', `reject:${task.transactionId}`)
    } else {
      await assert.rejects(run(), scenario === 'account' ? /locked/ : /not confirmed in time/)
    }
    assert.deepEqual(calls, expected, scenario)
  }
})

test('NEAR public send reserves a NEAR Activity id and reuses it after gas settles', async () => {
  const { InMemoryTransactionRepository } =
    await import('../../../src/infrastructure/persistence/repositories/in-memory-transaction-repository.ts')
  const { GasStationFundingCoordinator } =
    await import('../../../src/background/gas-station/gas-station-funding-coordinator.ts')
  const { continueGasStationFunding } =
    await import('../../../src/background/gas-station/gas-station-funding-continuation.ts')
  const repository = new InMemoryTransactionRepository()
  const stored = new Map()
  const storage = {
    async get(key) {
      return { [key]: stored.get(key) }
    },
    async set(value) {
      for (const [key, entry] of Object.entries(value)) stored.set(key, entry)
    }
  }
  const scope = { network: 'mainnet', keyDomainId: 'wallet', accountId: 'account' }
  const activityScope = { keyDomainId: 'wallet', accountId: 'account' }
  let preparedIds = null
  const coordinator = new GasStationFundingCoordinator({
    network: 'mainnet',
    repository,
    readActiveScope: async () => scope,
    readUnlockEpoch: async () => 'epoch',
    isUnlocked: async () => true,
    isUnavailable: () => false,
    apiFor: () => ({
      createGasRequest: async () => ({ id: 'gas-near', status: 'SETTLED' }),
      gasRequest: async () => ({
        id: 'gas-near',
        status: 'SETTLED',
        error: null,
        tx_hash: 'near-gas-hash'
      })
    }),
    signGasRequest: signedGasRequest,
    now: () => 1_000,
    createId: () => 'task-near',
    storage,
    continueTask: task =>
      continueGasStationFunding(task, {
        now: () => 1_000,
        isUnlocked: async () => true,
        readActiveScope: async () => scope,
        near: () => ({
          recoverPublicSend: async () => null,
          prepare: async (_intent, _binding, options) => {
            preparedIds = options
            return {
              graph: { root: { id: options?.existingTransactionId ?? 'transaction:near:fresh' } },
              review: {
                payloadFingerprint: { digestHex: 'b'.repeat(64) },
                summary: {
                  schema: 'near.transaction.v1',
                  fields: { signerId: 'jimmygu1.near' }
                }
              }
            }
          },
          approve: async transactionId => {
            const graph = await repository.get(activityScope, transactionId)
            return {
              status: 'broadcast',
              graph: {
                root: { ...graph.root, status: 'broadcast' },
                segments: [
                  {
                    ...graph.segments[0],
                    status: 'broadcast',
                    evidence: { transactionHash: 'near-send-hash' }
                  }
                ]
              }
            }
          },
          resumeBroadcast: async () => assert.fail('A new transfer must not resume a broadcast'),
          reject: async () => {}
        })
      })
  })
  const started = await coordinator.start({
    chainId: 'near:mainnet',
    chain: 'near',
    recipient: 'jimmygu1.near',
    amount: '20',
    intentKey: 'near:send:1',
    expiresAt: 2_000,
    continuation: {
      kind: 'public-send',
      assetId: 'near:mainnet/slip44:397',
      recipient: 'jimmygu.near',
      amountRaw: '1',
      sourceAddress: 'jimmygu1.near'
    },
    activity: {
      kind: 'transfer',
      senderAddress: 'jimmygu1.near',
      recipientAddress: 'jimmygu.near',
      recipientChainId: 'near:mainnet',
      assetId: 'near:mainnet/slip44:397',
      amountRaw: '1',
      feeAssetId: 'near:mainnet/slip44:397',
      feeLimitRaw: '20'
    }
  })
  assert.equal(started.transactionId, 'transaction:near:task-near')
  assert.equal(started.segmentId, 'segment:near:task-near')
  const placeholder = await repository.get(activityScope, started.transactionId)
  assert.equal(placeholder.root.status, 'created')

  await coordinator.resume()
  const completed = await coordinator.get(started.id)
  assert.equal(completed.status, 'completed', completed.error)
  assert.equal(completed.result.transactionId, started.transactionId)
  assert.equal(completed.result.transactionHash, 'near-send-hash')
  assert.equal(getFundedTransfer(completed)?.graph.root.id, started.transactionId)
  assert.equal(preparedIds?.existingTransactionId, started.transactionId)
  assert.equal(preparedIds?.existingSegmentId, started.segmentId)
})

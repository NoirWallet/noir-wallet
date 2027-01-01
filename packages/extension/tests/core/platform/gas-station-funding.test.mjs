import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import {
  calculateGasFunding,
  calculateNearGasFunding,
  nearDAppGasBudgetYocto,
  nearTransactionGasYocto,
  remainingNativeRaw,
  resolveNativePrincipalRaw,
  resolveStationQuoteFees
} from '../../../src/services/gas-station/requirement.ts'
import { nearPublicKeyFromImplicitAccountId } from '../../../src/core/chains/near/index.ts'
import {
  nearTransferNativePrincipalRaw,
  readNearGasStationFunding,
  waitForNearAccount
} from '../../../src/background/gas-station/near-gas-station-funding.ts'
import {
  defaultGasPayer,
  resolveGasStationFamily,
  supportsGasStation,
  supportsGasStationAccount,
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
import {
  resolveContinueGasPayer,
  resolveFormGasPayerBalanceNotice,
  resolveGasPayerBalanceNotice
} from '../../../src/popup/pages/gas-station/gas-panel/balance-notice.ts'
import { openEvmGasStationReview } from '../../../src/services/gas-station/review.ts'
import { createEvmGasStationPreview } from '../../../src/popup/pages/gas-station/gas-panel/evm.ts'
import {
  bindNetworkFeeFunding,
  forgetNetworkFeePayer,
  initializeNetworkFeePayer,
  networkFeeReviewKey,
  readNetworkFeeSession,
  releaseNetworkFeeFundingOwner,
  setNetworkFeeFunding,
  setNetworkFeePayer
} from '../../../src/services/gas-station/network-fee-session.ts'
import { runGasStationFunding } from '../../../src/services/gas-station/funding-session.ts'
import { GasStationFundingTaskMissingError } from '../../../src/services/gas-station/funding-client.ts'
import { english } from '../../../src/i18n/translator.ts'
import { getNearNetworkConfigs } from '../../../src/config/networks.ts'
import { confirmWithGasStation } from '../../../src/services/gas-station/confirm.ts'
import {
  gasStationSubmission,
  gasStationSubmissionCopy
} from '../../../src/popup/pages/gas-station/gas-panel/submission.ts'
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
  // A token send reads the native balance from the portfolio, which can still be loading when
  // the review opens. Unknown must not be reported as a shortfall on the Gas Token tab.
  assert.equal(resolveGasPayerBalanceNotice({ ...base, nativeAvailableRaw: null }), null)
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

test('form fee notices block Continue only when neither payer can cover the fee', () => {
  const base = {
    nativeSymbol: 'BNB',
    nativeAvailableRaw: '0',
    feeRaw: '100',
    stationAvailable: '1',
    stationFreezeUsd: '0.6',
    gasStationSupported: true
  }
  assert.equal(resolveFormGasPayerBalanceNotice(base), null)
  assert.equal(resolveFormGasPayerBalanceNotice({ ...base, nativeAvailableRaw: '100' }), null)
  assert.equal(
    resolveFormGasPayerBalanceNotice({
      ...base,
      stationAvailable: '0.5',
      stationFreezeUsd: '0.6'
    }),
    'Insufficient BNB balance. Gas Station balance is also insufficient.'
  )
  assert.equal(
    resolveFormGasPayerBalanceNotice({ ...base, gasStationSupported: false }),
    'Insufficient BNB balance'
  )
  assert.equal(
    resolveContinueGasPayer({
      supported: true,
      payer: 'token',
      nativeAvailableRaw: '0',
      feeRaw: '100',
      stationAvailable: '1',
      stationFreezeUsd: '0.6'
    }),
    'station'
  )
  assert.equal(
    resolveContinueGasPayer({
      supported: true,
      payer: 'station',
      nativeAvailableRaw: '100',
      feeRaw: '100',
      stationAvailable: '0',
      stationFreezeUsd: null
    }),
    'token'
  )
  assert.equal(
    resolveContinueGasPayer({
      supported: true,
      payer: 'token',
      nativeAvailableRaw: '100',
      feeRaw: '100',
      stationAvailable: '1',
      stationFreezeUsd: '0.6'
    }),
    'token'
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
  const milliNear = value => (BigInt(value) * 10n ** 21n).toString()
  // 1000 Tgas is 0.1 NEAR, and each transaction after the largest adds 100 Tgas.
  assert.equal(nearTransactionGasYocto('swap'), milliNear(60))
  assert.equal(nearTransactionGasYocto('swap', 3), milliNear(80))
  assert.equal(nearTransactionGasYocto('transfer'), milliNear(6))
  assert.equal(nearTransactionGasYocto('transfer', 2), milliNear(16))
  assert.throws(() => nearTransactionGasYocto('swap', 0), /count/)
  for (const [balance, principal, expected] of [
    [0, 0, 180],
    [50, 0, 130],
    [120, 0, 60],
    [2000, 0, 60],
    [1050, 1000, 130]
  ]) {
    assert.equal(
      calculateNearGasFunding({
        nativeBalance: milliNear(balance),
        nativePrincipal: milliNear(principal),
        transactionGas: nearTransactionGasYocto('swap')
      }),
      milliNear(expected)
    )
  }
  // Attached deposits the sender cannot cover are funded with the gas.
  assert.equal(
    calculateNearGasFunding({
      nativeBalance: '0',
      nativePrincipal: milliNear(5),
      transactionGas: nearTransactionGasYocto('swap')
    }),
    milliNear(185)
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
  assert.equal(
    supportsGasStationAccount(
      { chainId: 'eip155:1', family: 'evm', sourceDomain: 'public' },
      gasStationCatalog,
      { kind: 'software' }
    ),
    true
  )
  assert.equal(
    supportsGasStationAccount(
      { chainId: 'eip155:1', family: 'evm', sourceDomain: 'public' },
      gasStationCatalog,
      { kind: 'hardware' }
    ),
    false
  )
  assert.equal(
    supportsGasStationAccount(
      { chainId: 'eip155:1', family: 'evm', sourceDomain: 'public' },
      gasStationCatalog,
      { kind: 'private-key', chainFamily: 'eip155' }
    ),
    true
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
    walletSource: { kind: 'software' },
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
    walletSource: { kind: 'software' },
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
  assert.equal(stale.error, 'Gas Station is unavailable on this chain')
  assert.equal(continued, 2)

  const refreshedReview = { ...review, feeRaw: '30', feeKey: 'send:1:standard' }
  const refreshed = await confirmWithGasStation({
    payer: 'station',
    chainId: 'eip155:1',
    walletSource: { kind: 'software' },
    review,
    draft: {
      intentKey: 'send:1',
      sourceAddress: '0xabc',
      nativeBalance: '100',
      nativePrincipal: '0',
      maximumNetworkFee: '30',
      scope: 'scope',
      chainId: 'eip155:1',
      feeKey: 'send:1:standard'
    },
    openReview: () => ({ ok: true, review: refreshedReview }),
    fund: async request => {
      funded.push(request.feeKey)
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
  assert.equal(refreshed.error, null)
  assert.equal(continued, 3)
  assert.deepEqual(funded, ['send:1:fast', 'send:1:standard'])

  const hardware = await confirmWithGasStation({
    payer: 'station',
    chainId: 'eip155:1',
    walletSource: { kind: 'hardware' },
    review,
    openReview: () => ({ ok: true, review }),
    fund: async () => {
      throw new Error('hardware wallets must not fund Gas Station')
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
  assert.equal(hardware.error, 'Gas Station is unavailable on this chain')
  assert.equal(continued, 3)
  assert.deepEqual(gasStationSubmissionCopy('funding', 'SENT'), {
    submissionTitle: 'Requesting gas',
    submissionDescription: 'Sent, waiting for confirmation'
  })
  assert.deepEqual(gasStationSubmissionCopy('funding', 'PENDING'), {
    submissionTitle: 'Requesting gas',
    submissionDescription: 'Processing'
  })
  assert.deepEqual(gasStationSubmissionCopy('submitting', 'SETTLED'), {
    submissionTitle: 'Transaction Submitting',
    submissionDescription: 'Processing'
  })
  assert.equal(gasStationSubmissionCopy(null, null), undefined)
})

test('Gas Station submission shows the requested gas only while funding', async () => {
  const sessionKey = 'requested-amount'
  const native = { symbol: 'ETH', decimals: 18 }
  const shown = () =>
    gasStationSubmission(readNetworkFeeSession(sessionKey), native)?.submissionAmount
  const seen = []

  setNetworkFeeFunding(sessionKey, { phase: 'funding', status: 'PENDING', amount: null })
  assert.deepEqual(shown(), { value: null, symbol: 'ETH' })

  await runGasStationFunding(
    {
      sessionKey,
      start: { amount: '1200000000000000' },
      continue: async () => {},
      describeError: cause => cause.message,
      t: english
    },
    {
      start: async () => {
        seen.push(shown())
        return { id: 'task-1' }
      },
      wait: async (_id, onUpdate) => {
        const task = { id: 'task-1', amount: '1300000000000000' }
        onUpdate({ ...task, status: 'funding', gasStatus: 'SENT' })
        seen.push(shown())
        onUpdate({ ...task, status: 'submitting', gasStatus: 'SETTLED' })
        seen.push(shown())
        return { ...task, status: 'completed', gasStatus: 'SETTLED' }
      }
    }
  )
  assert.deepEqual(seen, [
    { value: '0.0012', symbol: 'ETH' },
    { value: '0.0013', symbol: 'ETH' },
    undefined
  ])
  assert.equal(readNetworkFeeSession(sessionKey).fundingAmount, null)
})

test('Network fee funding keeps reporting to the page until another session replaces it', () => {
  const owner = {}
  const seen = []
  const observe = key =>
    bindNetworkFeeFunding(key, {
      owner,
      notify: snapshot => seen.push([key, snapshot.fundingPhase])
    })
  observe('funding-a')
  setNetworkFeeFunding('funding-a', { phase: 'funding', status: 'PENDING' })
  setNetworkFeeFunding('funding-a', { phase: null, status: null })
  setNetworkFeeFunding('funding-a', { phase: 'funding', status: 'SENT' })
  observe('funding-b')
  setNetworkFeeFunding('funding-a', { phase: 'funding', status: 'SENT' })
  setNetworkFeeFunding('funding-b', { phase: 'submitting', status: 'SETTLED' })
  releaseNetworkFeeFundingOwner(owner)
  setNetworkFeeFunding('funding-b', { phase: null, status: null })
  assert.deepEqual(seen, [
    ['funding-a', 'funding'],
    ['funding-a', null],
    ['funding-a', 'funding'],
    ['funding-b', 'submitting']
  ])
})

test('Gas Station confirm re-queries funding before beforeFund and skips both when the query fails', async () => {
  useGasStationChainStore.getState().setChains('mainnet', gasStationCatalog)
  const order = []
  const review = {
    intentKey: 'near-send',
    chainId: 'near:mainnet',
    chain: 'near',
    sourceAddress: 'alice.near',
    feeRaw: '20',
    feeKey: 'near-send:20'
  }
  const draft = {
    intentKey: 'near-send',
    sourceAddress: 'alice.near',
    action: { kind: 'near-transfer', transactionId: 'tx-1' },
    scope: 'scope',
    chainId: 'near:mainnet',
    feeKey: 'near-send:20'
  }
  const ok = await confirmWithGasStation({
    payer: 'station',
    chainId: 'near:mainnet',
    walletSource: { kind: 'software' },
    review,
    draft,
    openReview: async () => {
      order.push('query')
      return { ok: true, review }
    },
    beforeFund: async () => {
      order.push('beforeFund')
    },
    fund: async request => {
      order.push('fund')
      await request.continue()
      return { error: null }
    },
    feeKey: 'near-send:20',
    continuation: stationContinuation,
    activity: stationActivity,
    expiresAt: 1,
    continue: async () => {
      order.push('continue')
    },
    describeError: () => 'failed'
  })
  assert.equal(ok.error, null)
  assert.deepEqual(order, ['query', 'beforeFund', 'fund', 'continue'])

  const failed = []
  const queryFailed = await confirmWithGasStation({
    payer: 'station',
    chainId: 'near:mainnet',
    walletSource: { kind: 'software' },
    review,
    draft,
    openReview: async () => {
      failed.push('query')
      return { ok: false, error: 'NEAR Gas Station funding is unavailable' }
    },
    beforeFund: async () => {
      failed.push('beforeFund')
    },
    fund: async () => {
      failed.push('fund')
      return { error: null }
    },
    feeKey: 'near-send:20',
    continuation: stationContinuation,
    activity: stationActivity,
    expiresAt: 1,
    continue: async () => {
      failed.push('continue')
    },
    describeError: () => 'failed'
  })
  assert.equal(queryFailed.error, 'NEAR Gas Station funding is unavailable')
  assert.deepEqual(failed, ['query'])
})

test('Gas Station confirm releases the review only when funding fails after beforeFund', async () => {
  useGasStationChainStore.getState().setChains('mainnet', gasStationCatalog)
  const review = {
    intentKey: 'near-send',
    chainId: 'near:mainnet',
    chain: 'near',
    sourceAddress: 'alice.near',
    feeRaw: '20',
    feeKey: 'near-send:20'
  }
  const run = async ({ opened = { ok: true, review }, error = null }) => {
    const order = []
    const result = await confirmWithGasStation({
      payer: 'station',
      chainId: 'near:mainnet',
      walletSource: { kind: 'software' },
      review,
      draft: {
        intentKey: 'near-send',
        sourceAddress: 'alice.near',
        action: { kind: 'near-transfer', transactionId: 'tx-1' },
        scope: 'scope',
        chainId: 'near:mainnet',
        feeKey: 'near-send:20'
      },
      openReview: async () => opened,
      beforeFund: async () => {
        order.push('beforeFund')
      },
      onFundFailed: () => {
        order.push('onFundFailed')
      },
      fund: async () => {
        order.push('fund')
        return { error }
      },
      feeKey: 'near-send:20',
      continuation: stationContinuation,
      activity: stationActivity,
      expiresAt: 1,
      continue: async () => {},
      describeError: () => 'failed'
    })
    return { order, error: result.error }
  }

  assert.deepEqual(await run({ error: 'funding failed' }), {
    order: ['beforeFund', 'fund', 'onFundFailed'],
    error: 'funding failed'
  })
  assert.deepEqual(await run({}), { order: ['beforeFund', 'fund'], error: null })
  assert.deepEqual((await run({ opened: { ok: false, error: 'unavailable' } })).order, [])
})

test('Gas Station review keys change with the L1 fee', () => {
  const key = l1FeeWei => networkFeeReviewKey('send', { raw: '20', l1FeeWei })
  assert.notEqual(key('5'), key('6'))
  assert.equal(key(undefined), key(null))
  assert.equal(key('5'), key('5'))
})

test('Gas Station resumes a kept task instead of funding the same action twice', async () => {
  const sessionKey = 'resume-session'
  const taskId = () => readNetworkFeeSession(sessionKey).fundingTaskId
  let starts = 0
  let wait = async () => ({ id: 'task-1', status: 'completed', gasStatus: 'SETTLED' })
  const run = deliver =>
    runGasStationFunding(
      {
        sessionKey,
        start: {},
        continue: deliver,
        describeError: cause => cause.message,
        t: english
      },
      {
        start: async () => {
          starts += 1
          return { id: `task-${starts}` }
        },
        wait: (...args) => wait(...args)
      }
    )
  const failDelivery = async () => {
    throw new Error('page failed')
  }

  assert.deepEqual(await run(failDelivery), {
    error: 'Check the transaction in Activity before trying again.',
    resumable: true
  })
  assert.equal(taskId(), 'task-1')
  assert.equal(readNetworkFeeSession(sessionKey).fundingPhase, null)

  // Losing contact with the background does not prove the task stopped.
  const completed = wait
  wait = async () => {
    throw new Error('disconnected')
  }
  assert.deepEqual(await run(async () => {}), { error: 'disconnected', resumable: true })
  assert.equal(taskId(), 'task-1')

  wait = completed
  const delivered = []
  const resumed = await run(async task => {
    delivered.push(task.id)
  })
  assert.equal(resumed.error, null)
  assert.deepEqual(delivered, ['task-1'])
  assert.equal(starts, 1)
  assert.equal(taskId(), null)

  wait = async () => ({ id: 'task-2', status: 'failed', gasStatus: 'FAILED', error: 'stopped' })
  assert.deepEqual(await run(failDelivery), { error: 'stopped' })
  assert.equal(taskId(), null)

  wait = async () => {
    throw new GasStationFundingTaskMissingError()
  }
  assert.equal((await run(failDelivery)).resumable, undefined)
  assert.equal(taskId(), null)
})

test('Gas Station confirm resumes before choosing a payer or requesting a new quote', async () => {
  const run = async result => {
    const order = []
    const track = name => async () => {
      order.push(name)
    }
    const confirmed = await confirmWithGasStation({
      payer: 'token',
      chainId: 'near:mainnet',
      review: null,
      resume: async () => {
        order.push('resume')
        return result
      },
      openReview: track('openReview'),
      beforeFund: track('beforeFund'),
      onFundFailed: () => order.push('onFundFailed'),
      fund: track('fund'),
      feeKey: 'near-send:20:0',
      continuation: stationContinuation,
      activity: stationActivity,
      expiresAt: 1,
      continue: track('continue'),
      describeError: () => 'failed'
    })
    return { order, error: confirmed.error }
  }
  assert.deepEqual(await run({ error: null }), { order: ['beforeFund', 'resume'], error: null })
  assert.deepEqual((await run({ error: 'retry', resumable: true })).order, ['beforeFund', 'resume'])
  assert.deepEqual((await run({ error: 'stopped' })).order, [
    'beforeFund',
    'resume',
    'onFundFailed'
  ])
})

test('an explicit Gas Station choice survives insufficient funds and quote refreshes', () => {
  const scope = 'explicit-payer:eip155:1'
  const owner = () => {}
  const input = { owner, scope, defaultPayer: 'token' }
  const resolve = key => {
    const session = readNetworkFeeSession(key)
    return resolveContinueGasPayer({
      supported: true,
      userSelected: session.userPayer !== null,
      payer: session.payer,
      nativeAvailableRaw: '100',
      feeRaw: '100',
      stationAvailable: '0.5',
      stationFreezeUsd: '0.6'
    })
  }
  initializeNetworkFeePayer('default-station', {
    owner,
    scope: 'default-payer:eip155:1',
    defaultPayer: 'station'
  })
  assert.equal(resolve('default-station'), 'token')

  initializeNetworkFeePayer('quote-1', input)
  setNetworkFeePayer('quote-1', 'station', { owner, scope })
  assert.equal(resolve('quote-1'), 'station')
  initializeNetworkFeePayer('quote-2', input)
  assert.equal(resolve('quote-2'), 'station')

  // Another page visit ignores the choice, even for the same intent.
  initializeNetworkFeePayer('quote-2', { ...input, owner: () => {} })
  assert.equal(readNetworkFeeSession('quote-2').payer, 'token')
  assert.equal(readNetworkFeeSession('quote-2').userPayer, null)
  // So does reopening the review on the same page, which follows Priority use again.
  forgetNetworkFeePayer(owner)
  initializeNetworkFeePayer('quote-1', { ...input, defaultPayer: 'token' })
  assert.equal(readNetworkFeeSession('quote-1').payer, 'token')
  forgetNetworkFeePayer(owner)
  initializeNetworkFeePayer('quote-1', { ...input, defaultPayer: 'station' })
  assert.equal(readNetworkFeeSession('quote-1').payer, 'station')

  assert.equal(
    resolveGasPayerBalanceNotice({
      payer: 'station',
      nativeSymbol: 'ETH',
      nativeAvailableRaw: '100',
      feeRaw: '100',
      stationAvailable: '0.5',
      stationFreezeUsd: '0.6'
    }),
    'Insufficient Gas Station balance'
  )
})

test('Native principal is deducted once and includes token deposits and call value', () => {
  const remaining = transaction =>
    remainingNativeRaw(transaction.nativeAvailableRaw, resolveNativePrincipalRaw(transaction))
  assert.equal(remaining({ assetKind: 'native', amountRaw: '6', nativeAvailableRaw: '10' }), '4')
  assert.equal(remaining({ assetKind: 'token', amountRaw: '6', nativeAvailableRaw: '10' }), '10')
  assert.equal(
    remaining({
      assetKind: 'token',
      amountRaw: '6',
      nativePrincipalRaw: '3',
      nativeAvailableRaw: '10'
    }),
    '7'
  )
  assert.equal(remaining({ assetKind: 'native', amountRaw: '11', nativeAvailableRaw: '10' }), '0')
})

test('NEAR transfer funding counts registration deposits as sender principal', () => {
  const token = 'near:mainnet/nep141:usdt.near'
  assert.equal(nearTransferNativePrincipalRaw(token, '900', { attachedDepositsRaw: '126' }), '126')
  assert.equal(
    nearTransferNativePrincipalRaw(token, '900', {
      attachedDepositsRaw: '126',
      wrapAmountRaw: '40'
    }),
    '166'
  )
  assert.equal(
    nearTransferNativePrincipalRaw('near:mainnet/slip44:397', '900', { attachedDepositsRaw: '0' }),
    '900'
  )
})

test('funding an inactive NEAR sender covers deposits and prepaid gas but never principal', async t => {
  const main = 'aa'.repeat(32)
  const pea = 'bb'.repeat(32)
  const near = getNearNetworkConfigs().find(network => network.chainId === 'near:mainnet')
  let existing = main
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { id, method, params } = JSON.parse(init.body)
    const reply = body => Response.json({ jsonrpc: '2.0', id, ...body })
    if (method === 'status') {
      return reply({
        result: {
          chain_id: near.network,
          sync_info: { latest_block_hash: '11111111111111111111111111111111' }
        }
      })
    }
    if (method === 'genesis_config') {
      return reply({
        result: {
          chain_id: near.network,
          genesis_height: near.genesisHeight,
          genesis_time: near.genesisTime
        }
      })
    }
    if (method === 'block') {
      return reply({
        result: { header: { height: near.genesisHeight, hash: near.genesisHash } }
      })
    }
    assert.equal(params.request_type, 'view_account')
    if (params.account_id !== existing) {
      return reply({
        error: {
          name: 'HANDLER_ERROR',
          cause: { name: 'UNKNOWN_ACCOUNT', info: { requested_account_id: params.account_id } },
          code: -32000,
          message: 'Server error',
          data: `account ${params.account_id} does not exist while viewing`
        }
      })
    }
    return reply({
      result: {
        amount: '0',
        locked: '0',
        code_hash: '11111111111111111111111111111111',
        storage_usage: 182,
        storage_paid_at: 0,
        block_height: 1,
        block_hash: '11111111111111111111111111111111'
      }
    })
  })
  const read = (address, pending, purpose) =>
    readNearGasStationFunding(
      { kind: 'rhea-swap', quoteHandle: 'rhea-quote:near' },
      {
        network: 'mainnet',
        isUnavailable: () => false,
        readQuote: async () => ({
          request: { fromChain: 'near', tokenIn: { address }, sender: pea, amountIn: '1000' },
          scope: purpose ? { purpose } : null
        }),
        readPendingSwapFunding: async () => pending,
        readPendingNearTransfer: async () => null,
        readConfidentialPlan: async () => assert.fail('not a confidential plan')
      }
    )
  const milliNear = 10n ** 21n
  const deposits = 1250000000000000000001n
  const token = 'usdt.tether-token.near'
  const pending = { depositsRaw: deposits.toString(), transactionCount: 1 }

  // Main exists, but the Incognito sender is what has to be created and funded.
  assert.deepEqual(await read(token, pending), {
    sourceAddress: pea,
    accountActive: false,
    gasAmountRaw: (60n * milliNear).toString(),
    amountRaw: (180n * milliNear + deposits).toString()
  })
  assert.equal(
    (await read(token, pending, 'private-transfer')).amountRaw,
    (126n * milliNear + deposits).toString()
  )
  // The protocol makes the sender prepay more than the reserve and gas budget.
  assert.equal(
    (await read(token, { ...pending, inactiveSenderFeeRaw: (300n * milliNear).toString() }))
      .amountRaw,
    (300n * milliNear + deposits).toString()
  )
  await assert.rejects(read('native', null), /principal/)

  existing = pea
  // Only wallet swaps use the swap budget. Every other purpose is a transfer.
  for (const [purpose, transactionCount, gas] of [
    [undefined, 1, 60n],
    ['wallet-swap', 1, 60n],
    ['private-swap', 2, 70n],
    ['public-private-move', 1, 6n],
    ['public-private-move', 2, 16n],
    ['private-transfer', 1, 6n],
    ['private-cross-chain-withdraw', 2, 16n],
    ['public-private-send', 1, 6n],
    ['public-cross-chain-send', 1, 6n]
  ]) {
    assert.deepEqual(await read(token, { depositsRaw: '0', transactionCount }, purpose), {
      sourceAddress: pea,
      accountActive: true,
      gasAmountRaw: (gas * milliNear).toString(),
      amountRaw: ((120n + gas) * milliNear).toString()
    })
  }
  // An active sender with no NEAR has its attached deposits funded with the gas...
  assert.equal(
    (await read(token, { depositsRaw: deposits.toString(), transactionCount: 1 })).amountRaw,
    (180n * milliNear + deposits).toString()
  )
  // ...but never a native amount it spends itself.
  await assert.rejects(read('native', null), /principal/)
  // Before a batch is prepared the estimate assumes one transaction.
  assert.equal((await read(token, null, 'wallet-swap')).gasAmountRaw, (60n * milliNear).toString())
})

test('NEAR continuation waits for a created account and its key, and gives up at the deadline', async () => {
  const accountId = 'cc'.repeat(32)
  const implicitKey = nearPublicKeyFromImplicitAccountId(accountId)
  const run = async (accounts, keys, listed = []) => {
    let now = 0
    let keyReads = 0
    await waitForNearAccount(
      accountId,
      {
        getAccount: async () => {
          const next = accounts.length > 1 ? accounts.shift() : accounts[0]
          if (next instanceof Error) throw next
          return next
        },
        getAccessKey: async () => {
          keyReads += 1
          return keys.length > 1 ? keys.shift() : keys[0]
        },
        listAccessKeys: async () => ({ keys: listed.map(publicKey => ({ publicKey })) })
      },
      {
        now: () => now,
        delay: async ms => {
          now += ms
        }
      }
    )
    return { now, keyReads }
  }
  assert.deepEqual(await run([{}], [{}]), { now: 0, keyReads: 1 })
  // The account can already be visible on the first read while its key is not.
  for (const listed of [[], [implicitKey]]) {
    const lagging = await run([{}], [null, {}], listed)
    assert.equal(lagging.keyReads, 2)
    assert.ok(lagging.now > 0)
  }
  // An established account that replaced its implicit key must not wait for it.
  assert.deepEqual(await run([{}], [null], ['ml-dsa-65-hash:replacement']), {
    now: 0,
    keyReads: 1
  })
  await assert.rejects(run([{}], [null]), /not active yet/)
  const created = await run([null, new Error('offline'), {}], [null, {}])
  assert.equal(created.keyReads, 2)
  assert.ok(created.now > 0)
  await assert.rejects(run([null], [null]), /not active yet/)
  await assert.rejects(run([null, {}], [null]), /not active yet/)
})

test('unsupported Gas Station accounts still block confirm when native gas is insufficient', () => {
  assert.equal(
    supportsGasStationAccount(
      { chainId: 'eip155:1', family: 'evm', sourceDomain: 'public' },
      gasStationCatalog,
      { kind: 'hardware' }
    ),
    false
  )
  assert.equal(
    resolveGasPayerBalanceNotice({
      payer: 'token',
      nativeSymbol: 'ETH',
      nativeAvailableRaw: '0',
      feeRaw: '100',
      stationAvailable: '10',
      stationFreezeUsd: '0.1'
    }),
    'Insufficient ETH balance'
  )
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

test('NEAR quotes the exact top-up instead of scaling the wallet fee', async () => {
  const near = { chainId: 'near:mainnet', walletFeeRaw: '20', standardFeeAmountRaw: '20' }
  const fees = resolveStationQuoteFees({ ...near, nearFundingRaw: '900' })
  assert.deepEqual(fees, { feeAmountRaw: '900', standardFeeAmountRaw: null })
  // An unknown top-up must not be judged against the wallet fee.
  assert.deepEqual(resolveStationQuoteFees({ ...near, nearFundingRaw: null }), {
    feeAmountRaw: null,
    standardFeeAmountRaw: null
  })

  const calls = []
  const request = { chain: 'near', amount: fees.feeAmountRaw }
  await previewGasFunding(request, () => request, {
    quote: async (chain, amount) => {
      calls.push([chain, amount])
      return {}
    }
  })
  assert.deepEqual(calls, [['near', '900']])

  const evm = { chainId: 'eip155:1', walletFeeRaw: '30', nearFundingRaw: null }
  assert.deepEqual(resolveStationQuoteFees({ ...evm, standardFeeAmountRaw: '20' }), {
    feeAmountRaw: '30',
    standardFeeAmountRaw: '20'
  })
  assert.deepEqual(resolveStationQuoteFees(evm), {
    feeAmountRaw: '30',
    standardFeeAmountRaw: '30'
  })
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
    readSignerKeyDomainId: async () => 'wallet',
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
    readSignerKeyDomainId: async () => 'wallet',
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
    readSignerKeyDomainId: async () => 'wallet',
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
      const result = await run()
      assert.equal(result.status, 'broadcast')
      assert.equal(result.transactionId, task.transactionId)
      assert.equal(result.approvalPending, undefined)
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
  const waitedFor = []
  const waitForNearAccount = async accountId => {
    waitedFor.push(accountId)
  }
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
    readSignerKeyDomainId: async () => 'wallet',
    now: () => 1_000,
    createId: () => 'task-near',
    storage,
    continueTask: task =>
      continueGasStationFunding(task, {
        waitForNearAccount,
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
  assert.equal(preparedIds?.stationPaysGas, true)
  // The funded transaction is prepared from chain state, never from the review-only sender.
  assert.equal(preparedIds?.allowInactiveSender, undefined)
  assert.deepEqual(waitedFor, [started.recipient])

  const base = {
    waitForNearAccount,
    now: () => 1_000,
    isUnlocked: async () => true,
    readActiveScope: async () => scope,
    router: () => null,
    near: () => null,
    rhea: null,
    rheaActions: () => null,
    combined: null,
    confidential: () => null,
    openHardwareSignTab: async () => {}
  }
  let privateOptions = null
  await assert.rejects(
    continueGasStationFunding(
      { ...started, continuation: { kind: 'near-private-send', sourceAddress: 'jimmygu1.near' } },
      {
        ...base,
        near: () => ({
          prepare: async (_intent, _binding, options) => {
            privateOptions = options
            throw new Error('stop after prepare')
          }
        })
      }
    ),
    /stop after prepare/
  )
  assert.equal(privateOptions?.stationPaysGas, true)

  const swapOptions = []
  await continueGasStationFunding(
    {
      ...started,
      continuation: {
        kind: 'swap',
        sourceChainId: 'near:mainnet',
        quoteHandle: 'rhea-quote:near',
        binding: { expiresAt: 2_000 },
        executionMode: 'main'
      }
    },
    {
      ...base,
      rhea: { readQuoteView: async () => ({}) },
      rheaActions: () => ({
        hasSignedPending: async () => false,
        cancel: async () => {},
        prepare: async (_handle, _binding, _mode, options) => {
          swapOptions.push(options)
          return { review: { payloadFingerprint: 'c'.repeat(64) } }
        },
        confirm: async (_handle, _fingerprint, _validate, options) => {
          swapOptions.push(options)
          return { transactionId: 'tx:near-swap', sourceHash: 'near-swap-hash' }
        }
      })
    }
  )
  assert.deepEqual(swapOptions, [{ stationPaysGas: true }, { stationPaysGas: true }])

  let unlocked = true
  await assert.rejects(
    continueGasStationFunding(started, {
      ...base,
      isUnlocked: async () => unlocked,
      waitForNearAccount: async () => {
        unlocked = false
      },
      near: () => ({
        prepare: async () => assert.fail('a wallet locked during the wait must not prepare')
      })
    })
  )
})

test('NEAR Gas Station swap retires the Activity placeholder after the swap completes', async () => {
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
      createGasRequest: async () => ({ id: 'gas-near-swap', status: 'SETTLED' }),
      gasRequest: async () => ({
        id: 'gas-near-swap',
        status: 'SETTLED',
        error: null,
        tx_hash: 'near-gas-hash'
      })
    }),
    signGasRequest: signedGasRequest,
    readSignerKeyDomainId: async () => 'wallet',
    now: () => 1_000,
    createId: () => 'task-near-swap',
    storage,
    continueTask: async () => ({
      kind: 'swap',
      transactionId: 'tx:rhea-near:real-swap',
      transactionHash: 'near-swap-hash',
      status: 'broadcast'
    })
  })
  const started = await coordinator.start({
    chainId: 'near:mainnet',
    chain: 'near',
    recipient: 'jimmygu1.near',
    amount: '20',
    intentKey: 'near:swap:1',
    expiresAt: 2_000,
    continuation: {
      kind: 'swap',
      quoteHandle: 'rhea-quote:near-swap',
      binding: { expiresAt: 2_000 },
      executionMode: 'main',
      allowCombinedApproval: false,
      approvalMode: 'unavailable',
      sourceChainId: 'near:mainnet',
      sourceAssetId: 'near:mainnet/slip44:397',
      sourceAddress: 'jimmygu1.near',
      sourceAssetKind: 'native',
      nativeBalanceRaw: '0',
      amountIn: '5000000000000000000000',
      destinationAssetId: 'near:mainnet/nep141:usdt.tether-token.near',
      recipientAddress: 'jimmygu1.near',
      destinationMode: 'main',
      customRecipient: false
    },
    activity: {
      kind: 'swap',
      senderAddress: 'jimmygu1.near',
      recipientAddress: 'jimmygu1.near',
      recipientChainId: 'near:mainnet',
      assetId: 'near:mainnet/slip44:397',
      amountRaw: '5000000000000000000000',
      feeAssetId: 'near:mainnet/slip44:397',
      feeLimitRaw: '20'
    }
  })
  const placeholder = await repository.get(activityScope, started.transactionId)
  assert.equal(placeholder.root.status, 'created')
  assert.equal(placeholder.root.kind, 'swap')

  await coordinator.resume()
  const completed = await coordinator.get(started.id)
  assert.equal(completed.status, 'completed')
  assert.equal(completed.result.transactionId, 'tx:rhea-near:real-swap')
  assert.equal(await repository.get(activityScope, started.transactionId), null)
})

test('Completed Gas Station funding retires leftover created placeholders on resume', async () => {
  const { InMemoryTransactionRepository } =
    await import('../../../src/infrastructure/persistence/repositories/in-memory-transaction-repository.ts')
  const { GasStationFundingCoordinator } =
    await import('../../../src/background/gas-station/gas-station-funding-coordinator.ts')
  const { createGasStationFundingActivity } =
    await import('../../../src/background/gas-station/gas-station-funding-activity.ts')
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
  const leftover = {
    id: 'task-leftover-swap',
    idempotencyKey: 'idem-leftover',
    network: 'mainnet',
    keyDomainId: 'wallet',
    accountId: 'account',
    unlockEpoch: 'epoch',
    chainId: 'near:mainnet',
    chain: 'near',
    recipient: 'jimmygu1.near',
    amount: '20',
    intentKey: 'near:swap:leftover',
    expiresAt: 2_000,
    transactionId: 'transaction:evm:task-leftover-swap',
    segmentId: 'segment:evm:task-leftover-swap',
    continuation: {
      kind: 'swap',
      quoteHandle: 'rhea-quote:leftover',
      binding: { expiresAt: 2_000 },
      executionMode: 'main',
      allowCombinedApproval: false,
      approvalMode: 'unavailable',
      sourceChainId: 'near:mainnet',
      sourceAssetId: 'near:mainnet/slip44:397',
      sourceAddress: 'jimmygu1.near',
      sourceAssetKind: 'native',
      nativeBalanceRaw: '0',
      amountIn: '5000000000000000000000',
      destinationAssetId: 'near:mainnet/nep141:usdt.tether-token.near',
      recipientAddress: 'jimmygu1.near',
      destinationMode: 'main',
      customRecipient: false
    },
    activity: {
      kind: 'swap',
      senderAddress: 'jimmygu1.near',
      recipientAddress: 'jimmygu1.near',
      recipientChainId: 'near:mainnet',
      assetId: 'near:mainnet/slip44:397',
      amountRaw: '5000000000000000000000',
      feeAssetId: 'near:mainnet/slip44:397',
      feeLimitRaw: '20'
    },
    createdAt: 1_000,
    updatedAt: 1_500,
    status: 'completed',
    gasStatus: 'SETTLED',
    gasRequestId: 'gas-leftover',
    gasTxHash: 'near-gas-hash',
    error: null,
    result: {
      kind: 'swap',
      transactionId: 'tx:rhea-near:leftover',
      status: 'broadcast'
    }
  }
  await createGasStationFundingActivity(repository, leftover, 1_000)
  stored.set('gas_station_funding_tasks_v1', [leftover])
  const coordinator = new GasStationFundingCoordinator({
    network: 'mainnet',
    repository,
    readActiveScope: async () => scope,
    readUnlockEpoch: async () => 'epoch',
    isUnlocked: async () => true,
    isUnavailable: () => false,
    apiFor: () => ({
      createGasRequest: async () => {
        throw new Error('unexpected gas request')
      },
      gasRequest: async () => {
        throw new Error('unexpected gas poll')
      }
    }),
    signGasRequest: signedGasRequest,
    readSignerKeyDomainId: async () => 'wallet',
    now: () => 2_000,
    storage
  })
  assert.equal((await repository.get(activityScope, leftover.transactionId)).root.status, 'created')
  await coordinator.resume()
  assert.equal(await repository.get(activityScope, leftover.transactionId), null)
})

async function dappFundingFixture() {
  const { GasStationFundingCoordinator } =
    await import('../../../src/background/gas-station/gas-station-funding-coordinator.ts')
  const { continueGasStationFunding } =
    await import('../../../src/background/gas-station/gas-station-funding-continuation.ts')
  const stored = new Map()
  const storage = {
    async get(key) {
      return { [key]: stored.get(key) }
    },
    async set(value) {
      if (state.storageWriteFailures > 0) {
        state.storageWriteFailures--
        throw new Error('storage unavailable')
      }
      for (const [key, entry] of Object.entries(value)) stored.set(key, entry)
    }
  }
  const submittedKeys = []
  const polled = []
  const signedExpected = []
  const repositoryCalls = []
  const repository = {
    async get(...args) {
      repositoryCalls.push(['get', ...args])
      return null
    },
    async list(...args) {
      repositoryCalls.push(['list', ...args])
      return []
    }
  }
  const state = {
    balance: '0',
    now: 1_000,
    createError: null,
    signError: null,
    signerWallet: 'wallet',
    storageWriteFailures: 0
  }
  const scope = { network: 'mainnet', keyDomainId: 'wallet', accountId: 'account' }
  const deps = {
    now: () => state.now,
    isUnlocked: async () => true,
    readActiveScope: async () => scope,
    router: () => null,
    near: () => null,
    rhea: null,
    rheaActions: () => null,
    combined: null,
    confidential: () => null,
    openHardwareSignTab: async () => {},
    waitForNearAccount: async () => {},
    readNativeBalance: async () => state.balance
  }
  let created = 0
  const coordinator = new GasStationFundingCoordinator({
    network: 'mainnet',
    repository,
    readActiveScope: async () => scope,
    readUnlockEpoch: async () => 'epoch',
    isUnlocked: async () => true,
    isUnavailable: () => false,
    apiFor: () => ({
      createGasRequest: async request => {
        if (state.createError) throw state.createError
        submittedKeys.push(request.idempotency_key)
        return { id: `gas-${submittedKeys.length}`, status: 'SETTLED' }
      },
      gasRequest: async id => {
        polled.push(id)
        return { id, status: 'SETTLED', error: null, tx_hash: `0x${'a'.repeat(64)}` }
      }
    }),
    signGasRequest: async (request, expectedKeyDomainId) => {
      if (state.signError) throw state.signError
      signedExpected.push(expectedKeyDomainId)
      return { time: state.now, signature: 'sig' }
    },
    readSignerKeyDomainId: async () => state.signerWallet,
    now: () => state.now,
    createId: () => `task-${++created}`,
    storage,
    continueTask: (task, checkpointApproval) =>
      continueGasStationFunding(task, deps, checkpointApproval)
  })
  const address = '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd'
  const input = (expiresAt = 2_000) => ({
    chainId: 'eip155:1',
    chain: 'eth',
    recipient: address,
    amount: '24',
    intentKey: 'dapp:request-1',
    expiresAt,
    continuation: { kind: 'dapp-transaction', sourceAddress: address, requiredNativeRaw: '30' }
  })
  const seedTask = (patch = {}) => ({
    id: 'task-seed',
    idempotencyKey: 'key-seed',
    network: 'mainnet',
    keyDomainId: 'wallet',
    accountId: 'account',
    unlockEpoch: 'epoch',
    chainId: 'eip155:1',
    chain: 'eth',
    recipient: address,
    amount: '24',
    intentKey: 'dapp:request-1',
    expiresAt: 2_000,
    transactionId: 'transaction:evm:seed',
    segmentId: 'segment:evm:seed',
    continuation: { kind: 'dapp-transaction', sourceAddress: address, requiredNativeRaw: '30' },
    createdAt: 900,
    updatedAt: 900,
    status: 'failed',
    gasStatus: 'REJECTED',
    gasRequestId: 'gas-9',
    gasSubmission: null,
    gasTxHash: null,
    error: 'stopped',
    result: null,
    ...patch
  })
  const seed = patch => {
    stored.set('gas_station_funding_tasks_v1', [seedTask(patch)])
  }
  return {
    coordinator,
    state,
    submittedKeys,
    polled,
    signedExpected,
    repositoryCalls,
    input,
    seed,
    stored
  }
}

test('dApp funding waits for the on-chain balance and completes without signing', async () => {
  const { coordinator, state, submittedKeys, repositoryCalls, input } = await dappFundingFixture()
  const task = await coordinator.start(input())
  assert.equal(task.status, 'funding')
  assert.equal(task.activity, undefined)
  await coordinator.resume()
  let current = await coordinator.get(task.id)
  assert.equal(current.status, 'submitting')
  assert.equal(current.gasStatus, 'SETTLED')
  assert.deepEqual(submittedKeys, [current.idempotencyKey])
  // A missing balance keeps the task waiting instead of failing it.
  await coordinator.resume()
  assert.equal((await coordinator.get(task.id)).status, 'submitting')
  state.balance = '30'
  await coordinator.resume()
  current = await coordinator.get(task.id)
  assert.equal(current.status, 'completed')
  assert.equal(current.result.kind, 'dapp-transaction')
  assert.equal(current.result.status, 'funded')
  assert.equal(submittedKeys.length, 1)
  // Restarting the same review reuses the completed task without paying again.
  const again = await coordinator.start(input(3_000))
  assert.equal(again.id, task.id)
  assert.equal(again.status, 'completed')
  await coordinator.resume()
  assert.equal(submittedKeys.length, 1)
  // dApp tasks never create an Activity placeholder; only null-probing retire reads appear.
  assert.ok(repositoryCalls.length > 0)
  assert.ok(repositoryCalls.every(call => call[0] === 'get'))
})

test('dApp funding fails only when the balance never arrives before expiry', async () => {
  const { coordinator, state, input } = await dappFundingFixture()
  const task = await coordinator.start(input())
  await coordinator.resume()
  assert.equal((await coordinator.get(task.id)).status, 'submitting')
  state.now = 2_500
  await coordinator.resume()
  const failed = await coordinator.get(task.id)
  assert.equal(failed.status, 'failed')
  // Background persists the message key; the session localizes it for the active language.
  assert.equal(failed.error, 'gasStation.gasSentNotArrived')
})

test('a settled-but-failed dApp task is restored to the balance check', async () => {
  const { coordinator, state, submittedKeys, input, seed } = await dappFundingFixture()
  seed({ status: 'failed', gasStatus: 'SETTLED', error: 'continuation broke' })
  const restored = await coordinator.start(input(4_000))
  assert.equal(restored.id, 'task-seed')
  assert.equal(restored.status, 'submitting')
  assert.equal(restored.expiresAt, 4_000)
  state.balance = '30'
  await coordinator.resume()
  const completed = await coordinator.get('task-seed')
  assert.equal(completed.status, 'completed')
  // No new gas request: the payment had already settled.
  assert.deepEqual(submittedKeys, [])
})

test('REJECTED releases the idempotency key while FAILED re-queries the same request', async () => {
  {
    const { coordinator, state, submittedKeys, input, seed } = await dappFundingFixture()
    seed({ gasStatus: 'REJECTED' })
    const fresh = await coordinator.start(input())
    assert.notEqual(fresh.id, 'task-seed')
    state.balance = '30'
    await coordinator.resume()
    assert.equal((await coordinator.get(fresh.id)).status, 'completed')
    assert.equal(submittedKeys.length, 1)
    assert.notEqual(submittedKeys[0], 'key-seed')
  }
  {
    const { coordinator, state, submittedKeys, polled, input, seed } = await dappFundingFixture()
    seed({ gasStatus: 'FAILED' })
    const restored = await coordinator.start(input())
    assert.equal(restored.id, 'task-seed')
    assert.equal(restored.gasStatus, 'PENDING')
    state.balance = '30'
    await coordinator.resume()
    assert.equal((await coordinator.get('task-seed')).status, 'completed')
    // The possibly-charged request is only re-queried, never re-created.
    assert.deepEqual(polled.filter(id => id === 'gas-9').length > 0, true)
    assert.deepEqual(submittedKeys, [])
  }
})

test('an unknown create outcome keeps the idempotency key; a rejection releases it', async () => {
  const { NoirApiError } = await import('../../../src/services/api/noir-api-client.ts')
  {
    const { coordinator, state, submittedKeys, input } = await dappFundingFixture()
    state.createError = new NoirApiError('Noir API network request failed', null, null)
    const first = await coordinator.start(input())
    await coordinator.resume()
    const failed = await coordinator.get(first.id)
    assert.equal(failed.status, 'failed')
    assert.equal(failed.gasSubmission, 'sent')
    state.createError = null
    state.balance = '30'
    // The same task and the same key retry the request.
    const retried = await coordinator.start(input())
    assert.equal(retried.id, first.id)
    await coordinator.resume()
    assert.equal((await coordinator.get(first.id)).status, 'completed')
    assert.deepEqual(submittedKeys, [first.idempotencyKey])
  }
  {
    const { coordinator, state, submittedKeys, input } = await dappFundingFixture()
    state.createError = new NoirApiError(
      'A new Gas Station submission requires a new attempt.',
      400,
      2004
    )
    const first = await coordinator.start(input())
    await coordinator.resume()
    const failed = await coordinator.get(first.id)
    assert.equal(failed.status, 'failed')
    assert.equal(failed.gasSubmission, 'not-accepted')
    state.createError = null
    state.balance = '30'
    const fresh = await coordinator.start(input())
    assert.notEqual(fresh.id, first.id)
    await coordinator.resume()
    assert.equal((await coordinator.get(fresh.id)).status, 'completed')
    assert.deepEqual(submittedKeys, [fresh.idempotencyKey])
  }
})

test('funding pins the Station signing wallet before the first send and reuses it on retries', async () => {
  const { coordinator, state, submittedKeys, signedExpected, input } = await dappFundingFixture()
  state.createError = new Error('network down')
  const first = await coordinator.start(input())
  await coordinator.resume()
  const failed = await coordinator.get(first.id)
  assert.equal(failed.status, 'failed')
  assert.equal(failed.gasSubmission, 'sent')
  assert.equal(failed.signerKeyDomainId, 'wallet')
  assert.deepEqual(signedExpected, ['wallet'])
  // The primary wallet changes mid-task; the retry must still sign as the recorded wallet.
  state.signerWallet = 'wallet-other'
  state.createError = null
  state.balance = '30'
  const retried = await coordinator.start(input())
  assert.equal(retried.id, first.id)
  await coordinator.resume()
  assert.equal((await coordinator.get(first.id)).status, 'completed')
  assert.deepEqual(signedExpected, ['wallet', 'wallet'])
  assert.deepEqual(submittedKeys, [first.idempotencyKey])
})

test('a signing-wallet pin that cannot be persisted stops the gas request', async () => {
  const { coordinator, state, submittedKeys, signedExpected, input } = await dappFundingFixture()
  const task = await coordinator.start(input())
  state.storageWriteFailures = 1
  await coordinator.resume()
  const waiting = await coordinator.get(task.id)
  // Nothing was signed or sent while the pin was only in memory.
  assert.equal(waiting.status, 'funding')
  assert.equal(waiting.signerKeyDomainId, undefined)
  assert.deepEqual(signedExpected, [])
  assert.deepEqual(submittedKeys, [])
  // The next advance records the pin and proceeds.
  state.balance = '30'
  await coordinator.resume()
  const completed = await coordinator.get(task.id)
  assert.equal(completed.status, 'completed')
  assert.equal(completed.signerKeyDomainId, 'wallet')
  assert.deepEqual(signedExpected, ['wallet'])
  assert.deepEqual(submittedKeys, [task.idempotencyKey])
})

test('other continuation kinds still require an activity intent', async () => {
  const { coordinator, input } = await dappFundingFixture()
  await assert.rejects(
    coordinator.start({
      ...input(),
      continuation: {
        kind: 'public-send',
        assetId: 'eip155:1/slip44:60',
        recipient: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd',
        amountRaw: '1',
        sourceAddress: '0xabcdefabcdefabcdefabcdefabcdefabcdefabcd'
      }
    }),
    /Gas Station funding request is invalid/
  )
})

test('a completed dApp task reports its continuation failure through the page copy', async () => {
  const sessionKey = 'dapp-completed-session'
  const outcome = await runGasStationFunding(
    {
      sessionKey,
      start: {},
      continue: async () => {
        throw new Error('review stale')
      },
      describeError: cause => cause.message,
      describeCompletedError: cause => `custom:${cause.message}`,
      t: english
    },
    {
      start: async () => ({ id: 'task-1' }),
      wait: async () => ({ id: 'task-1', status: 'completed', gasStatus: 'SETTLED' })
    }
  )
  assert.deepEqual(outcome, { error: 'custom:review stale', resumable: true })
  assert.equal(readNetworkFeeSession(sessionKey).fundingTaskId, 'task-1')
})

test('dApp funding start validates the signer address by chain', async () => {
  const { coordinator, state } = await dappFundingFixture()
  const nearInput = (sourceAddress, recipient = sourceAddress) => ({
    chainId: 'near:mainnet',
    chain: 'near',
    recipient,
    amount: '24',
    intentKey: 'dapp:request-near',
    expiresAt: 2_000,
    continuation: { kind: 'dapp-transaction', sourceAddress, requiredNativeRaw: '30' }
  })
  const task = await coordinator.start(nearInput('alice.near'))
  assert.equal(task.status, 'funding')
  assert.equal(task.chainId, 'near:mainnet')
  await assert.rejects(coordinator.start(nearInput('not an account!')), /invalid/)
  // NEAR account IDs are canonical, so a different case is a different (invalid) address.
  await assert.rejects(coordinator.start(nearInput('Alice.near')), /invalid/)
  await assert.rejects(coordinator.start(nearInput('alice.near', 'bob.near')), /invalid/)
  // Settle the task so the coordinator's poll timer stops keeping the runner alive.
  state.balance = '30'
  await coordinator.resume()
  assert.equal((await coordinator.get(task.id)).status, 'completed')
})

test('NEAR dApp funding reads the pending review and covers protocol prepayment', async t => {
  const near = getNearNetworkConfigs().find(network => network.chainId === 'near:mainnet')
  let amount = '1000000000000000000000000'
  t.mock.method(globalThis, 'fetch', async (_url, init) => {
    const { id, method, params } = JSON.parse(init.body)
    const reply = body => Response.json({ jsonrpc: '2.0', id, ...body })
    if (method === 'status') {
      return reply({
        result: {
          chain_id: near.network,
          sync_info: { latest_block_hash: '11111111111111111111111111111111' }
        }
      })
    }
    if (method === 'genesis_config') {
      return reply({
        result: {
          chain_id: near.network,
          genesis_height: near.genesisHeight,
          genesis_time: near.genesisTime
        }
      })
    }
    if (method === 'block') {
      return reply({ result: { header: { height: near.genesisHeight, hash: near.genesisHash } } })
    }
    assert.equal(params.request_type, 'view_account')
    return reply({
      result: {
        amount,
        locked: '0',
        code_hash: '11111111111111111111111111111111',
        storage_usage: 182,
        storage_paid_at: 0,
        block_height: 1,
        block_hash: '11111111111111111111111111111111'
      }
    })
  })
  const pending = {
    signerId: 'alice.near',
    depositsRaw: '1000000000000000000000000',
    storageReserveRaw: '2000000000000000000000000',
    maximumFeeRaw: '223182562500000000000',
    gasUnits: '223182562500',
    requiredNativeRaw: '3223182562500000000000000'
  }
  const deps = overrides => ({
    network: 'mainnet',
    isUnavailable: () => false,
    readQuote: async () => assert.fail('not a swap'),
    readPendingSwapFunding: async () => null,
    readPendingNearTransfer: async () => null,
    readConfidentialPlan: async () => assert.fail('not a confidential plan'),
    readPendingDAppFunding: async requestId => ({ requestId, ...pending, ...overrides })
  })
  const action = { kind: 'dapp-transaction', requestId: 'approval:9' }

  // A low balance funds whatever the protocol prepayment still lacks.
  assert.deepEqual(await readNearGasStationFunding(action, deps()), {
    sourceAddress: 'alice.near',
    accountActive: true,
    gasAmountRaw: nearDAppGasBudgetYocto(pending.gasUnits),
    amountRaw: '2223182562500000000000000'
  })
  assert.equal(nearDAppGasBudgetYocto('100000000000000'), (10n ** 22n).toString())
  // Once balance covers the RPC-priced prepayment, the same gas budget still sets the top-up.
  amount = '5000000000000000000000000'
  assert.equal((await readNearGasStationFunding(action, deps())).amountRaw, '22318256250000000000')
  // Deposits are principal and never funded.
  amount = '1'
  await assert.rejects(readNearGasStationFunding(action, deps()), /principal/)
  // Without the still-open review there is nothing to compute from.
  await assert.rejects(
    readNearGasStationFunding(action, { ...deps(), readPendingDAppFunding: async () => null }),
    /unavailable/
  )
})

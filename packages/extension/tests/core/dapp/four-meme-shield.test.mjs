import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  parseFourMemeParams,
  readFourMemeApprove,
  readFourMemeMcaFunding,
  readFourMemeQuery,
  readFourMemeSignMessage,
  readFourMemeExecution,
  readFourMemeMcaSetupQuote,
  readFourMemeMcaSetupStatus,
  readFourMemeQuote,
  readFourMemeStatusUpdate,
  hasFourMemeQuoteScope
} from '../../../src/core/dapp/four-meme/params.ts'
import {
  fourMemeApprovalSessionKey,
  hasFourMemeApproval,
  writeFourMemeApproval
} from '../../../src/background/dapp/four-meme/session.ts'
import { fourMemeGasIdempotencyKey } from '../../../src/services/dapp/four-meme/gas-key.ts'
import {
  estimateFourMemeReceivingGasFee,
  estimateFourMemeReceivingNativeCost,
  ensureFourMemeSignedGas,
  estimateFourMemeTransactionGasLimit,
  fourMemeFundedNativeCost,
  fourMemeGasShortfall,
  fourMemePublicRpcMessage,
  fourMemeShieldFailure,
  fourMemeTransactionValue,
  isFourMemeInsufficientNativeFunds
} from '../../../src/services/dapp/four-meme/gas-estimate.ts'
import { EvmRpcError } from '../../../src/infrastructure/chains/evm/evm-rpc-client.ts'
import { fourMemeBuildDigest } from '../../../src/core/dapp/four-meme/digest.ts'
import { isBlockingFourMemeRequest } from '../../../src/background/dapp/four-meme/store.ts'
import {
  FOUR_MEME_OMNI_TRADE_REPORT_PATH,
  fourMemeOmniTradeReportBody,
  isFourMemeOmniTradeFailed,
  readFourMemeOmniTradeHistoryRecordId,
  readFourMemeOmniTradeReportRecordId
} from '../../../src/services/dapp/four-meme/order-status.ts'
import { normalizeOrderStatus } from '../../../src/services/clients/crosschain-dex/protocol.ts'
import { ShieldProviderError } from '../../../src/core/dapp/shield-provider.ts'
import { FeeQuoteRegistry } from '../../../src/core/zcash/fee-quotes.ts'
import { marginalFeeForTier } from '../../../src/core/zcash/fee-policy.ts'
import { parseKeyringCommand } from '../../../src/core/keyring/protocol/commands.ts'
import {
  deriveFourMemeAddress,
  fourMemeKeyringTransaction,
  signFourMemeTransaction
} from '../../../src/infrastructure/keyring/multichain/four-meme-key.ts'
import { encodeFunctionData, parseAbi } from 'viem'
import { fourMemeTokenAmountRaw } from '../../../src/services/dapp/four-meme/bsc.ts'
import { readFinalizedFourMemeExecution } from '../../../src/services/dapp/four-meme/finalize-parse.ts'

const fourMeme = {
  chain: 56,
  token: {
    chainId: 56,
    assetId: 'eip155:56/erc20:0x1ba42e5193dfa8b03d15dd1b86a3113bbbef8eeb'
  },
  referenceId: 'order-1'
}

test('four.meme params normalize chain and token', () => {
  const parsed = parseFourMemeParams(fourMeme)
  assert.equal(parsed.chain, 'eip155:56')
  assert.equal(parsed.token.assetId, 'eip155:56/erc20:0x1ba42e5193dfa8b03d15dd1b86a3113bbbef8eeb')
  assert.equal(parsed.referenceId, 'order-1')
})

test('four.meme queries reject mixed scopes', () => {
  assert.throws(
    () => readFourMemeQuery('shield_getReceivingAddress', { fourMeme, unshield: fourMeme }),
    error => error instanceof ShieldProviderError
  )
  assert.equal(
    readFourMemeQuery('shield_getShieldStatus', { unshield: fourMeme }).direction,
    'unshield'
  )
  assert.equal(
    readFourMemeQuery('shield_getFourMemePayer', { unshield: fourMeme }).direction,
    'unshield'
  )
  assert.equal(readFourMemeQuery('shield_getFourMemeMcaFunding', { fourMeme }).direction, 'shield')
})

test('Gas Station idempotency keys stay within 64 characters', async () => {
  const shield = await fourMemeGasIdempotencyKey('shield', 'x'.repeat(128), 'execute', 'req-1')
  const retry = await fourMemeGasIdempotencyKey('shield', 'x'.repeat(128), 'execute', 'req-1')
  const next = await fourMemeGasIdempotencyKey('shield', 'x'.repeat(128), 'execute', 'req-2')
  const unshield = await fourMemeGasIdempotencyKey('unshield', 'x'.repeat(128), 'execute', 'req-1')
  const mca = await fourMemeGasIdempotencyKey('shield', 'x'.repeat(128), 'mca')
  const topUp = await fourMemeGasIdempotencyKey(
    'shield',
    'x'.repeat(128),
    'execute',
    'req-1',
    '21986236619347'
  )
  assert.equal(shield.startsWith('fm:'), true)
  assert.equal(unshield.startsWith('fu:'), true)
  assert.equal(shield.length <= 64, true)
  assert.equal(unshield.length <= 64, true)
  assert.equal(mca.length <= 64, true)
  assert.equal(topUp.length <= 64, true)
  assert.equal(shield, retry)
  assert.equal(shield === next, false)
  assert.equal(shield === unshield, false)
  assert.equal(shield === mca, false)
  assert.equal(shield === topUp, false)
})

test('Shield execution requires a request id', () => {
  const execution = readFourMemeExecution(
    {
      layer: 'near-confidential',
      amount: '0.10',
      fourMeme,
      requestId: 'shield-2',
      quoteId: 'quote-1'
    },
    'shield'
  )
  assert.equal(execution.requestId, 'shield-2')
  assert.equal(execution.params.referenceId, 'order-1')
  assert.equal(execution.quoteId, 'quote-1')
  assert.throws(
    () =>
      readFourMemeExecution(
        {
          layer: 'near-confidential',
          amount: '0.10',
          fourMeme,
          quoteId: 'quote-1'
        },
        'shield'
      ),
    error => error instanceof ShieldProviderError
  )
  assert.throws(
    () =>
      readFourMemeExecution(
        {
          layer: 'near-confidential',
          amount: '0.10',
          fourMeme,
          requestId: 'shield-2',
          quoteId: 'quote-1',
          build: {},
          review: {}
        },
        'shield'
      ),
    error => error instanceof ShieldProviderError
  )
})

test('four.meme quotes use the omni-trade layer', () => {
  assert.equal(
    hasFourMemeQuoteScope('shield_getQuote', { layer: 'omni-trade', amount: '0.10', fourMeme }),
    true
  )
  const quote = readFourMemeQuote({
    layer: 'omni-trade',
    amount: '0.10',
    unshield: fourMeme
  })
  assert.equal(quote.direction, 'unshield')
  assert.equal(quote.amount, '0.10')
  assert.throws(
    () =>
      readFourMemeQuote({
        layer: 'near-confidential',
        amount: '0.10',
        fourMeme
      }),
    error => error instanceof ShieldProviderError
  )
})

test('MCA 1Click setup methods accept four.meme scope', () => {
  const quote = readFourMemeMcaSetupQuote({
    layer: 'near-confidential',
    amount: '0.10',
    fourMeme,
    dry: true,
    paymentAmount: '63000',
    refundTo: '0x2222222222222222222222222222222222222222',
    customRecipientMsg: '{"w":[]}'
  })
  assert.equal(quote.dry, true)
  assert.equal(quote.paymentAmount, '63000')
  const status = readFourMemeMcaSetupStatus({
    unshield: fourMeme,
    depositAddress: '0x3333333333333333333333333333333333333333'
  })
  assert.equal(status.direction, 'unshield')
  assert.equal(status.depositAddress, '0x3333333333333333333333333333333333333333')
})

test('Gas Station funds only the estimated native shortfall', () => {
  assert.equal(fourMemeGasShortfall(0n, 1500n), 1500n)
  assert.equal(fourMemeGasShortfall(400n, 1500n), 1100n)
  assert.equal(fourMemeGasShortfall(1500n, 1500n), 0n)
  assert.equal(fourMemeGasShortfall(2000n, 1500n), 0n)
})

test('Gas Station native cost includes the Omni Bridge relayer fee', () => {
  assert.equal(
    fourMemeTransactionValue([
      { to: '0x1', data: '0x', value: '0' },
      { to: '0x2', data: '0x', value: '21986236619347' }
    ]),
    21986236619347n
  )
  assert.equal(fourMemeFundedNativeCost(1000n, 21986236619347n), 1200n + 21986236619347n)
  const error = new Error('EVM RPC request failed')
  error.rpcMessage =
    'insufficient funds for gas * price + value: address 0x8e4 have 0 want 21986236619347'
  assert.equal(isFourMemeInsufficientNativeFunds(error), true)
  assert.equal(isFourMemeInsufficientNativeFunds(new Error('execution reverted')), false)
  const outOfFunds = new Error('EVM RPC request failed')
  outOfFunds.rpcMessage = 'EVM error: OutOfFunds'
  assert.equal(isFourMemeInsufficientNativeFunds(outOfFunds), true)
})

test('signed gas funding covers the shortfall and includes bridge value once', async () => {
  let balance = 50n
  const amounts = []
  await ensureFourMemeSignedGas({
    rpc: { getNativeBalance: async () => balance.toString() },
    address: '0x1111111111111111111111111111111111111111',
    transaction: { value: '0x19' },
    gasLimit: 100n,
    gasPrice: 2n,
    fund: async amount => {
      amounts.push(amount)
      balance += BigInt(amount)
    },
    onStatus: async () => undefined
  })
  assert.deepEqual(amounts, ['215'])
})

test('funding and signing use the larger of estimateGas and sequential gas', async () => {
  const from = '0x1111111111111111111111111111111111111111'
  const approve = {
    to: '0x2222222222222222222222222222222222222222',
    data: '0x095ea7b3',
    value: '0'
  }
  const bridge = {
    to: '0x3333333333333333333333333333333333333333',
    data: '0xdeb915b8',
    value: '5'
  }
  const rpc = {
    getGasPrice: async () => '2',
    getNativeBalance: async () => '0',
    estimateGas: async call => (call.data === '0xdeb915b8' ? '150539' : '51235'),
    estimateGasAfterCall: async () => '165654'
  }
  const approveLimit = (((51235n * 12n + 9n) / 10n) * 11n + 9n) / 10n
  const estimatedBridge = (150539n * 12n + 9n) / 10n
  const bridgeLimit = ((estimatedBridge > 165654n ? estimatedBridge : 165654n) * 11n + 9n) / 10n
  assert.equal(await estimateFourMemeTransactionGasLimit(rpc, from, bridge, approve), bridgeLimit)
  assert.equal(
    await estimateFourMemeReceivingGasFee(rpc, from, [approve, bridge]),
    (approveLimit + bridgeLimit) * 2n
  )
  assert.equal(
    await estimateFourMemeReceivingNativeCost(rpc, from, [approve, bridge]),
    (approveLimit + bridgeLimit) * 2n + 5n
  )

  const sequentialWins = {
    ...rpc,
    estimateGas: async () => '100000',
    estimateGasAfterCall: async () => '132000'
  }
  assert.equal(
    await estimateFourMemeTransactionGasLimit(sequentialWins, from, bridge, approve),
    (132000n * 11n + 9n) / 10n
  )

  const allowancePending = {
    ...rpc,
    estimateGas: async call => {
      if (call.data === '0xdeb915b8') {
        throw new EvmRpcError('rpc-error', 'EVM RPC request failed', {
          code: 3,
          message:
            'execution reverted: BEP20: transfer amount exceeds allowance: 0x08c379a00000000000000000000000000000000000000000000000000000000000000020000000000000000000000000000000000000000000000000000000000000002842455032303a207472616e7366657220616d6f756e74206578636565647320616c6c6f77616e6365000000000000000000000000000000000000000000000000'
        })
      }
      return '51235'
    },
    estimateGasAfterCall: async () => '165654'
  }
  assert.equal(
    await estimateFourMemeTransactionGasLimit(allowancePending, from, bridge, approve),
    (165654n * 11n + 9n) / 10n
  )
  assert.equal(
    await estimateFourMemeReceivingGasFee(allowancePending, from, [approve, bridge]),
    (approveLimit + (165654n * 11n + 9n) / 10n) * 2n
  )
})

test('Shield execution returns the node rpcMessage instead of the generic RPC wrapper', () => {
  const reverted = new Error('EVM RPC request failed')
  reverted.rpcMessage = 'execution reverted: invalid fee'
  assert.equal(fourMemePublicRpcMessage(reverted), 'execution reverted: invalid fee')
  const mapped = fourMemeShieldFailure(reverted)
  assert.equal(mapped instanceof ShieldProviderError, true)
  assert.equal(mapped.code, 4900)
  assert.equal(mapped.message, 'execution reverted: invalid fee')

  const outOfFunds = new Error('EVM RPC request failed')
  outOfFunds.rpcMessage = 'EVM error: OutOfFunds'
  const hinted = fourMemeShieldFailure(outOfFunds)
  assert.equal(hinted instanceof ShieldProviderError, true)
  assert.equal(
    hinted.message,
    'Add a little BNB to the receiving address and retry. The cross-chain Shield step needs a small BNB balance.'
  )
})

test('pre-funding gas estimates use a temporary native balance before the fixed fallback', async () => {
  const from = '0x1111111111111111111111111111111111111111'
  const estimates = []
  const rpc = {
    getGasPrice: async () => '2',
    getNativeBalance: async () => '0',
    estimateGas: async (call, _signal, override) => {
      estimates.push(override)
      if (!override) {
        throw new EvmRpcError('rpc-error', 'rpc failed', {
          code: -32000,
          message: 'insufficient funds for gas * price + value'
        })
      }
      return '21000'
    },
    estimateGasAfterCall: async () => null
  }
  const fee = await estimateFourMemeReceivingGasFee(rpc, from, [
    { to: '0x2222222222222222222222222222222222222222', data: '0x', value: '5' }
  ])
  assert.equal(fee, ((25200n * 11n + 9n) / 10n) * 2n)
  assert.deepEqual(estimates, [{ address: from, balanceRaw: (100n * 10n ** 18n + 5n).toString() }])

  const fallbacks = []
  const unsupported = {
    ...rpc,
    estimateGas: async (_call, _signal, override) => {
      fallbacks.push(Boolean(override))
      throw override
        ? new EvmRpcError('rpc-error', 'rpc failed', { code: -32602, message: 'invalid params' })
        : Object.assign(new Error('insufficient funds'), {
            rpcMessage: 'insufficient funds for gas * price + value'
          })
    }
  }
  const fallbackFee = await estimateFourMemeReceivingGasFee(unsupported, from, [
    { to: '0x2222222222222222222222222222222222222222', data: '0x', value: '5' }
  ])
  assert.deepEqual(fallbacks, [true, false])
  assert.equal(fallbackFee, ((((500_000n * 12n + 9n) / 10n) * 11n + 9n) / 10n) * 2n)
})

test('MCA channel parsers accept scoped approval, signing, and funding payloads', () => {
  const review = {
    estimatedReceived: '0.1',
    estimatedTime: '3-10 min',
    totalFee: '0.01',
    expiresAt: Date.now() + 30_000
  }
  const approval = readFourMemeApprove({
    layer: 'near-confidential',
    amount: '0.10',
    fourMeme,
    quoteId: 'quote-1',
    review
  })
  assert.equal(approval.direction, 'shield')
  assert.equal(approval.quoteId, 'quote-1')
  const signing = readFourMemeSignMessage({
    layer: 'near-confidential',
    amount: '0.10',
    unshield: fourMeme,
    message: 'mca-message'
  })
  assert.equal(signing.direction, 'unshield')
  assert.equal(signing.message, 'mca-message')
  const funding = readFourMemeMcaFunding({
    layer: 'near-confidential',
    amount: '0.10',
    fourMeme,
    nativeTransfer: {
      to: '0x1111111111111111111111111111111111111111',
      value: '450000000000000',
      from: '0x2222222222222222222222222222222222222222'
    }
  })
  assert.equal(funding.nativeTransfer.to, '0x1111111111111111111111111111111111111111')
  assert.equal(funding.nativeTransfer.value, '450000000000000')
  assert.equal(
    readFourMemeStatusUpdate({
      layer: 'near-confidential',
      amount: '0.10',
      fourMeme,
      status: 'setting-up-account'
    }).status,
    'setting-up-account'
  )
  assert.throws(
    () =>
      readFourMemeMcaFunding({
        layer: 'near-confidential',
        amount: '0.10',
        fourMeme
      }),
    error => error instanceof ShieldProviderError
  )
})

test('leftover approval, gas wait, or MCA setup does not block the next Shield request', () => {
  assert.equal(
    isBlockingFourMemeRequest({ status: 'awaiting-approval', requestId: 'shield-1' }, 'shield-2'),
    false
  )
  assert.equal(
    isBlockingFourMemeRequest({ status: 'awaiting-gas', requestId: 'shield-1' }, 'shield-2'),
    false
  )
  assert.equal(isBlockingFourMemeRequest({ status: 'setting-up-account' }, 'shield-2'), false)
  assert.equal(
    isBlockingFourMemeRequest({ status: 'bridging', requestId: 'shield-1' }, 'shield-2'),
    true
  )
  assert.equal(
    isBlockingFourMemeRequest({ status: 'bridging', requestId: 'shield-1' }, 'shield-1'),
    false
  )
})

test('MCA approval sessions last long enough for account creation', () => {
  const sessionKey = fourMemeApprovalSessionKey({
    origin: 'http://localhost:5003',
    scope: { network: 'mainnet', keyDomainId: 'wallet-1', accountId: 'account-1' },
    direction: 'shield',
    referenceId: 'order-1',
    requestId: 'shield-1',
    amount: '0.10',
    from: '0x1111111111111111111111111111111111111111',
    to: 'u1shielded'
  })
  const nextRequest = fourMemeApprovalSessionKey({
    origin: 'http://localhost:5003',
    scope: { network: 'mainnet', keyDomainId: 'wallet-1', accountId: 'account-1' },
    direction: 'shield',
    referenceId: 'order-1',
    requestId: 'shield-2',
    amount: '0.10',
    from: '0x1111111111111111111111111111111111111111',
    to: 'u1shielded'
  })
  writeFourMemeApproval(sessionKey, Date.now() + 1_000, true)
  assert.equal(hasFourMemeApproval(sessionKey), true)
  assert.equal(hasFourMemeApproval(nextRequest), false)
})

test('four.meme signing payloads keep gas and value as keyring-safe strings', async () => {
  const transaction = fourMemeKeyringTransaction({
    nonce: '0',
    gas: '500000',
    gasPrice: '50000000',
    to: '0x073C8a225c8Cf9d3f9157F5C1a1DbE02407f5720',
    data: '0xdeb915b8',
    value: '21986236619347'
  })
  assert.equal(typeof transaction.gas, 'string')
  assert.equal(typeof transaction.gasPrice, 'string')
  assert.equal(typeof transaction.value, 'string')
  parseKeyringCommand({
    protocolVersion: 2,
    commandId: 'keyring-command:four-meme-sign',
    engine: 'multichain',
    operation: 'signing.sign-four-meme',
    binding: {
      kind: 'credential',
      keyDomainId: 'wallet-1',
      credentialGenerationId: 'gen-1',
      globalUnlockEpoch: '1'
    },
    deadlineAt: Date.now() + 30_000,
    payload: {
      vault: { ciphertext: 'x' },
      password: 'secret',
      accountIndex: 0,
      addressIndex: 0,
      kind: 'transaction',
      transaction
    }
  })
  assert.throws(
    () =>
      parseKeyringCommand({
        protocolVersion: 2,
        commandId: 'keyring-command:four-meme-sign',
        engine: 'multichain',
        operation: 'signing.sign-four-meme',
        binding: {
          kind: 'credential',
          keyDomainId: 'wallet-1',
          credentialGenerationId: 'gen-1',
          globalUnlockEpoch: '1'
        },
        deadlineAt: Date.now() + 30_000,
        payload: {
          vault: { ciphertext: 'x' },
          password: 'secret',
          accountIndex: 0,
          addressIndex: 0,
          kind: 'transaction',
          transaction: { ...transaction, gas: 500000n, value: 21986236619347n }
        }
      }),
    error => error?.code === 'INVALID_COMMAND'
  )

  const seed = new Uint8Array(64).fill(7)
  const signed = await signFourMemeTransaction(seed, 0, 0, transaction)
  assert.equal(signed.startsWith('0x'), true)
  assert.equal(deriveFourMemeAddress(seed, 0, 0).startsWith('0x'), true)
})

test('four.meme reports Omni Trade delivery and maps order status', () => {
  assert.equal(FOUR_MEME_OMNI_TRADE_REPORT_PATH, '/crosschain/swap/report')
  assert.equal(
    readFourMemeOmniTradeReportRecordId({
      id: 18056,
      from_hash: '0x7ef0d5f10ec208b7b30e41024942ef7d8560846c74d8f6fc45e683c0514ffe28'
    }),
    '18056'
  )
  assert.equal(readFourMemeOmniTradeReportRecordId(null), undefined)
  assert.equal(
    readFourMemeOmniTradeHistoryRecordId(
      {
        record_list: [
          {
            id: 18071,
            from_hash: '0xf372d1ae95999fc647b0834595d9267db5792ffc1c88de6660606f05c07dbe30'
          }
        ]
      },
      '0xf372d1ae95999fc647b0834595d9267db5792ffc1c88de6660606f05c07dbe30'
    ),
    '18071'
  )

  const shieldReport = fourMemeOmniTradeReportBody({
    direction: 'shield',
    amount: '0.002',
    sender: '0x85de3268ec1bf7a8d675d9f339b0f88dd3b3cd95',
    recipient: 'u1shielded',
    sourceHash: '0x1c45ef306e72254fc16feec24ee9901de0c715b4baa5bfff33e459502e9874c1',
    estimatedOut: '146349',
    quoteId: 'quote-1',
    depositAddress: '0x3333333333333333333333333333333333333333'
  })
  assert.equal(shieldReport.router, 'omniTrade')
  assert.equal(shieldReport.from_token, '0x1ba42e5193dfa8b03d15dd1b86a3113bbbef8eeb')
  assert.equal(shieldReport.to_token, 'zec')
  assert.equal(shieldReport.from_chain, '56')
  assert.equal(shieldReport.to_chain, 'zcash')
  assert.equal(shieldReport.amount_in, '2000000000000000')
  assert.equal(shieldReport.estimated_out, '146349')
  assert.equal(shieldReport.deposit_address, '0x3333333333333333333333333333333333333333')
  assert.equal(shieldReport.confidentiality, 'basic')
  assert.equal(shieldReport.omniTradeConfidentiality, 'basic')
  assert.equal(shieldReport.swapId, 'quote-1')
  assert.equal(
    'swapId' in
      fourMemeOmniTradeReportBody({
        direction: 'shield',
        sender: '0x85de3268ec1bf7a8d675d9f339b0f88dd3b3cd95',
        recipient: 'u1shielded',
        sourceHash: '0x1c45ef306e72254fc16feec24ee9901de0c715b4baa5bfff33e459502e9874c1',
        quoteId: 'fourmeme:order-1:1'
      }),
    false
  )

  const unshieldReport = fourMemeOmniTradeReportBody({
    direction: 'unshield',
    sender: 'u1shielded',
    recipient: '0x85de3268ec1bf7a8d675d9f339b0f88dd3b3cd95',
    sourceHash: 'e644e243bed4790cdcf69aa022ab8b29513f5487fa9f66f8cc9be555e4764f2f',
    depositAddress: 't1fc2ms67Pzw4V5eVdTQbrX1DfnZdTXJ8s6'
  })
  assert.equal(unshieldReport.from_token, 'zec')
  assert.equal(unshieldReport.to_token, '0x1ba42e5193dfa8b03d15dd1b86a3113bbbef8eeb')
  assert.equal(unshieldReport.from_chain, 'zcash')
  assert.equal(unshieldReport.to_chain, '56')
  assert.equal(unshieldReport.deposit_address, 't1fc2ms67Pzw4V5eVdTQbrX1DfnZdTXJ8s6')
  assert.equal('amount_in' in unshieldReport, false)

  assert.equal(normalizeOrderStatus({ status: 'SUCCESS' }), 'completed')
  assert.equal(normalizeOrderStatus({ status: 'PROCESSING' }), 'processing')
  assert.equal(isFourMemeOmniTradeFailed(normalizeOrderStatus({ status: 'FAILED' })), true)
  assert.equal(isFourMemeOmniTradeFailed(normalizeOrderStatus({ status: 'REFUNDED' })), true)
  assert.equal(isFourMemeOmniTradeFailed(normalizeOrderStatus({ status: 'EXPIRED' })), true)
  assert.equal(isFourMemeOmniTradeFailed(normalizeOrderStatus({ status: 'PENDING' })), false)
})

test('Unshield uses the approved standard Zcash fee tier', async () => {
  const registry = new FeeQuoteRegistry(
    () => 1_000,
    () => 'quote-1'
  )
  const context = {
    walletId: 'wallet-1',
    accountId: 0,
    network: 'mainnet',
    rpcUrl: 'https://rpc.example'
  }
  const quote = await registry.get(context, async () => 5_000)
  const standard = marginalFeeForTier('standard', quote.standardMarginalFeeZats)
  assert.equal(standard, 6_000)
  assert.equal(registry.validate(context, quote.id, standard).id, quote.id)
  assert.throws(
    () => registry.validate(context, quote.id, quote.standardMarginalFeeZats),
    /Network fee does not match the approved quote/
  )
})

test('Shield amount raw units use Binance-Peg ZEC decimals', () => {
  assert.equal(fourMemeTokenAmountRaw('0.10', 18), 100000000000000000n)
  assert.equal(fourMemeTokenAmountRaw('0.00161', 18) < fourMemeTokenAmountRaw('0.10', 18), true)
})

test('Privacy Mode finalize keeps a signed bridge transaction', () => {
  const abi = parseAbi(['function initTransfer(address,uint128,uint128,uint128,string,string)'])
  const unsignedBridge = JSON.stringify({ b: { s: [{ nonce: '4' }, ''] } })
  const signedBridge = JSON.stringify({ b: { s: [{ nonce: '4' }, 'ab'.repeat(65)] } })
  const encodeBridge = message =>
    encodeFunctionData({
      abi,
      functionName: 'initTransfer',
      args: ['0x1ba42e5193dfa8b03d15dd1b86a3113bbbef8eeb', 1n, 0n, 1n, 'near:mca.near', message]
    })
  const finalized = readFinalizedFourMemeExecution(
    {
      tx: {
        to: '0x073C8a225c8Cf9d3f9157F5C1a1DbE02407f5720',
        input: encodeBridge(signedBridge),
        value: '1',
        from: '0x8e4F2E7b394e63f75A212638e8311D622249650D'
      }
    },
    '0.10'
  )
  assert.equal(finalized.transaction?.data.startsWith('0xdeb915b8'), true)
  assert.equal(finalized.depositAddress, undefined)
  assert.equal(finalized.zcashTransfer, undefined)

  const shieldDeposit = '0x3333333333333333333333333333333333333333'
  const shieldedDeposit = readFinalizedFourMemeExecution(
    {
      deposit: { depositAddress: shieldDeposit },
      tx: {
        to: '0x073C8a225c8Cf9d3f9157F5C1a1DbE02407f5720',
        input: encodeBridge(signedBridge),
        value: '1',
        from: '0x8e4F2E7b394e63f75A212638e8311D622249650D'
      }
    },
    '0.10'
  )
  assert.equal(shieldedDeposit.transaction?.data.startsWith('0xdeb915b8'), true)
  assert.equal(shieldedDeposit.depositAddress, shieldDeposit)
  assert.equal(shieldedDeposit.zcashTransfer, undefined)
  assert.throws(
    () =>
      readFinalizedFourMemeExecution(
        {
          unsignedTx: {
            to: '0x073C8a225c8Cf9d3f9157F5C1a1DbE02407f5720',
            data: encodeBridge(unsignedBridge),
            value: '1'
          }
        },
        '0.10'
      ),
    /Privacy Mode execution failed/
  )
})

test('Privacy Mode unshield finalize keeps the Zcash deposit', () => {
  const depositAddress = 't1Ku2KLyndDPsR32jwnrTMd3yvi9tfFP8ML'
  const wrapped = readFinalizedFourMemeExecution(
    {
      chainType: 'utxo',
      fromChain: 'zcash',
      tx: {
        kind: 'zcash_transfer',
        amount: '160000',
        depositAddress,
        decimals: 8
      }
    },
    '0.0016'
  )
  assert.equal(wrapped.transaction, undefined)
  assert.equal(wrapped.zcashTransfer?.to, depositAddress)
  assert.equal(wrapped.depositAddress, depositAddress)
  assert.equal(wrapped.zcashTransfer?.amount, '0.0016')

  const nestedDeposit = readFinalizedFourMemeExecution(
    {
      deposit: { depositAddress },
      tx: { kind: 'utxo_transfer', amount: '160000' }
    },
    '0.0016'
  )
  assert.equal(nestedDeposit.zcashTransfer?.to, depositAddress)
  assert.equal(nestedDeposit.depositAddress, depositAddress)

  const liveDeposit = 't1ck3w7tWBPdu2sKH3umfNo9AyQcK7HsSLG'
  const liveBuild = readFinalizedFourMemeExecution(
    {
      code: 0,
      data: {
        chainType: 'utxo',
        fromChain: 'zcash',
        sender:
          'u12vgw888ehtj3y42epkehdxwf5m39g2laejtnld0gc2czn8d8q6jsfrdqv38er7lg7h0aq0wdj6rv0rhewwa2gy9565ww79ctdgqh4nrz3vnvzqjuyt74p7whacmxf8fgcze0ug4fc4mh44mnkx46utjvwy4588wc87jzgpfmwsdng77w',
        tx: {
          kind: 'utxo_transfer',
          amount: '138000',
          depositAddress: liveDeposit,
          depositMemo: '',
          decimals: 8,
          chain: 'zec',
          chainId: 'zcash'
        },
        deposit: {
          depositAddress: liveDeposit,
          depositMemo: ''
        }
      }
    },
    '0.00138'
  )
  assert.equal(liveBuild.transaction, undefined)
  assert.equal(liveBuild.zcashTransfer?.to, liveDeposit)
  assert.equal(liveBuild.depositAddress, liveDeposit)
  assert.equal(liveBuild.zcashTransfer?.amount, '0.00138')
})

test('build digest changes when the locked amount changes', () => {
  const base = {
    quoteId: 'quote-1',
    direction: 'shield',
    referenceId: 'order-1',
    amount: '0.10'
  }
  assert.equal(
    fourMemeBuildDigest(base) === fourMemeBuildDigest({ ...base, amount: '0.11' }),
    false
  )
})

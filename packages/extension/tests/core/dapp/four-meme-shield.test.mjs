import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  parseFourMemeParams,
  readFourMemeApprove,
  readFourMemeMcaFunding,
  readFourMemeQuery,
  readFourMemeSignMessage,
  readFourMemeExecution,
  readFourMemeStatusUpdate
} from '../../../src/background/four-meme/params.ts'
import {
  fourMemeApprovalSessionKey,
  hasFourMemeApproval,
  writeFourMemeApproval
} from '../../../src/background/four-meme/session.ts'
import { isFourMemeOrigin } from '../../../src/background/four-meme/origin.ts'
import { fourMemeGasIdempotencyKey } from '../../../src/background/four-meme/gas-key.ts'
import {
  fourMemeGasShortfall,
  fourMemeTransactionValue,
  isFourMemeInsufficientNativeFunds
} from '../../../src/background/four-meme/gas-estimate.ts'
import { fourMemeBuildDigest } from '../../../src/background/four-meme/digest.ts'
import {
  hasFourMemeDestinationReceive,
  isFourMemeShieldSettled,
  isFourMemeUnshieldSettled
} from '../../../src/background/four-meme/status.ts'
import { ShieldProviderError } from '../../../src/core/dapp/shield-provider.ts'
import { FeeQuoteRegistry } from '../../../src/core/zcash/fee-quotes.ts'
import { marginalFeeForTier } from '../../../src/core/zcash/fee-policy.ts'
import { parseKeyringCommand } from '../../../src/core/keyring/protocol/commands.ts'
import {
  deriveFourMemeAddress,
  fourMemeKeyringTransaction,
  signFourMemeTransaction
} from '../../../src/infrastructure/keyring/multichain/four-meme-key.ts'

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

test('four.meme queries reject mixed scopes and unregistered origins', () => {
  assert.equal(isFourMemeOrigin('https://four.meme'), true)
  assert.equal(isFourMemeOrigin('https://shop.example'), false)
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
  assert.equal(
    readFourMemeQuery('shield_getFourMemeMcaFunding', { fourMeme }).direction,
    'shield'
  )
})

test('Gas Station idempotency keys stay within 64 characters', async () => {
  const shield = await fourMemeGasIdempotencyKey('shield', 'x'.repeat(128), 'execute', 'req-1')
  const retry = await fourMemeGasIdempotencyKey('shield', 'x'.repeat(128), 'execute', 'req-1')
  const next = await fourMemeGasIdempotencyKey('shield', 'x'.repeat(128), 'execute', 'req-2')
  const unshield = await fourMemeGasIdempotencyKey('unshield', 'x'.repeat(128), 'execute', 'req-1')
  const mca = await fourMemeGasIdempotencyKey('shield', 'x'.repeat(128), 'mca')
  assert.equal(shield.startsWith('fm:'), true)
  assert.equal(unshield.startsWith('fu:'), true)
  assert.equal(shield.length <= 64, true)
  assert.equal(unshield.length <= 64, true)
  assert.equal(mca.length <= 64, true)
  assert.equal(shield, retry)
  assert.equal(shield === next, false)
  assert.equal(shield === unshield, false)
  assert.equal(shield === mca, false)
})

test('Shield execution requires a request id', () => {
  const execution = readFourMemeExecution(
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
  )
  assert.equal(execution.requestId, 'shield-2')
  assert.equal(execution.params.referenceId, 'order-1')
  assert.throws(
    () =>
      readFourMemeExecution(
        {
          layer: 'near-confidential',
          amount: '0.10',
          fourMeme,
          quoteId: 'quote-1',
          build: {},
          review: {}
        },
        'shield'
      ),
    error => error instanceof ShieldProviderError
  )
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
  const error = new Error('EVM RPC request failed')
  error.rpcMessage =
    'insufficient funds for gas * price + value: address 0x8e4 have 0 want 21986236619347'
  assert.equal(isFourMemeInsufficientNativeFunds(error), true)
  assert.equal(isFourMemeInsufficientNativeFunds(new Error('execution reverted')), false)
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

test('Shield completes after the destination receive even if leftover ZEC remains', () => {
  const confirmedAt = 1_767_000_000_000
  assert.equal(
    hasFourMemeDestinationReceive(
      [{ kind: 'receive', amount_zatoshis: 198_000, timestamp: 1_767_000_100 }],
      confirmedAt
    ),
    true
  )
  assert.equal(
    hasFourMemeDestinationReceive(
      [{ kind: 'receive', amount_zatoshis: 198_000, timestamp: 1_766_000_000 }],
      confirmedAt
    ),
    false
  )
  assert.equal(
    isFourMemeShieldSettled({ sourceSucceeded: true, destinationReceived: true }),
    true
  )
  assert.equal(
    isFourMemeShieldSettled({ sourceSucceeded: true, destinationReceived: false }),
    false
  )
  assert.equal(
    isFourMemeUnshieldSettled({
      currentBalanceRaw: '1915162918773645',
      previousBalanceRaw: '1915162918773645',
      depositAfterStart: true
    }),
    false
  )
  assert.equal(
    isFourMemeUnshieldSettled({
      currentBalanceRaw: '3915162918773645',
      previousBalanceRaw: '1915162918773645',
      depositAfterStart: false
    }),
    true
  )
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

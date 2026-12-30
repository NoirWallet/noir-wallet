import assert from 'node:assert/strict'
import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  assertNearTransferSigningMatchesPrepared,
  computeNearTransactionFingerprint,
  isNearPlaceholderNonce,
  parsePreparedNearTransfer,
  parsePreparedNearLendingSupply,
  prepareNearNativeTransfer,
  prepareNearTokenTransfer,
  parsePreparedNearTokenTransfer
} from '../../../../src/infrastructure/chains/near/index.ts'
import {
  encodeNearBase58,
  nearPublicKeyFromImplicitAccountId
} from '../../../../src/core/chains/near/identifiers.ts'
import { readStoredNearImplicitAddress } from '../../../../src/core/chains/near/transfer-signer.ts'
import { assertNearNamedAccountSigningKey } from '../../../../src/infrastructure/chains/near/near-named-account-signing-key.ts'
import { NEAR_ML_DSA_65_PUBLIC_KEY_BYTES } from '../../../../src/core/chains/near/keys/public-key.ts'
import { NEAR_ML_DSA_65_EXTRA_EXECUTION_GAS } from '../../../../src/core/chains/near/near-network-fee.ts'
import {
  NEAR_STORAGE_DEPOSIT_GAS,
  NEAR_STORAGE_DEPOSIT_YOCTO
} from '../../../../src/core/chains/near/near-intents-deposit-actions.ts'
import { createNearLendingSupplyMessage } from '../../../../src/core/chains/near/near-burrow-supply-binding.ts'

const signerId = '00'.repeat(32)
const publicKey = `ed25519:${'1'.repeat(32)}`
const mlDsaPublicKey = `ml-dsa-65:${encodeNearBase58(new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(7))}`
const unregisteredMlDsaPublicKey = `ml-dsa-65:${encodeNearBase58(new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(8))}`
const gasPriceYocto = 100_000_000n
const minimumGasPriceYocto = 1_000_000_000n
const receiverId = 'alice.testnet'
const blockHash = '11111111111111111111111111111111'

function account(accountId, amountRaw = '5000000000000000000000000') {
  return {
    accountId,
    amountRaw,
    lockedRaw: '0',
    storageUsage: 100,
    codeHash: blockHash,
    blockHash,
    blockHeight: 10
  }
}

function smallImplicitCosts() {
  return {
    chainId: 'near:testnet',
    minGasPurchasePriceRaw: '1000000000',
    accountCreationChargeRaw: '7000000000000000000000',
    storageAmountPerByteRaw: '10000000000000000000',
    actionReceiptCreation: { executionGas: '2', sendNotSirGas: '3', sendSirGas: '4' },
    transfer: { executionGas: '5', sendNotSirGas: '6', sendSirGas: '7' },
    createAccount: { executionGas: '8', sendNotSirGas: '9', sendSirGas: '10' },
    addFullAccessKey: { executionGas: '11', sendNotSirGas: '12', sendSirGas: '13' },
    functionCall: { executionGas: '0', sendNotSirGas: '0', sendSirGas: '0' },
    functionCallPerByte: { executionGas: '0', sendNotSirGas: '0', sendSirGas: '0' }
  }
}

function harness(overrides = {}) {
  const calls = []
  const rpc = {
    assertExpectedChain: async () => calls.push('attest'),
    getAccount: async accountId => {
      calls.push(`account:${accountId}`)
      return account(accountId)
    },
    getTransferRecipientAccount: async accountId => {
      calls.push(`recipient:${accountId}`)
      return account(accountId)
    },
    getAccessKey: async (accountId, publicKey) => {
      calls.push(`key:${accountId}:${publicKey}`)
      return {
        accountId,
        publicKey,
        nonce: '41',
        permission: { kind: 'full-access' },
        blockHash,
        blockHeight: 10
      }
    },
    getGasPrice: async () => (calls.push('gas-price'), '100000000'),
    getNativeTransferCostConfig: async () => {
      calls.push('costs')
      return {
        chainId: 'near:testnet',
        minGasPurchasePriceRaw: '1000000000',
        accountCreationChargeRaw: '0',
        storageAmountPerByteRaw: '10000000000000000000',
        actionReceiptCreation: {
          executionGas: '108059500000',
          sendNotSirGas: '108059500000',
          sendSirGas: '108059500000'
        },
        transfer: {
          executionGas: '115123062500',
          sendNotSirGas: '115123062500',
          sendSirGas: '115123062500'
        },
        createAccount: {
          executionGas: '1000',
          sendNotSirGas: '2000',
          sendSirGas: '3000'
        },
        addFullAccessKey: {
          executionGas: '4000',
          sendNotSirGas: '5000',
          sendSirGas: '6000'
        },
        functionCall: {
          executionGas: '0',
          sendNotSirGas: '0',
          sendSirGas: '0'
        },
        functionCallPerByte: {
          executionGas: '0',
          sendNotSirGas: '0',
          sendSirGas: '0'
        }
      }
    },
    ...overrides
  }
  return { rpc, calls }
}

test.describe('NEAR native transfer preparation', () => {
  test('binds the final full-access key nonce and protocol-derived fee to the transaction', async () => {
    const state = harness()
    const prepared = await prepareNearNativeTransfer({
      chainId: 'near:testnet',
      accountIndex: 0,
      signerId,
      publicKey,
      receiverId,
      depositYocto: '2000000000000000000000000',
      rpc: state.rpc
    })

    expect(prepared).toEqual({
      chainId: 'near:testnet',
      accountIndex: 0,
      signerId,
      publicKey,
      receiverId,
      depositYocto: '2000000000000000000000000',
      estimatedFeeYocto: '44636512500000000000',
      expectedFeeYocto: '44636512500000000000',
      maximumFeeYocto: '446365125000000000000',
      storageReserveYocto: '1000000000000000000000',
      totalRequiredYocto: '2001446365125000000000000',
      transaction: {
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId,
        receiverId,
        nonce: '42',
        blockHash,
        actions: [{ type: 'transfer', depositYocto: '2000000000000000000000000' }]
      }
    })
    expect(state.calls[0]).toBe('attest')
    expect(state.calls).toContain(`key:${signerId}:${publicKey}`)
    expect(state.calls).toContain(`recipient:${receiverId}`)
    expect(state.calls).not.toContain(`account:${receiverId}`)
    expect(state.calls).not.toContain(`recipient:${signerId}`)

    const fingerprint = await computeNearTransactionFingerprint(prepared.transaction)
    const signing = {
      chainId: prepared.chainId,
      operation: 'transaction',
      execution: { kind: 'internal' },
      summary: {
        schema: 'near.transaction.v1',
        review: { level: 'standard', issues: [] },
        fields: {
          signerId,
          publicKey: prepared.publicKey,
          nonce: '42',
          receiverId,
          blockHash,
          actions: [{ kind: 'transfer', depositYocto: prepared.depositYocto }]
        }
      },
      payloadFingerprint: { digestHex: fingerprint }
    }
    await expect(
      assertNearTransferSigningMatchesPrepared(prepared, signing)
    ).resolves.toBeUndefined()
    await expect(
      assertNearTransferSigningMatchesPrepared(prepared, {
        ...signing,
        summary: {
          ...signing.summary,
          fields: { ...signing.summary.fields, receiverId: 'mallory.testnet' }
        }
      })
    ).rejects.toThrow(/does not match/)
  })

  test('fails closed for missing accounts, missing or restricted keys, and reserved balance', async () => {
    const cases = [
      {
        code: 'recipient-not-found',
        overrides: { getTransferRecipientAccount: async () => null }
      },
      { code: 'access-key-not-found', overrides: { getAccessKey: async () => null } },
      {
        code: 'access-key-not-full-access',
        overrides: {
          getAccessKey: async (accountId, publicKey) => ({
            accountId,
            publicKey,
            nonce: '1',
            permission: {
              kind: 'function-call',
              allowanceRaw: null,
              receiverId,
              methodNames: []
            },
            blockHash,
            blockHeight: 1
          })
        }
      },
      {
        code: 'insufficient-fee-reserve',
        overrides: {
          getAccount: async accountId => account(accountId, '2000000000000000000000000')
        }
      }
    ]
    for (const entry of cases) {
      const state = harness(entry.overrides)
      await expect(
        prepareNearNativeTransfer({
          chainId: 'near:testnet',
          accountIndex: 0,
          signerId,
          publicKey,
          receiverId,
          depositYocto: '2000000000000000000000000',
          rpc: state.rpc
        })
      ).rejects.toMatchObject({ code: entry.code })
    }

    const stationPays = harness({
      getAccount: async accountId => account(accountId, '2000000000000000000000000')
    })
    await expect(
      prepareNearNativeTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId,
        publicKey,
        receiverId,
        depositYocto: '2000000000000000000000000',
        rpc: stationPays.rpc,
        stationPaysGas: true
      })
    ).resolves.toMatchObject({
      depositYocto: '2000000000000000000000000',
      maximumFeeYocto: '446365125000000000000',
      storageReserveYocto: '1000000000000000000000'
    })

    await expect(
      prepareNearNativeTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId,
        publicKey,
        receiverId,
        depositYocto: '6000000000000000000000000',
        rpc: harness().rpc
      })
    ).rejects.toMatchObject({ code: 'insufficient-funds' })
  })

  test('prepares a transfer that creates a missing implicit account', async () => {
    const implicitReceiver = 'ab'.repeat(32)
    const state = harness({
      getTransferRecipientAccount: async () => null,
      getNativeTransferCostConfig: async () => smallImplicitCosts()
    })
    const prepared = await prepareNearNativeTransfer({
      chainId: 'near:testnet',
      accountIndex: 0,
      signerId,
      publicKey,
      receiverId: implicitReceiver,
      depositYocto: '1',
      rpc: state.rpc
    })

    expect(prepared.transaction.actions).toEqual([{ type: 'transfer', depositYocto: '1' }])
    expect(prepared).toMatchObject({
      receiverId: implicitReceiver,
      depositYocto: '1',
      estimatedFeeYocto: '5600000000',
      expectedFeeYocto: '29000000000',
      maximumFeeYocto: '56000000000',
      storageReserveYocto: '1000000000000000000000',
      totalRequiredYocto: '1000000000056000000001'
    })
  })

  test('charges implicit-account gas when the 64-hex receiver already exists', async () => {
    const implicitReceiver = 'ab'.repeat(32)
    const state = harness({
      getNativeTransferCostConfig: async () => smallImplicitCosts()
    })
    const prepared = await prepareNearNativeTransfer({
      chainId: 'near:testnet',
      accountIndex: 0,
      signerId,
      publicKey,
      receiverId: implicitReceiver,
      depositYocto: '1',
      rpc: state.rpc
    })
    expect(prepared).toMatchObject({
      receiverId: implicitReceiver,
      depositYocto: '1',
      estimatedFeeYocto: '5600000000',
      expectedFeeYocto: '5600000000',
      maximumFeeYocto: '56000000000',
      transaction: {
        actions: [{ type: 'transfer', depositYocto: '1' }]
      }
    })

    const self = harness({
      getNativeTransferCostConfig: async () => smallImplicitCosts()
    })
    const selfPrepared = await prepareNearNativeTransfer({
      chainId: 'near:testnet',
      accountIndex: 0,
      signerId,
      publicKey,
      receiverId: signerId,
      depositYocto: '1',
      rpc: self.rpc
    })
    expect(selfPrepared).toMatchObject({
      estimatedFeeYocto: '6000000000',
      expectedFeeYocto: '6000000000',
      maximumFeeYocto: '60000000000',
      transaction: {
        actions: [{ type: 'transfer', depositYocto: '1' }]
      }
    })
  })

  test('rejects a missing named account and an implicit fee the sender cannot cover', async () => {
    const missingNamed = harness({
      getTransferRecipientAccount: async () => null,
      getNativeTransferCostConfig: async () => smallImplicitCosts()
    })
    await expect(
      prepareNearNativeTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId,
        publicKey,
        receiverId,
        depositYocto: '1',
        rpc: missingNamed.rpc
      })
    ).rejects.toMatchObject({ code: 'recipient-not-found' })

    const implicitReceiver = 'ab'.repeat(32)
    const short = harness({
      getAccount: async accountId => account(accountId, '1000000000016000000001'),
      getNativeTransferCostConfig: async () => smallImplicitCosts()
    })
    await expect(
      prepareNearNativeTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId,
        publicKey,
        receiverId: implicitReceiver,
        depositYocto: '1',
        rpc: short.rpc
      })
    ).rejects.toMatchObject({ code: 'insufficient-fee-reserve' })
  })

  test('supports a verified named signer, rejects an implicit key mismatch and nonce overflow', async () => {
    const state = harness()
    await expect(
      prepareNearNativeTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId: 'alice.testnet',
        publicKey,
        receiverId,
        depositYocto: '1',
        rpc: state.rpc
      })
    ).resolves.toMatchObject({ signerId: 'alice.testnet', publicKey })
    const mismatched = harness({
      getAccessKey: async () => null
    })
    await expect(
      prepareNearNativeTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId,
        publicKey: 'ed25519:11111111111111111111111111111112',
        receiverId,
        depositYocto: '1',
        rpc: mismatched.rpc
      })
    ).rejects.toMatchObject({ code: 'access-key-not-found' })

    const overflow = harness({
      getAccessKey: async (accountId, publicKey) => ({
        accountId,
        publicKey,
        nonce: '18446744073709551615',
        permission: { kind: 'full-access' },
        blockHash,
        blockHeight: 1
      })
    })
    await expect(
      prepareNearNativeTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId,
        publicKey,
        receiverId,
        depositYocto: '1',
        rpc: overflow.rpc
      })
    ).rejects.toThrow(/nonce is exhausted/)
  })

  test('prepares a bound implicit signer with the Ledger public key when Full Access is present', async () => {
    const boundSigner = 'cd'.repeat(32)
    const state = harness()
    await expect(
      prepareNearNativeTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId: boundSigner,
        publicKey,
        receiverId,
        depositYocto: '1',
        rpc: state.rpc
      })
    ).resolves.toMatchObject({ signerId: boundSigner, publicKey })
    expect(state.calls).toContain(`key:${boundSigner}:${publicKey}`)

    const denied = harness({
      getAccessKey: async (accountId, key) => ({
        accountId,
        publicKey: key,
        nonce: '41',
        permission: {
          kind: 'function-call',
          allowanceRaw: null,
          receiverId: 'app.near',
          methodNames: []
        },
        blockHash,
        blockHeight: 10
      })
    })
    await expect(
      prepareNearNativeTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId: boundSigner,
        publicKey,
        receiverId,
        depositYocto: '1',
        rpc: denied.rpc
      })
    ).rejects.toMatchObject({ code: 'access-key-not-full-access' })

    await expect(
      assertNearNamedAccountSigningKey({
        rpc: denied.rpc,
        accountId: boundSigner,
        publicKey
      })
    ).rejects.toMatchObject({ code: 'access-key-not-full-access' })
    await expect(
      assertNearNamedAccountSigningKey({
        rpc: state.rpc,
        accountId: signerId,
        publicKey
      })
    ).resolves.toBeUndefined()
  })

  test('resolves the signing implicit address from the current public key', () => {
    const derived = signerId
    const bound = 'cd'.repeat(32)
    const addresses = [
      { chainAccountId: 'chain-1', scheme: 'near', value: bound },
      { chainAccountId: 'chain-1', scheme: 'near', value: derived }
    ]
    assert.equal(readStoredNearImplicitAddress(addresses, 'chain-1', bound, publicKey), derived)
    assert.equal(readStoredNearImplicitAddress(addresses, 'chain-1', bound), derived)
    assert.equal(
      nearPublicKeyFromImplicitAccountId(
        readStoredNearImplicitAddress(addresses, 'chain-1', bound, publicKey)
      ),
      publicKey
    )
    assert.throws(
      () =>
        readStoredNearImplicitAddress(
          [{ chainAccountId: 'chain-1', scheme: 'near', value: bound }],
          'chain-1',
          bound,
          publicKey
        ),
      /missing its derived implicit address/
    )
  })

  test('Gas Station funds token deposits; the sender funds them only when paying itself', async () => {
    const prepare = (balance, registered, stationPaysGas = true) =>
      prepareNearTokenTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        assetId: 'near:testnet/nep141:token.testnet',
        signerId,
        publicKey,
        recipientId: receiverId,
        contractId: 'token.testnet',
        amountRaw: '1',
        stationPaysGas,
        rpc: harness({
          getAccount: async accountId => account(accountId, balance.toString()),
          getFungibleTokenBalance: async (contractId, accountId) => ({
            contractId,
            accountId,
            amountRaw: '1',
            blockHash,
            blockHeight: 10
          }),
          isTransferRecipientRegistered: async () => registered
        }).rpc
      })
    // A sender without NEAR still reviews, whether or not the recipient needs registration.
    await expect(prepare(0n, false)).resolves.toMatchObject({ kind: 'token' })
    await expect(prepare(0n, true)).resolves.toMatchObject({ kind: 'token' })
    // Paying from the wallet reports the principal shortage before the fee reserve.
    await expect(prepare(0n, true, false)).rejects.toMatchObject({
      code: 'insufficient-funds'
    })
    await expect(prepare(1n, false, false)).rejects.toMatchObject({
      code: 'insufficient-funds'
    })
    await expect(prepare(1n, true, false)).rejects.toMatchObject({
      code: 'insufficient-fee-reserve'
    })
  })

  test('reviews a token transfer from an inactive implicit sender only when allowed', async () => {
    const inactive = {
      getAccount: async () => null,
      getAccessKey: async () => null,
      getFinalBlock: async () => ({ hash: blockHash, height: 10 }),
      getFungibleTokenBalance: async (contractId, accountId) => ({
        contractId,
        accountId,
        amountRaw: '1',
        blockHash,
        blockHeight: 10
      }),
      isTransferRecipientRegistered: async () => false
    }
    const prepare = (overrides = {}, rpc = {}) =>
      prepareNearTokenTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        assetId: 'near:testnet/nep141:token.testnet',
        signerId,
        publicKey,
        recipientId: receiverId,
        contractId: 'token.testnet',
        amountRaw: '1',
        stationPaysGas: true,
        allowInactiveSender: true,
        rpc: harness({ ...inactive, ...rpc }).rpc,
        ...overrides
      })
    const prepared = await prepare()
    expect(isNearPlaceholderNonce(prepared.transaction.nonce)).toBe(true)
    expect(prepared.storageReserveYocto).toBe('0')
    expect(parsePreparedNearTokenTransfer(structuredClone(prepared))).toEqual(prepared)

    for (const overrides of [
      { allowInactiveSender: undefined },
      { stationPaysGas: undefined },
      { signerId: 'sender.testnet' },
      { signerId: 'sender.testnet', publicKey: mlDsaPublicKey }
    ]) {
      await expect(prepare(overrides)).rejects.toMatchObject({ code: 'sender-not-found' })
    }
    // An existing account without the key is a key problem, not an inactive account.
    await expect(prepare({}, { getAccount: async id => account(id) })).rejects.toMatchObject({
      code: 'access-key-not-found'
    })
  })

  test('prepares an exact NEP-141 ft_transfer only for a registered recipient', async () => {
    const contractId = 'token.testnet'
    const registrationReads = []
    const state = harness({
      getFungibleTokenBalance: async (requestedContract, accountId) => ({
        contractId: requestedContract,
        accountId,
        amountRaw: '2500000',
        blockHash,
        blockHeight: 10
      }),
      isTransferRecipientRegistered: async (requestedContract, accountId) => {
        registrationReads.push(`${requestedContract}:${accountId}`)
        return true
      }
    })
    const prepared = await prepareNearTokenTransfer({
      chainId: 'near:testnet',
      accountIndex: 0,
      assetId: 'near:testnet/nep141:token.testnet',
      signerId,
      publicKey,
      recipientId: receiverId,
      contractId,
      amountRaw: '1500000',
      rpc: state.rpc
    })

    expect(registrationReads).toEqual([`${contractId}:${receiverId}`])
    expect(prepared).toMatchObject({
      kind: 'token',
      contractId,
      recipientId: receiverId,
      amountRaw: '1500000',
      transaction: {
        receiverId: contractId,
        actions: [
          {
            type: 'functionCall',
            methodName: 'ft_transfer',
            gas: '30000000000000',
            depositYocto: '1'
          }
        ]
      }
    })
    expect(parsePreparedNearTokenTransfer(structuredClone(prepared))).toEqual(prepared)
    expect(prepared.transaction.actions).toHaveLength(1)
  })

  test('registers an unregistered recipient and still rejects a NEAR debit the sender cannot pay', async () => {
    const tokenRpc = {
      getFungibleTokenBalance: async (requestedContract, accountId) => ({
        contractId: requestedContract,
        accountId,
        amountRaw: '2500000',
        blockHash,
        blockHeight: 10
      }),
      isTransferRecipientRegistered: async () => true
    }
    const input = {
      chainId: 'near:testnet',
      accountIndex: 0,
      assetId: 'near:testnet/nep141:token.testnet',
      signerId,
      recipientId: receiverId,
      contractId: 'token.testnet',
      amountRaw: '1500000'
    }
    const registered = await prepareNearTokenTransfer({
      ...input,
      publicKey,
      rpc: harness(tokenRpc).rpc
    })
    const unregistered = await prepareNearTokenTransfer({
      ...input,
      publicKey,
      rpc: harness({ ...tokenRpc, isTransferRecipientRegistered: async () => false }).rpc
    })

    expect(registered.transaction.actions.map(action => action.methodName)).toEqual(['ft_transfer'])
    expect(unregistered.transaction.actions.map(action => action.methodName)).toEqual([
      'storage_deposit',
      'ft_transfer'
    ])
    expect(unregistered.transaction.actions[0]).toMatchObject({
      gas: NEAR_STORAGE_DEPOSIT_GAS.toString(),
      depositYocto: NEAR_STORAGE_DEPOSIT_YOCTO.toString()
    })
    expect(BigInt(unregistered.estimatedFeeYocto) - BigInt(registered.estimatedFeeYocto)).toBe(
      NEAR_STORAGE_DEPOSIT_GAS * gasPriceYocto
    )
    expect(BigInt(unregistered.maximumFeeYocto) - BigInt(registered.maximumFeeYocto)).toBe(
      NEAR_STORAGE_DEPOSIT_GAS * minimumGasPriceYocto
    )
    expect(BigInt(unregistered.expectedFeeYocto)).toBeGreaterThan(
      BigInt(registered.expectedFeeYocto)
    )
    expect(BigInt(unregistered.totalRequiredYocto) - BigInt(registered.totalRequiredYocto)).toBe(
      BigInt(unregistered.maximumFeeYocto) -
        BigInt(registered.maximumFeeYocto) +
        NEAR_STORAGE_DEPOSIT_YOCTO
    )
    expect(parsePreparedNearTokenTransfer(structuredClone(unregistered))).toEqual(unregistered)
    await expect(
      assertNearTransferSigningMatchesPrepared(unregistered, {
        chainId: unregistered.chainId,
        operation: 'transaction',
        execution: { kind: 'internal' },
        summary: {
          schema: 'near.transaction.v1',
          review: { level: 'standard', issues: [] },
          fields: {
            signerId,
            publicKey,
            nonce: unregistered.transaction.nonce,
            receiverId: unregistered.contractId,
            blockHash,
            actions: unregistered.transaction.actions.map(action => ({
              kind: 'function-call',
              methodName: action.methodName,
              args: { encoding: 'base64', value: action.args },
              gas: action.gas,
              depositYocto: action.depositYocto
            }))
          }
        },
        payloadFingerprint: {
          digestHex: await computeNearTransactionFingerprint(unregistered.transaction)
        }
      })
    ).resolves.toBeUndefined()

    // The sender cannot cover the registration deposit, which is reported before the fee reserve.
    await expect(
      prepareNearTokenTransfer({
        ...input,
        amountRaw: '1',
        publicKey,
        rpc: harness({
          ...tokenRpc,
          isTransferRecipientRegistered: async () => false,
          getAccount: async accountId => account(accountId, '1')
        }).rpc
      })
    ).rejects.toMatchObject({ code: 'insufficient-funds' })
  })

  test('signs an implicit account with a registered ML-DSA-65 full-access key', async () => {
    const nativeBaseline = await prepareNearNativeTransfer({
      chainId: 'near:testnet',
      accountIndex: 0,
      signerId,
      publicKey,
      receiverId,
      depositYocto: '1',
      rpc: harness().rpc
    })
    const native = await prepareNearNativeTransfer({
      chainId: 'near:testnet',
      accountIndex: 0,
      signerId,
      publicKey: mlDsaPublicKey,
      receiverId,
      depositYocto: '1',
      rpc: harness().rpc
    })
    expect(native.publicKey).toBe(mlDsaPublicKey)
    expect(BigInt(native.estimatedFeeYocto) - BigInt(nativeBaseline.estimatedFeeYocto)).toBe(
      NEAR_ML_DSA_65_EXTRA_EXECUTION_GAS * gasPriceYocto
    )
    expect(BigInt(native.expectedFeeYocto) - BigInt(nativeBaseline.expectedFeeYocto)).toBe(
      NEAR_ML_DSA_65_EXTRA_EXECUTION_GAS * gasPriceYocto
    )
    expect(BigInt(native.maximumFeeYocto) - BigInt(nativeBaseline.maximumFeeYocto)).toBe(
      NEAR_ML_DSA_65_EXTRA_EXECUTION_GAS * minimumGasPriceYocto
    )
    expect(parsePreparedNearTransfer(structuredClone(native))).toEqual(native)

    const tokenRpc = {
      getFungibleTokenBalance: async (requestedContract, accountId) => ({
        contractId: requestedContract,
        accountId,
        amountRaw: '2500000',
        blockHash,
        blockHeight: 10
      }),
      isTransferRecipientRegistered: async () => true
    }
    const tokenInput = {
      chainId: 'near:testnet',
      accountIndex: 0,
      assetId: 'near:testnet/nep141:token.testnet',
      signerId,
      recipientId: receiverId,
      contractId: 'token.testnet',
      amountRaw: '1500000'
    }
    const tokenBaseline = await prepareNearTokenTransfer({
      ...tokenInput,
      publicKey,
      rpc: harness(tokenRpc).rpc
    })
    const token = await prepareNearTokenTransfer({
      ...tokenInput,
      publicKey: mlDsaPublicKey,
      rpc: harness(tokenRpc).rpc
    })
    expect(token.publicKey).toBe(mlDsaPublicKey)
    expect(BigInt(token.estimatedFeeYocto) - BigInt(tokenBaseline.estimatedFeeYocto)).toBe(
      NEAR_ML_DSA_65_EXTRA_EXECUTION_GAS * gasPriceYocto
    )
    expect(BigInt(token.expectedFeeYocto) - BigInt(tokenBaseline.expectedFeeYocto)).toBe(
      NEAR_ML_DSA_65_EXTRA_EXECUTION_GAS * gasPriceYocto
    )
    expect(BigInt(token.maximumFeeYocto) - BigInt(tokenBaseline.maximumFeeYocto)).toBe(
      NEAR_ML_DSA_65_EXTRA_EXECUTION_GAS * minimumGasPriceYocto
    )
    expect(parsePreparedNearTokenTransfer(structuredClone(token))).toEqual(token)

    const missingKey = { getAccessKey: async () => null }
    await expect(
      prepareNearNativeTransfer({
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId,
        publicKey: unregisteredMlDsaPublicKey,
        receiverId,
        depositYocto: '1',
        rpc: harness(missingKey).rpc
      })
    ).rejects.toMatchObject({ code: 'access-key-not-found' })
    await expect(
      prepareNearTokenTransfer({
        ...tokenInput,
        publicKey: unregisteredMlDsaPublicKey,
        rpc: harness({ ...tokenRpc, ...missingKey }).rpc
      })
    ).rejects.toMatchObject({ code: 'access-key-not-found' })
  })
})

test.describe('persisted NEAR Lending Supply transfers', () => {
  const encodeArgs = args => Buffer.from(JSON.stringify(args)).toString('base64')
  const legacyPrepared = sourceKind => {
    const native = sourceKind === 'native'
    const recipientId = native ? 'multica.testnet' : 'rhea00000x.multica.testnet'
    const tokenContractId = native ? 'wrap.testnet' : 'token.testnet'
    const amountRaw = native ? '1000000000000000000000000' : '1500000'
    const customRecipientMsg = createNearLendingSupplyMessage({
      accountId: signerId,
      reason: native ? 'BurrowRegisterAndCollateral' : 'BurrowCollateral',
      createsMca: native
    })
    const functionCall = (methodName, args, gas, depositYocto) => ({
      type: 'functionCall',
      methodName,
      args: encodeArgs(args),
      gas,
      depositYocto
    })
    const actions = native
      ? [
          functionCall(
            'storage_deposit',
            { account_id: signerId, registration_only: true },
            '50000000000000',
            '1250000000000000000000'
          ),
          functionCall('near_deposit', {}, '50000000000000', amountRaw),
          functionCall(
            'storage_deposit',
            { account_id: recipientId, registration_only: true },
            '50000000000000',
            '1250000000000000000000'
          )
        ]
      : []
    actions.push(
      functionCall(
        'ft_transfer_call',
        { receiver_id: recipientId, amount: amountRaw, msg: customRecipientMsg },
        '250000000000000',
        '1'
      )
    )
    return {
      kind: 'lending-supply',
      chainId: 'near:testnet',
      accountIndex: 0,
      assetId: native ? 'near:testnet/slip44:397' : 'near:testnet/nep141:token.testnet',
      sourceKind,
      signerId,
      publicKey,
      recipientId,
      tokenContractId,
      amountRaw,
      customRecipientMsg,
      estimatedFeeYocto: native ? '40000000000000000000000' : '25000000000000000000000',
      maximumFeeYocto: native ? '400000000000000000000000' : '250000000000000000000000',
      storageReserveYocto: '1000000000000000000000',
      protocolDepositYocto: native ? '1002500000000000000000001' : '1',
      totalRequiredYocto: native ? '1403500000000000000000001' : '251000000000000000000001',
      transaction: {
        chainId: 'near:testnet',
        accountIndex: 0,
        signerId,
        receiverId: tokenContractId,
        nonce: '42',
        blockHash,
        actions
      }
    }
  }

  test('parses and validates a persisted token Supply transfer for recovery', async () => {
    const prepared = legacyPrepared('token')
    expect(parsePreparedNearTransfer(structuredClone(prepared))).toEqual(prepared)
    const signing = {
      chainId: prepared.chainId,
      operation: 'transaction',
      execution: { kind: 'internal' },
      summary: {
        schema: 'near.transaction.v1',
        review: { level: 'standard', issues: [] },
        fields: {
          signerId,
          publicKey,
          nonce: prepared.transaction.nonce,
          receiverId: prepared.tokenContractId,
          blockHash,
          actions: prepared.transaction.actions.map(action => ({
            kind: 'function-call',
            methodName: action.methodName,
            args: { encoding: 'base64', value: action.args },
            gas: action.gas,
            depositYocto: action.depositYocto
          }))
        }
      },
      payloadFingerprint: {
        digestHex: await computeNearTransactionFingerprint(prepared.transaction)
      }
    }
    await expect(
      assertNearTransferSigningMatchesPrepared(prepared, signing)
    ).resolves.toBeUndefined()
    await expect(
      assertNearTransferSigningMatchesPrepared(prepared, {
        ...signing,
        summary: {
          ...signing.summary,
          fields: { ...signing.summary.fields, receiverId: 'mallory.testnet' }
        }
      })
    ).rejects.toThrow(/does not match/)
  })

  test('parses a persisted native Supply transfer and rejects tampering', () => {
    const prepared = legacyPrepared('native')
    expect(parsePreparedNearTransfer(structuredClone(prepared))).toEqual(prepared)
    expect(() =>
      parsePreparedNearLendingSupply({
        ...structuredClone(prepared),
        chainId: 'eip155:1',
        transaction: { ...structuredClone(prepared.transaction), chainId: 'eip155:1' }
      })
    ).toThrow(/requires a NEAR chain/)
    expect(() =>
      parsePreparedNearLendingSupply({
        ...structuredClone(prepared),
        transaction: { ...structuredClone(prepared.transaction), nonce: '0' }
      })
    ).toThrow(/nonce must be greater than zero/)
  })
})

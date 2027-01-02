import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  NEAR_ML_DSA_65_EXTRA_EXECUTION_GAS,
  NEAR_SIMPLE_FUNCTION_EXECUTION_GAS,
  NEAR_SWAP_FUNCTION_EXECUTION_GAS,
  NEAR_TRANSFER_CALL_EXECUTION_GAS,
  nearExpectedNetworkFeeYocto
} from '../../../../src/core/chains/near/index.ts'

const gasPrice = 100_000_000n
const minimumPurchase = 1_000_000_000n
const accountCreationCharge = 7_000_000_000_000_000_000_000n
const oneNear = 10n ** 24n

const receipt = {
  executionGas: 108_059_500_000n,
  sendNotSirGas: 108_059_500_000n,
  sendSirGas: 108_059_500_000n
}
const transfer = {
  executionGas: 115_123_062_500n,
  sendNotSirGas: 115_123_062_500n,
  sendSirGas: 115_123_062_500n
}
const createAccount = {
  executionGas: 7_200_000_000_000n,
  sendNotSirGas: 500_000_000_000n,
  sendSirGas: 500_000_000_000n
}
const addFullAccessKey = {
  executionGas: 101_765_125_000n,
  sendNotSirGas: 101_765_125_000n,
  sendSirGas: 101_765_125_000n
}
const functionCall = {
  executionGas: 780_000_000_000n,
  sendNotSirGas: 200_000_000_000n,
  sendSirGas: 200_000_000_000n
}
const functionCallPerByte = {
  executionGas: 2_235_934n,
  sendNotSirGas: 47_683_715n,
  sendSirGas: 2_235_934n
}
const zero = { executionGas: 0n, sendNotSirGas: 0n, sendSirGas: 0n }

const liveCosts = {
  actionReceiptCreation: receipt,
  transfer,
  createAccount,
  addFullAccessKey,
  functionCall,
  functionCallPerByte
}

function argBytes(methodName, args) {
  return (
    new TextEncoder().encode(methodName).length +
    new TextEncoder().encode(JSON.stringify(args)).length
  )
}

test('prices a three-call wrap at the spot gas price', () => {
  const accountId = 'ab'.repeat(32)
  const calls = [
    { methodName: 'near_deposit', args: {} },
    {
      methodName: 'storage_deposit',
      args: { account_id: accountId, registration_only: true }
    },
    {
      methodName: 'ft_transfer',
      args: { receiver_id: accountId, amount: '1000000000000000000000' }
    }
  ]
  let send = receipt.sendNotSirGas
  let execution = receipt.executionGas
  for (const call of calls) {
    const bytes = BigInt(argBytes(call.methodName, call.args))
    send += functionCall.sendNotSirGas + functionCallPerByte.sendNotSirGas * bytes
    execution +=
      functionCall.executionGas +
      functionCallPerByte.executionGas * bytes +
      NEAR_SIMPLE_FUNCTION_EXECUTION_GAS
  }
  const fee = nearExpectedNetworkFeeYocto({
    gasPriceYocto: gasPrice,
    minimumGasPurchasePriceYocto: minimumPurchase,
    accountCreationChargeYocto: accountCreationCharge,
    selfReceiver: false,
    implicitReceiver: false,
    createsImplicitAccount: false,
    costs: liveCosts,
    actions: calls.map(call => ({
      kind: 'function-call',
      methodName: call.methodName,
      argsByteLength: argBytes(call.methodName, call.args),
      attachedGas: call.methodName === 'ft_transfer' ? 30_000_000_000_000n : 50_000_000_000_000n
    }))
  })
  expect(fee).toBe((send + execution) * gasPrice)
  expect(fee > (oneNear * 5n) / 10_000n).toBe(true)
  expect(fee < (oneNear * 2n) / 1_000n).toBe(true)
  expect(fee < 130_000_000_000_000n * minimumPurchase).toBe(true)
})

test('adds the account creation charge only when the implicit account is new', () => {
  const protocolSend =
    receipt.sendNotSirGas +
    transfer.sendNotSirGas +
    createAccount.sendNotSirGas +
    addFullAccessKey.sendNotSirGas
  const protocolExecution =
    receipt.executionGas +
    transfer.executionGas +
    createAccount.executionGas +
    addFullAccessKey.executionGas
  const gasFee = (protocolSend + protocolExecution) * gasPrice
  const refund = protocolExecution * (minimumPurchase - gasPrice)
  const createExecutionCost = createAccount.executionGas * gasPrice
  const charge =
    accountCreationCharge - createExecutionCost < refund
      ? accountCreationCharge - createExecutionCost
      : refund
  const created = nearExpectedNetworkFeeYocto({
    gasPriceYocto: gasPrice,
    minimumGasPurchasePriceYocto: minimumPurchase,
    accountCreationChargeYocto: accountCreationCharge,
    selfReceiver: false,
    implicitReceiver: true,
    createsImplicitAccount: true,
    costs: liveCosts,
    actions: [{ kind: 'transfer' }]
  })
  const existing = nearExpectedNetworkFeeYocto({
    gasPriceYocto: gasPrice,
    minimumGasPurchasePriceYocto: minimumPurchase,
    accountCreationChargeYocto: accountCreationCharge,
    selfReceiver: false,
    implicitReceiver: true,
    createsImplicitAccount: false,
    costs: liveCosts,
    actions: [{ kind: 'transfer' }]
  })
  expect(created).toBe(gasFee + charge)
  expect(created > (oneNear * 6n) / 1_000n).toBe(true)
  expect(created < (oneNear * 8n) / 1_000n).toBe(true)
  expect(existing).toBe(gasFee)
  expect(existing < created / 5n).toBe(true)
})

test('caps the simple-call allowance by attached gas and skips other methods', () => {
  const tiny = nearExpectedNetworkFeeYocto({
    gasPriceYocto: gasPrice,
    minimumGasPurchasePriceYocto: minimumPurchase,
    accountCreationChargeYocto: 0n,
    selfReceiver: false,
    implicitReceiver: false,
    createsImplicitAccount: false,
    costs: {
      actionReceiptCreation: zero,
      transfer: zero,
      createAccount: zero,
      addFullAccessKey: zero,
      functionCall: zero,
      functionCallPerByte: zero
    },
    actions: [
      {
        kind: 'function-call',
        methodName: 'ft_transfer',
        argsByteLength: 0,
        attachedGas: 100n
      }
    ]
  })
  expect(tiny).toBe(100n * gasPrice)

  const unknown = nearExpectedNetworkFeeYocto({
    gasPriceYocto: gasPrice,
    minimumGasPurchasePriceYocto: minimumPurchase,
    accountCreationChargeYocto: 0n,
    selfReceiver: false,
    implicitReceiver: false,
    createsImplicitAccount: false,
    costs: {
      actionReceiptCreation: zero,
      transfer: zero,
      createAccount: zero,
      addFullAccessKey: zero,
      functionCall: zero,
      functionCallPerByte: zero
    },
    actions: [
      {
        kind: 'function-call',
        methodName: 'unknown_call',
        argsByteLength: 4,
        attachedGas: 50_000_000_000_000n
      }
    ]
  })
  expect(unknown).toBe(0n)
})

test('prices transfer-call and swap execution without treating attached gas as burned', () => {
  const zeroCosts = {
    actionReceiptCreation: zero,
    transfer: zero,
    createAccount: zero,
    addFullAccessKey: zero,
    functionCall: zero,
    functionCallPerByte: zero
  }
  const transferCall = nearExpectedNetworkFeeYocto({
    gasPriceYocto: gasPrice,
    minimumGasPurchasePriceYocto: minimumPurchase,
    accountCreationChargeYocto: 0n,
    selfReceiver: false,
    implicitReceiver: false,
    createsImplicitAccount: false,
    costs: zeroCosts,
    actions: [
      {
        kind: 'function-call',
        methodName: 'ft_transfer_call',
        argsByteLength: 4,
        attachedGas: 300_000_000_000_000n
      }
    ]
  })
  expect(transferCall).toBe(NEAR_TRANSFER_CALL_EXECUTION_GAS * gasPrice)
  expect(transferCall < 300_000_000_000_000n * minimumPurchase).toBe(true)

  const swap = nearExpectedNetworkFeeYocto({
    gasPriceYocto: gasPrice,
    minimumGasPurchasePriceYocto: minimumPurchase,
    accountCreationChargeYocto: 0n,
    selfReceiver: false,
    implicitReceiver: false,
    createsImplicitAccount: false,
    costs: zeroCosts,
    actions: [
      {
        kind: 'function-call',
        methodName: 'swap',
        argsByteLength: 4,
        attachedGas: 1_000_000_000_000n
      }
    ]
  })
  expect(NEAR_SWAP_FUNCTION_EXECUTION_GAS).toBe(30_000_000_000_000n)
  expect(swap).toBe(1_000_000_000_000n * gasPrice)
})

test('adds 100 Ggas of burned execution only when extra gas is set', () => {
  const input = {
    gasPriceYocto: gasPrice,
    minimumGasPurchasePriceYocto: minimumPurchase,
    accountCreationChargeYocto: accountCreationCharge,
    selfReceiver: true,
    implicitReceiver: false,
    createsImplicitAccount: false,
    costs: liveCosts,
    actions: [{ kind: 'transfer' }]
  }
  const plain = nearExpectedNetworkFeeYocto(input)
  const withExtra = nearExpectedNetworkFeeYocto({
    ...input,
    extraExecutionGas: NEAR_ML_DSA_65_EXTRA_EXECUTION_GAS
  })
  expect(NEAR_ML_DSA_65_EXTRA_EXECUTION_GAS).toBe(100_000_000_000n)
  expect(withExtra - plain).toBe(NEAR_ML_DSA_65_EXTRA_EXECUTION_GAS * gasPrice)
})

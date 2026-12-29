import type { NearIntentsDepositAction, NearWrapExchangePlan } from '@/core/chains/near'
import { parseNearDAppTransactionBatch } from '@/core/chains/near/near-dapp-codecs'
import { acceptNearDirectDeposit } from '@/core/chains/near/near-incognito-move'
import { isPlainRecord } from '@/lib/record'
import type { SwapBuild } from '@/services/clients/crosschain-dex/protocol'
import {
  nearExpectedNetworkFeeFromConfig,
  nearFunctionCallArgBytes
} from '@/infrastructure/chains/near/near-network-fee'
import type { NearNativeTransferCostConfig } from '@/infrastructure/chains/near/near-rpc-types'
import type { RheaSwapNearTransactionBatchPlan } from './rhea-swap-model'
import type { NearWrapTransaction } from './rhea-swap-near-wrap'

export function resolveNearDirectDepositAddress(build: SwapBuild): string | null {
  if (
    build.request?.confidentiality !== 'basic' ||
    build.fromChain !== 'near' ||
    build.toChain !== 'near'
  ) {
    return null
  }
  const deposit = isPlainRecord(build.raw.deposit) ? build.raw.deposit : undefined
  const text = (value: unknown) => (typeof value === 'string' ? value : undefined)
  const executionAddress =
    'depositAddress' in build.execution ? build.execution.depositAddress : undefined
  const accepted = acceptNearDirectDeposit({
    depositAddress: build.deposit?.depositAddress ?? executionAddress,
    memo: text(deposit?.memo) ?? text(build.raw.memo),
    depositMemo: text(deposit?.depositMemo) ?? text(build.raw.depositMemo)
  })
  if (!accepted.ok) throw new Error(accepted.error)
  return accepted.depositAddress
}

export function nearDirectExpectedFeeYocto(
  transactions: readonly NearWrapTransaction[],
  gasPriceRaw: string,
  costs: NearNativeTransferCostConfig,
  extraExecutionGas = 0n
): string {
  if (!/^(?:0|[1-9][0-9]*)$/.test(gasPriceRaw)) {
    throw new Error('RHEA Swap NEAR gas price is unavailable')
  }
  const gasPriceYocto = BigInt(gasPriceRaw)
  let total = 0n
  for (const transaction of transactions) {
    if (transaction.actions.length === 0) continue
    total += nearExpectedNetworkFeeFromConfig({
      gasPriceYocto,
      costs,
      extraExecutionGas,
      selfReceiver:
        transaction.signerId !== undefined && transaction.signerId === transaction.receiverId,
      actions: transaction.actions.map(action => {
        if (action.type === 'transfer') return { kind: 'transfer' as const }
        if (!/^(?:0|[1-9][0-9]*)$/.test(action.gas)) {
          throw new Error('RHEA Swap NEAR action gas is invalid')
        }
        return {
          kind: 'function-call' as const,
          methodName: action.methodName,
          argsByteLength: nearFunctionCallArgBytes(action.methodName, action.args),
          attachedGas: BigInt(action.gas)
        }
      })
    })
  }
  return total.toString()
}

export function wrapExchangeTransactions(
  sender: string,
  plan: NearWrapExchangePlan
): readonly NearWrapTransaction[] {
  return Object.freeze([
    Object.freeze({
      signerId: sender,
      receiverId: plan.receiverId,
      actions: Object.freeze(
        plan.actions.map(action =>
          Object.freeze({
            type: 'functionCall' as const,
            methodName: action.methodName,
            args: action.args,
            gas: action.gas,
            deposit: action.depositYocto
          })
        )
      )
    })
  ])
}

export function parsePlanTransactions(plan: RheaSwapNearTransactionBatchPlan) {
  return parseNearDAppTransactionBatch([
    {
      transactions: plan.transactions.map(transaction => ({
        ...(transaction.signerId === null ? {} : { signerId: transaction.signerId }),
        receiverId: transaction.receiverId,
        actions: transaction.actions
      }))
    }
  ])
}

export function parseNearDirectDepositTransaction(
  receiverId: string,
  actions: readonly NearIntentsDepositAction[]
) {
  return parseNearDAppTransactionBatch([
    {
      transactions: [
        {
          receiverId,
          actions: actions.map(action => ({
            methodName: action.methodName,
            args: action.args,
            gas: action.gas,
            deposit: action.depositYocto
          }))
        }
      ]
    }
  ])
}

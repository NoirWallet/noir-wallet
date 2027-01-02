import { addEvmL1FeeWei, type EvmFeeEstimate } from '@/infrastructure/chains/evm'
import { prepareScopedReview, scopedTransfer, type TransferScope } from '../account-transfer'
import { InsufficientBalanceError } from '@/lib/errors'
import { selectEvmQuoteAssetExecution } from '@/core/chains/evm/quote-asset-execution'
import type { TransferMaximum, TransferMaximumInput } from '@/services/send/transfer-maximum'
import type {
  QuoteDepositInput,
  WalletOwnedQuoteAsset
} from '@/core/chains/contracts/quote-deposit'
import {
  assertQuoteDepositAmount,
  nearIntentsDepositIntent,
  reviewedTransfer,
  type ReviewedTransferClient
} from '../wallet-runtime-client'
import {
  evmWalletClient,
  type EvmTransferPrepareOptions,
  type EvmTransferReview,
  type EvmWalletClient
} from './evm-wallet-client'

type EvmOptions = Pick<EvmTransferPrepareOptions, 'feeTier' | 'feeSelection' | 'stationPaysGas'>

export interface EvmTransferMaximum extends TransferMaximum {
  readonly evmFeeEstimate?: EvmFeeEstimate
}

export type EvmMaximumPlan =
  | {
      readonly source: Extract<WalletOwnedQuoteAsset, { family: 'evm' }>
      readonly evmTransaction: {
        readonly chainId: number
        readonly to: string
        readonly data: string
        readonly value: string
      }
      readonly quotedAmountRaw: string
    }
  | { readonly evmTransaction?: never; readonly quotedAmountRaw?: never }

type EvmMaximumInput = TransferMaximumInput &
  EvmOptions &
  Pick<EvmTransferPrepareOptions, 'executionMode'> &
  EvmMaximumPlan

type FeeClient = Pick<
  EvmWalletClient,
  'estimateTransferFee' | 'estimateContractCallFee' | 'prepareContractCall'
>

function evmFeeOperations(client: FeeClient) {
  return {
    estimateFee: client.estimateTransferFee,
    estimateContractCallFee: client.estimateContractCallFee,
    prepareContractCall: client.prepareContractCall
  }
}

function evmTransferOperations(client: FeeClient & Pick<EvmWalletClient, 'prepareTransfer'>) {
  return {
    ...evmFeeOperations(client),
    prepareRheaTransfer: (
      intent: Parameters<EvmWalletClient['prepareTransfer']>[0],
      options: EvmTransferPrepareOptions &
        Required<Pick<EvmTransferPrepareOptions, 'rheaSwapBinding'>>
    ) => client.prepareTransfer(intent, options)
  }
}

function evmMaximumFeeRaw(estimate: Pick<EvmFeeEstimate, 'maximumFeeWei' | 'l1FeeWei'>): bigint {
  return BigInt(addEvmL1FeeWei(estimate.maximumFeeWei, estimate.l1FeeWei))
}

async function calculateEvmMaximum(
  evm: Pick<ReturnType<typeof evmFeeOperations>, 'estimateFee' | 'estimateContractCallFee'>,
  input: EvmMaximumInput,
  availableRaw: bigint
) {
  const isNative = input.source.asset.asset.kind === 'native'
  // A direct native fee probe must still fit when gas consumes most of the balance.
  const probeAmountRaw = isNative ? '1' : availableRaw.toString()
  const prepareOptions = {
    ...(input.feeSelection === undefined ? {} : { feeSelection: input.feeSelection }),
    ...(input.feeTier === undefined ? {} : { feeTier: input.feeTier }),
    ...(input.executionMode === undefined ? {} : { executionMode: input.executionMode }),
    ...(input.stationPaysGas === true ? { stationPaysGas: true } : {})
  }
  const transaction = input.evmTransaction
  const quotedAmountRaw =
    input.quotedAmountRaw === undefined
      ? null
      : BigInt(assertQuoteDepositAmount(input.quotedAmountRaw))
  if (
    transaction &&
    (!isNative ||
      `eip155:${transaction.chainId}` !== input.source.chain.chain.id ||
      quotedAmountRaw === null ||
      !/^(0|[1-9][0-9]*)$/.test(transaction.value))
  ) {
    throw new Error('The EVM maximum plan does not match its native source amount')
  }
  const additionalValueRaw =
    transaction && quotedAmountRaw !== null ? BigInt(transaction.value) - quotedAmountRaw : 0n
  if (additionalValueRaw < 0n) {
    throw new Error('The EVM maximum plan does not match its native source amount')
  }
  let estimate =
    transaction && transaction.data !== '0x'
      ? await evm.estimateContractCallFee(
          {
            chainId: input.source.chain.chain.id,
            contractAddress: transaction.to,
            valueRaw: transaction.value,
            calldata: transaction.data
          },
          prepareOptions
        )
      : await evm.estimateFee(
          {
            assetId: input.source.asset.asset.id,
            recipient: transaction?.to ?? input.recipient,
            amountRaw: transaction?.value ?? probeAmountRaw
          },
          prepareOptions
        )
  const affordableAmount = (fee: bigint) =>
    availableRaw - fee - (fee + 3n) / 4n - additionalValueRaw
  let amountRaw = isNative ? affordableAmount(evmMaximumFeeRaw(estimate)) : availableRaw
  if (isNative && !transaction && estimate.amountIndependent !== true) {
    let candidate = amountRaw
    amountRaw = 0n
    for (let attempt = 0; attempt < 6 && candidate > 0n; attempt += 1) {
      const checked = await evm.estimateFee(
        {
          assetId: input.source.asset.asset.id,
          recipient: input.recipient,
          amountRaw: candidate.toString()
        },
        prepareOptions
      )
      const fee = evmMaximumFeeRaw(checked)
      const affordable = affordableAmount(fee)
      if (candidate <= affordable) {
        estimate = checked
        amountRaw = candidate
        break
      }
      const driftReserve = (fee + 99n) / 100n
      candidate =
        candidate - affordable <= driftReserve && affordable > driftReserve
          ? affordable - driftReserve
          : affordable
    }
    if (amountRaw === 0n) throw new Error('Unable to calculate a spendable EVM maximum')
  }
  if (amountRaw <= 0n) {
    throw new InsufficientBalanceError(input.source.networkFeeAsset.metadata.symbol)
  }
  return Object.freeze({
    amountRaw: amountRaw.toString(),
    networkFeeRaw: evmMaximumFeeRaw(estimate).toString(),
    networkFeeSymbol: input.source.networkFeeAsset.metadata.symbol,
    networkFeeDecimals: input.source.networkFeeAsset.metadata.decimals,
    expiresAt: Date.now() + 30_000,
    evmFeeEstimate: estimate
  })
}

function createEvmTransferCapability(client: ReviewedTransferClient<EvmWalletClient> & FeeClient) {
  const transfer = reviewedTransfer(client)
  const fees = evmTransferOperations(client)
  return {
    ...transfer,
    ...fees,
    reviewFee: (review: EvmTransferReview) => {
      const summary = review.review.summary
      if (summary.schema !== 'evm.transaction.v1') return undefined
      const { maximumFeeWei, valueWei } = summary.fields
      return {
        amountRaw: maximumFeeWei,
        principalRaw: valueWei,
        requiredNativeRaw: BigInt(valueWei) + BigInt(maximumFeeWei)
      }
    },
    estimateMaximum: (input: EvmMaximumInput, availableRaw: bigint) =>
      calculateEvmMaximum(fees, input, availableRaw),
    quote: {
      selectExecution: selectEvmQuoteAssetExecution,
      buildDeposit: (input: QuoteDepositInput) =>
        transfer.buildTransaction(nearIntentsDepositIntent(input), {
          nearIntentsBinding: input.nearIntentsBinding,
          ...(input.feeTier === undefined ? {} : { feeTier: input.feeTier }),
          ...(input.executionMode === undefined ? {} : { executionMode: input.executionMode })
        })
    }
  }
}

const transfer = createEvmTransferCapability(evmWalletClient)

export const evmTransferCapability = {
  ...transfer,
  forAccount: (scope: TransferScope) =>
    Object.freeze({
      ...scopedTransfer(
        scope,
        transfer,
        (input: TransferMaximumInput & EvmOptions, availableRaw) =>
          transfer.estimateMaximum({ ...input, executionMode: scope.mode }, availableRaw),
        (intent, options?: EvmOptions) =>
          transfer.buildTransaction(intent, { ...options, executionMode: scope.mode }),
        (intent, options) => transfer.estimateFee(intent, { ...options, executionMode: scope.mode })
      ),
      prepareCancel: (
        transactionId: Parameters<EvmWalletClient['prepareCancel']>[1],
        feeSelection?: EvmTransferPrepareOptions['feeSelection']
      ) =>
        prepareScopedReview(scope, transfer, () =>
          evmWalletClient.prepareCancel(scope.chainId, transactionId, scope.mode, feeSelection)
        ),
      prepareSpeedUp: (
        transactionId: Parameters<EvmWalletClient['prepareSpeedUp']>[1],
        feeSelection?: EvmTransferPrepareOptions['feeSelection']
      ) =>
        prepareScopedReview(scope, transfer, () =>
          evmWalletClient.prepareSpeedUp(scope.chainId, transactionId, scope.mode, feeSelection)
        ),
      prepareNonceRecovery: (feeSelection?: EvmTransferPrepareOptions['feeSelection']) =>
        prepareScopedReview(scope, transfer, () =>
          evmWalletClient.prepareNonceRecovery(scope.chainId, scope.mode, feeSelection)
        )
    }),
  withClient: createEvmTransferCapability,
  estimateReviewedTransferFee: (
    intent: Parameters<typeof transfer.buildTransaction>[0],
    {
      feeSelection,
      executionMode
    }: Pick<EvmTransferPrepareOptions, 'feeSelection' | 'executionMode'>
  ) => transfer.probe([intent, { feeSelection, executionMode }], transfer.reviewFee, true),
  getTransferActivity: evmWalletClient.getTransferActivity,
  withFeeClient: evmTransferOperations,
  getTokenAllowance: evmWalletClient.getTokenAllowance,
  resumeBroadcast: evmWalletClient.resumeTransfer,
  getConfirmationEstimate: evmWalletClient.getConfirmationEstimate,
  getExternalSigningRequest: evmWalletClient.getExternalSigningRequest,
  getNonceRecovery: evmWalletClient.getNonceRecovery,
  estimateReplacementFee: evmWalletClient.estimateReplacementFee
}

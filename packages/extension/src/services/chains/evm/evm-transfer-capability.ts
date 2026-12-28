import { addEvmL1FeeWei, type EvmFeeEstimate } from '@/infrastructure/chains/evm'
import { prepareScopedReview, scopedTransfer, type TransferScope } from '../account-transfer'
import { InsufficientBalanceError } from '@/lib/errors'
import { selectEvmQuoteAssetExecution } from '@/core/chains/evm/quote-asset-execution'
import type { TransferMaximumInput } from '@/services/send/transfer-maximum'
import type { QuoteDepositInput } from '@/core/chains/contracts/quote-deposit'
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
  input: TransferMaximumInput,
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
  if (isNative && !transaction && estimate.amountIndependent !== true) {
    const initialFee = evmMaximumFeeRaw(estimate)
    const initialMaximum = availableRaw - initialFee - (initialFee + 3n) / 4n
    let candidate = initialMaximum < availableRaw / 2n ? initialMaximum : availableRaw / 2n
    let settled = false
    for (let attempt = 0; attempt < 4; attempt += 1) {
      if (candidate <= 0n) break
      const checked = await evm.estimateFee(
        {
          assetId: input.source.asset.asset.id,
          recipient: input.recipient,
          amountRaw: candidate.toString()
        },
        prepareOptions
      )
      const fee = evmMaximumFeeRaw(checked)
      const next = availableRaw - fee - (fee + 3n) / 4n
      if (next === candidate) {
        estimate = checked
        settled = true
        break
      }
      candidate = next
    }
    if (!settled) throw new Error('Unable to calculate a spendable EVM maximum')
  }
  const feeRaw = evmMaximumFeeRaw(estimate)
  // Max needs room for a fresh RHEA quote and EVM fee calculation before signing.
  const feeHeadroomRaw = (feeRaw + 3n) / 4n
  const amountRaw = isNative
    ? availableRaw - feeRaw - feeHeadroomRaw - additionalValueRaw
    : availableRaw
  if (amountRaw <= 0n) {
    throw new InsufficientBalanceError(input.source.networkFeeAsset.metadata.symbol)
  }
  return Object.freeze({
    amountRaw: amountRaw.toString(),
    networkFeeRaw: feeRaw.toString(),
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
        requiredNativeRaw: BigInt(valueWei) + BigInt(maximumFeeWei)
      }
    },
    estimateMaximum: (input: TransferMaximumInput, availableRaw: bigint) =>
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
        (
          intent,
          options?: Pick<EvmTransferPrepareOptions, 'feeTier' | 'feeSelection' | 'stationPaysGas'>
        ) => transfer.buildTransaction(intent, { ...options, executionMode: scope.mode }),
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

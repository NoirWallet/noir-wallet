import {
  assertRheaEvmSignatureQuote,
  assertRheaEvmTransactionSource,
  parseBoundedString,
  readExactEvmApproval
} from '@/core/transactions/rhea-swap-binding'
import type {
  EvmApproval,
  EvmTx,
  Quote,
  QuoteRequest,
  SwapBuild
} from '@/services/clients/crosschain-dex/protocol'
import {
  toRheaSwapExecutionView,
  type RheaSwapEvmCallView,
  type RheaSwapEvmSignaturePlan,
  type RheaSwapEvmTransactionPlan,
  type RheaSwapNearTransactionBatchPlan,
  type RheaSwapQuoteView,
  type RheaSwapReviewView,
  type RheaSwapSolanaTransactionPlan
} from './rhea-swap-model'

function toEvmCallView(tx: EvmTx): RheaSwapEvmCallView {
  return Object.freeze({
    chainId: tx.chainId,
    to: tx.to,
    data: tx.data,
    value: tx.value,
    from: tx.from ?? null
  })
}

function toExactEvmApprovalView(
  approval: EvmApproval | undefined,
  input: Parameters<typeof readExactEvmApproval>[1]
): RheaSwapEvmTransactionPlan['approval'] {
  if (!approval) return null
  const binding = readExactEvmApproval(approval, input)
  return Object.freeze({ transaction: toEvmCallView(approval.tx), ...binding })
}

export function toRheaSwapReviewView(
  quote: RheaSwapQuoteView,
  confidentiality: QuoteRequest['confidentiality'],
  build: SwapBuild
): RheaSwapReviewView {
  const rawTimeEstimate = build.deposit?.timeEstimate
  const timeEstimateSeconds =
    typeof rawTimeEstimate === 'string' ? Number(rawTimeEstimate) : rawTimeEstimate
  return Object.freeze({
    ...quote,
    estimatedOut: build.estimatedOut,
    minAmountOut: build.minAmountOut,
    router: build.router,
    executionId: build.executionId,
    ...(confidentiality === 'basic' &&
    typeof timeEstimateSeconds === 'number' &&
    Number.isFinite(timeEstimateSeconds) &&
    timeEstimateSeconds > 0
      ? { timeEstimateSeconds }
      : {}),
    isCrossChain: build.isCrossChain,
    fromChain: build.fromChain,
    toChain: build.toChain,
    tokenIn: build.tokenIn,
    tokenOut: build.tokenOut,
    amountIn: build.amountIn,
    execution: toRheaSwapExecutionView(build)
  })
}

export function toRheaEvmTransactionPlan(
  quoteHandle: string,
  build: SwapBuild,
  walletGasLimit?: string
): RheaSwapEvmTransactionPlan {
  if (build.execution.kind !== 'evm-transaction') {
    throw new Error('RHEA Swap build is not an EVM transaction')
  }
  if (!build.request) throw new Error('RHEA Swap build is missing its normalized request')
  assertRheaEvmTransactionSource(build.execution.tx, build.request.sender, build.fromChain)
  const approvalView = toExactEvmApprovalView(build.execution.approval, {
    chainId: build.execution.tx.chainId,
    sender: build.request.sender,
    tokenIn: build.request.tokenIn,
    amountIn: build.amountIn
  })
  return Object.freeze({
    quoteHandle,
    executionId: build.executionId,
    transaction: toEvmCallView(build.execution.tx),
    approval: approvalView,
    ...(walletGasLimit === undefined ? {} : { walletGasLimit: walletGasLimit })
  })
}

export function toRheaEvmSignaturePlan(
  quoteHandle: string,
  build: SwapBuild,
  quoteRequest: QuoteRequest,
  readQuote: () => Quote
): RheaSwapEvmSignaturePlan {
  if (build.execution.kind !== 'evm-signature') {
    throw new Error('RHEA Swap build is not an EVM signature order')
  }
  if (!build.request) throw new Error('RHEA Swap build is missing its normalized request')
  const request = build.execution.request
  const quote = readQuote()
  assertRheaEvmSignatureQuote(
    {
      chainId: request.chainId,
      router: request.router,
      quoteId: request.quoteId,
      signingScheme: request.signingScheme,
      domainChainId: request.typedData.domain.chainId,
      receiver: request.typedData.message.receiver
    },
    { fromChain: build.fromChain, router: build.router, request: build.request },
    quoteRequest,
    quote
  )
  const sender = quoteRequest.sender
  const typedDataJson = JSON.stringify(request.typedData)
  if (typedDataJson.length === 0 || typedDataJson.length > 256 * 1024) {
    throw new Error('RHEA Swap typed data is invalid')
  }
  return Object.freeze({
    quoteHandle,
    executionId: build.executionId,
    chainId: request.chainId,
    sender,
    signingScheme: request.signingScheme ?? null,
    typedDataJson,
    approval: toExactEvmApprovalView(build.execution.approval, {
      chainId: request.chainId,
      sender,
      tokenIn: build.request.tokenIn,
      amountIn: build.amountIn
    })
  })
}

export function toRheaSolanaTransactionPlan(
  quoteHandle: string,
  build: SwapBuild
): RheaSwapSolanaTransactionPlan {
  if (build.execution.kind !== 'solana-transaction') {
    throw new Error('RHEA Swap build is not a Solana transaction')
  }
  if (
    build.execution.metadata?.version?.toLowerCase() === 'v1' ||
    (build.execution.format.toLowerCase() === 'base64' &&
      /^g[QRST]/.test(build.execution.transaction))
  ) {
    throw new Error('RHEA Swap Solana v1 transactions are not supported')
  }
  const metadata = build.execution.metadata
  const lookupTables = metadata?.addressLookupTableAddresses ?? []
  if (
    lookupTables.length > 32 ||
    (metadata?.txValidUntil !== undefined &&
      (!Number.isSafeInteger(metadata.txValidUntil) || metadata.txValidUntil < 0)) ||
    (metadata?.transactionSize !== undefined &&
      (!Number.isSafeInteger(metadata.transactionSize) ||
        metadata.transactionSize <= 0 ||
        metadata.transactionSize > 1_232))
  ) {
    throw new Error('RHEA Swap Solana metadata is invalid')
  }
  return Object.freeze({
    quoteHandle,
    executionId: build.executionId,
    chain: build.execution.chain,
    transaction: parseBoundedString(
      build.execution.transaction,
      'RHEA Swap Solana transaction',
      2_464
    ),
    format: parseBoundedString(build.execution.format, 'RHEA Swap Solana format', 32),
    metadata: Object.freeze({
      addressLookupTableAddresses: Object.freeze(
        lookupTables.map((address, index) =>
          parseBoundedString(address, `RHEA Swap Solana lookup table ${index}`, 64)
        )
      ),
      recentBlockhash:
        metadata?.recentBlockhash === undefined
          ? null
          : parseBoundedString(metadata.recentBlockhash, 'RHEA Swap Solana recent blockhash', 64),
      txValidUntil: metadata?.txValidUntil ?? null,
      transactionSize: metadata?.transactionSize ?? null
    })
  })
}

export function toRheaNearTransactionBatchPlan(
  quoteHandle: string,
  build: SwapBuild
): RheaSwapNearTransactionBatchPlan {
  if (build.execution.kind !== 'near-transaction-batch') {
    throw new Error('RHEA Swap build is not a NEAR transaction batch')
  }
  if (!build.request) throw new Error('RHEA Swap build is missing its normalized request')
  if (build.execution.transactions.length === 0 || build.execution.transactions.length > 16) {
    throw new Error('RHEA Swap NEAR transaction batch size is invalid')
  }
  const transactions = build.execution.transactions.map((transaction, index) => {
    if (transaction.actions.length === 0 || transaction.actions.length > 100) {
      throw new Error(`RHEA Swap NEAR transaction ${index} actions are invalid`)
    }
    const actionsJson = JSON.stringify(transaction.actions)
    if (actionsJson.length === 0 || actionsJson.length > 256 * 1024) {
      throw new Error(`RHEA Swap NEAR transaction ${index} is too large`)
    }
    const actions: unknown = JSON.parse(actionsJson)
    if (!Array.isArray(actions)) {
      throw new Error(`RHEA Swap NEAR transaction ${index} actions are invalid`)
    }
    return Object.freeze({
      signerId:
        transaction.signerId === undefined
          ? null
          : parseBoundedString(transaction.signerId, `RHEA Swap NEAR signer ${index}`, 64),
      receiverId: parseBoundedString(
        transaction.receiverId,
        `RHEA Swap NEAR receiver ${index}`,
        64
      ),
      actions: Object.freeze(actions)
    })
  })
  return Object.freeze({
    quoteHandle,
    executionId: build.executionId,
    chain: build.execution.chain,
    tokenIn: build.request.tokenIn,
    amountIn: build.amountIn,
    transactions: Object.freeze(transactions)
  })
}

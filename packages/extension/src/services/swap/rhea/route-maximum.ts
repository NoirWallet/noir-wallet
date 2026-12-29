import type { RheaSwapToken } from './rhea-swap-model'
import type { WalletOwnedQuoteAsset } from '@/core/chains/contracts/quote-deposit'
import { isQuoteTransferFamily, matchesRheaQuoteSource } from '@/services/chains/quote-transfers'
import { quoteDepositTransferClient } from '@/services/swap/quote-deposit-transfer-client'
import { rheaSwapClient } from './rhea-swap-client'
import { EvmWalletClientError } from '@/core/chains/evm/runtime-response'
import { InsufficientBalanceError } from '@/lib/errors'
import type { RheaSwapQuoteRequest } from '@/core/swap/rhea-swap-request'

export async function estimateRheaRouteMaximum(
  input: {
    readonly source: WalletOwnedQuoteAsset
    readonly tokenIn: RheaSwapToken
    readonly tokenOut: RheaSwapToken
    readonly recipient: string
    readonly confidential: boolean
    readonly purpose: NonNullable<Parameters<typeof rheaSwapClient.quote>[1]>
    readonly executionMode: 'main' | 'private'
    readonly feeTier?: 'low' | 'standard' | 'fast'
    readonly slippageBps?: number
    readonly quoteMode?: RheaSwapQuoteRequest['quoteMode']
  },
  dependencies: {
    readonly rhea: Pick<
      typeof rheaSwapClient,
      'quote' | 'prepare' | 'getEvmTransactionPlan' | 'discard'
    >
    readonly transfer: Pick<typeof quoteDepositTransferClient, 'estimateMaximum'>
  } = { rhea: rheaSwapClient, transfer: quoteDepositTransferClient }
) {
  if (!isQuoteTransferFamily(input.source.family)) {
    throw new Error('The source wallet does not support this swap route.')
  }
  let probe = BigInt(input.source.asset.balance.availableRaw) / 2n
  if (probe <= 0n) throw new InsufficientBalanceError(input.source.networkFeeAsset.metadata.symbol)
  const assetRef = (token: RheaSwapToken) => ({
    chain: token.rheaChainId,
    address: token.rheaAddress,
    symbol: token.symbol,
    decimals: token.decimals,
    isNative: token.isNative
  })
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const quote = await dependencies.rhea.quote(
      {
        fromChain: input.tokenIn.rheaChainId,
        toChain: input.tokenOut.rheaChainId,
        tokenIn: assetRef(input.tokenIn),
        tokenOut: assetRef(input.tokenOut),
        amountIn: probe.toString(),
        sender: input.source.refundAddress,
        recipient: input.recipient,
        slippageBps: input.slippageBps ?? 100,
        quoteMode: input.quoteMode ?? 'best-price',
        ...(input.confidential ? { confidentiality: 'basic' as const } : {})
      },
      input.purpose
    )
    try {
      const review = await dependencies.rhea.prepare(quote.quoteHandle)
      const sourceFor = <Kind extends typeof review.execution.kind>(kind: Kind) => {
        if (!matchesRheaQuoteSource(input.source, kind)) {
          throw new Error('The source wallet does not support this swap route.')
        }
        return input.source
      }
      if (review.execution.kind === 'evm-signature') {
        const { asset } = sourceFor(review.execution.kind)
        return {
          amountRaw: asset.balance.availableRaw,
          networkFeeRaw: '0',
          networkFeeDecimals: asset.metadata.decimals,
          networkFeeSymbol: asset.metadata.symbol
        }
      }
      if (!review.execution.target) throw new Error('The route has no origin transaction target')
      const funding = {
        depositAddress: review.execution.target,
        executionMode: input.executionMode,
        feeTier: input.feeTier
      }
      const { kind } = review.execution
      if (kind !== 'evm-transaction') {
        return await dependencies.transfer.estimateMaximum({ ...funding, source: sourceFor(kind) })
      }
      const source = sourceFor(kind)
      const plan = await dependencies.rhea.getEvmTransactionPlan(quote.quoteHandle)
      if (plan.approval) throw new Error('A native transfer cannot require a token approval')
      return await dependencies.transfer.estimateMaximum({
        ...funding,
        source,
        evmTransaction: plan.transaction,
        quotedAmountRaw: review.amountIn
      })
    } catch (error) {
      if (
        !(error instanceof EvmWalletClientError) ||
        error.code !== 'insufficient-funds' ||
        attempt === 3 ||
        probe <= 1n
      )
        throw error
      // Re-quote the smaller amount so calldata and value remain bound to the same route.
      probe /= 2n
    } finally {
      await dependencies.rhea.discard(quote.quoteHandle)
    }
  }
  throw new Error('Unable to estimate the route maximum')
}

export async function estimateNearNativeSwapMaximum(
  input: {
    readonly availableRaw: string
    readonly tokenIn: RheaSwapToken
    readonly tokenOut: RheaSwapToken
    readonly sender: string
    readonly recipient: string
    readonly purpose: NonNullable<Parameters<typeof rheaSwapClient.quote>[1]>
    readonly executionMode: 'main' | 'private'
    readonly confidential?: boolean
    readonly slippageBps?: number
    readonly quoteMode?: RheaSwapQuoteRequest['quoteMode']
  },
  dependencies: Pick<
    typeof rheaSwapClient,
    'quote' | 'prepare' | 'readNearDirectNativeHold' | 'discard'
  > = rheaSwapClient
) {
  const available = BigInt(input.availableRaw)
  const probe = available / 2n
  if (probe <= 0n) throw new InsufficientBalanceError(input.tokenIn.symbol)
  const assetRef = (token: RheaSwapToken) => ({
    chain: token.rheaChainId,
    address: token.rheaAddress,
    symbol: token.symbol,
    decimals: token.decimals,
    isNative: token.isNative
  })
  const quote = await dependencies.quote(
    {
      fromChain: input.tokenIn.rheaChainId,
      toChain: input.tokenOut.rheaChainId,
      tokenIn: assetRef(input.tokenIn),
      tokenOut: assetRef(input.tokenOut),
      amountIn: probe.toString(),
      sender: input.sender,
      recipient: input.recipient,
      slippageBps: input.slippageBps ?? 100,
      quoteMode: input.quoteMode ?? 'best-price',
      ...(input.confidential ? { confidentiality: 'basic' as const } : {})
    },
    input.purpose
  )
  try {
    await dependencies.prepare(quote.quoteHandle)
    const holdRaw = await dependencies.readNearDirectNativeHold(quote.quoteHandle, input.sender)
    const hold = BigInt(holdRaw)
    return {
      amountRaw: hold >= available ? '0' : (available - hold).toString(),
      holdRaw
    }
  } finally {
    await dependencies.discard(quote.quoteHandle)
  }
}

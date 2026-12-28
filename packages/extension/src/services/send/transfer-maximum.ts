import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import type { RheaSwapToken } from '@/services/swap/rhea'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import {
  quoteDepositTransferClient,
  type WalletOwnedQuoteAsset
} from '@/services/swap/quote-deposit-transfer-client'
import { rheaSwapClient } from '@/services/swap/rhea/rhea-swap-client'
import { EvmWalletClientError } from '@/services/chains/evm/evm-wallet-client'
import { InsufficientBalanceError } from '@/lib/errors'
import type { RheaSwapQuoteRequest } from '@/core/swap/rhea-swap-request'
import { isSendFamily, type SendFamily } from './send-family'

type NativeSourceBase = Omit<WalletOwnedQuoteAsset, 'family'>
const nativeSources = {
  evm: base => ({ ...base, family: 'evm' }),
  solana: base => ({ ...base, family: 'solana' }),
  near: base => ({ ...base, family: 'near' }),
  bitcoin: (base, bitcoinAddressType = 'p2wpkh') => ({
    ...base,
    family: 'bitcoin',
    bitcoinAddressType
  })
} satisfies {
  [Family in SendFamily]: (
    base: NativeSourceBase,
    addressType?: BitcoinSupportedAddressType
  ) => Extract<WalletOwnedQuoteAsset, { family: Family }>
}

export function createNativeTransferSource(input: {
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly availableRaw: string
  readonly sender: string
  readonly bitcoinAddressType?: BitcoinSupportedAddressType
}): WalletOwnedQuoteAsset {
  const asset = {
    ...input.asset,
    balance: { ...input.asset.balance, availableRaw: input.availableRaw }
  }
  const base = {
    asset,
    networkFeeAsset: asset,
    chain: input.chain,
    refundAddress: input.sender,
    sourceAssetId: asset.asset.id
  }
  const family = input.chain.chain.family
  if (!isSendFamily(family)) throw new Error('Unsupported transfer source')
  return nativeSources[family](base, input.bitcoinAddressType)
}

export async function estimateNativeTransferMaximum(
  input: {
    readonly source: WalletOwnedQuoteAsset
    readonly recipient: string
    readonly feeSelection?: EvmFeeSelection
    readonly feeTier?: 'low' | 'standard' | 'fast'
    readonly executionMode?: 'main' | 'private'
    readonly stationPaysGas?: boolean
  },
  client: Pick<typeof quoteDepositTransferClient, 'estimateMaximum'> = quoteDepositTransferClient
) {
  return client.estimateMaximum({
    source: input.source,
    depositAddress: input.recipient,
    feeSelection: input.feeSelection,
    feeTier: input.feeTier,
    executionMode: input.executionMode,
    ...(input.stationPaysGas === true ? { stationPaysGas: true } : {})
  })
}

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
      if (review.execution.kind === 'evm-signature') {
        return {
          amountRaw: input.source.asset.balance.availableRaw,
          networkFeeRaw: '0',
          networkFeeDecimals: input.source.asset.metadata.decimals,
          networkFeeSymbol: input.source.asset.metadata.symbol
        }
      }
      if (!review.execution.target) throw new Error('The route has no origin transaction target')
      const plan =
        input.source.family === 'evm' && review.execution.kind === 'evm-transaction'
          ? await dependencies.rhea.getEvmTransactionPlan(quote.quoteHandle)
          : null
      if (plan?.approval) throw new Error('A native transfer cannot require a token approval')
      return await dependencies.transfer.estimateMaximum({
        source: input.source,
        depositAddress: review.execution.target,
        executionMode: input.executionMode,
        feeTier: input.feeTier,
        ...(plan ? { evmTransaction: plan.transaction, quotedAmountRaw: review.amountIn } : {})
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

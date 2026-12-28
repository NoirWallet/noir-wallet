import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import {
  resolveRheaPrivateTransferToken,
  type RheaSwapQuoteRequest,
  type RheaSwapToken
} from '@/core/services/rhea-swap'
import type { EvmFeeSelection } from '@/infrastructure/chains/evm'
import type { BitcoinSupportedAddressType } from '@/core/chains/bitcoin'
import { decodeNearContractId } from '@/core/chains/near/near-portfolio-assets'
import {
  NEAR_DIRECT_RHEA_TOKEN_LIST_CHAIN_ID,
  nearDirectCatalogToken,
  nearDirectQuoteAsset,
  nearQuoteCatalogProtocolAssetId
} from '@/core/chains/near/near-incognito-move'
import {
  quoteDepositTransferClient,
  type WalletOwnedQuoteAsset
} from './quote-deposit-transfer-client'
import { findRheaSwapDescriptorForWalletChain } from './cross-chain-send-assets'
import { toWalletEvmQuoteToken } from '@/core/tokens/evm-swap-token'
import { rheaSwapClient } from './rhea-swap-client'
import { EvmWalletClientError } from './evm-wallet-client'
import { InsufficientBalanceError } from '@/lib/errors'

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
  if (family === 'bitcoin')
    return { ...base, family, bitcoinAddressType: input.bitcoinAddressType ?? 'p2wpkh' }
  if (family === 'evm' || family === 'solana' || family === 'near') return { ...base, family }
  throw new Error('Unsupported transfer source')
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

function resolveNearMoveQuoteToken(
  asset: PortfolioAssetView,
  tokens: readonly RheaSwapToken[]
): RheaSwapToken | null {
  if (asset.asset.chainId === 'near:mainnet') {
    const contractId =
      asset.asset.kind === 'token' && asset.asset.reference
        ? decodeNearContractId(asset.asset.reference)
        : ''
    const quoteAsset = nearDirectQuoteAsset({
      ...asset.asset,
      catalogProtocolAssetId: contractId
        ? nearQuoteCatalogProtocolAssetId(
            contractId,
            tokens.map(token => token.assetId)
          )
        : null
    })
    return quoteAsset ? nearDirectCatalogToken(tokens, quoteAsset) : null
  }
  const wallet = toWalletEvmQuoteToken(asset)
  if (!wallet) return null
  const catalog = resolveRheaPrivateTransferToken(
    tokens,
    asset.asset.kind === 'token' ? asset.asset.reference : null
  )
  if (
    catalog &&
    catalog.rheaChainId === wallet.rheaChainId &&
    catalog.isNative === wallet.isNative &&
    (wallet.isNative || catalog.rheaAddress.toLowerCase() === wallet.rheaAddress.toLowerCase())
  ) {
    return catalog
  }
  return wallet
}

export async function estimateNearMoveMaximum(
  input: {
    readonly asset: PortfolioAssetView
    readonly destinationAsset?: PortfolioAssetView
    readonly availableRaw: string
    readonly sender: string
    readonly recipient: string
    readonly purpose: NonNullable<Parameters<typeof rheaSwapClient.quote>[1]>
    readonly executionMode: 'main' | 'private'
    readonly confidential?: boolean
    readonly slippageBps?: number
    readonly quoteMode?: RheaSwapQuoteRequest['quoteMode']
  },
  dependencies: {
    readonly listTokens: typeof rheaSwapClient.listTokens
    readonly nearMaximum: typeof estimateNearNativeSwapMaximum
  } = {
    listTokens: request => rheaSwapClient.listTokens(request),
    nearMaximum: estimateNearNativeSwapMaximum
  }
) {
  if (input.asset.asset.chainId !== 'near:mainnet' || input.asset.asset.kind !== 'native') {
    throw new Error('Transfer maximum is unavailable')
  }
  const sourceCatalog = await dependencies
    .listTokens({
      direction: 'from',
      tokenListChainIds: [NEAR_DIRECT_RHEA_TOKEN_LIST_CHAIN_ID]
    })
    .catch(() => null)
  const tokenIn = resolveNearMoveQuoteToken(input.asset, sourceCatalog?.tokens ?? [])
  if (!tokenIn) throw new Error('Transfer maximum is unavailable')
  let tokenOut = tokenIn
  if (
    input.destinationAsset &&
    input.destinationAsset.asset.chainId !== input.asset.asset.chainId
  ) {
    const destinationDescriptor = findRheaSwapDescriptorForWalletChain(
      input.destinationAsset.asset.chainId
    )
    if (!destinationDescriptor) throw new Error('Transfer maximum is unavailable')
    const destinationCatalog = await dependencies
      .listTokens({
        direction: 'cross-chain-to',
        tokenListChainIds: [destinationDescriptor.tokenListChainId]
      })
      .catch(() => null)
    const destination = resolveNearMoveQuoteToken(
      input.destinationAsset,
      destinationCatalog?.tokens ?? []
    )
    if (!destination || destination.rheaChainId === tokenIn.rheaChainId) {
      throw new Error('Transfer maximum is unavailable')
    }
    tokenOut = destination
  }
  const maximum = await dependencies.nearMaximum({
    availableRaw: input.availableRaw,
    tokenIn,
    tokenOut,
    sender: input.sender,
    recipient: input.recipient,
    purpose: input.purpose,
    executionMode: input.executionMode,
    confidential: input.confidential,
    slippageBps: input.slippageBps,
    quoteMode: input.quoteMode
  })
  return {
    amountRaw: maximum.amountRaw,
    networkFeeRaw: maximum.holdRaw,
    networkFeeSymbol: input.asset.metadata.symbol,
    networkFeeDecimals: input.asset.metadata.decimals
  }
}

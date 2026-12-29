import { isAdapterFamily, type AdapterFamily } from '@/config/multichain-feature-flags'
import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import { parseNearAccountId } from '@/core/chains/near/identifiers'
import { decodeNearContractId } from '@/core/chains/near/near-portfolio-assets'
import {
  nearDirectCatalogToken,
  nearDirectQuoteAsset,
  nearQuoteCatalogProtocolAssetId
} from '@/core/chains/near/near-incognito-move'
import {
  resolveRheaPrivateTransferToken,
  type RheaSwapEvmTransactionPlan,
  type RheaSwapToken
} from '@/services/swap/rhea'
import type { RheaSwapQuoteMode } from '@/core/swap/rhea-quote-view'
import { findRheaSwapDescriptorForWalletChain } from './cross-chain-send-assets'
import { preferWalletEvmQuoteToken, toWalletEvmQuoteToken } from '@/core/tokens/evm-swap-token'
import type { ConfidentialFundingPreview } from '@/services/shield'
import { formatBaseUnitDecimalAmount, formatFeeAmount } from '@/lib/number-format'
import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import type { EvmFeeEstimate } from '@/infrastructure/chains/evm'
import { getChainAdapter } from '@/services/chains'
import { rheaSwapClient } from '@/services/swap/rhea/rhea-swap-client'
import { requiredRheaEvmApproval } from '@/services/swap/rhea/rhea-evm-approval'
import { CONFIDENTIAL_QUOTED_FEE_UNREPRESENTABLE_ERROR } from '@/services/clients/near-intents/confidential/funding-api'
import { formatIntentsConfirmationTime } from './confirmation-time-format'
import { readSwapErrorReason } from '@/services/swap/swap-quote-error-message'

const BRIDGE_MINIMUM_RAW = /amount is too low for bridge,?\s*try at least ([0-9]+)/i

export function formatTransferQuoteMinimumError(
  error: string,
  decimals: number,
  symbol: string
): string | null {
  if (error === CONFIDENTIAL_QUOTED_FEE_UNREPRESENTABLE_ERROR) {
    return CONFIDENTIAL_QUOTED_FEE_UNREPRESENTABLE_ERROR
  }
  const match = BRIDGE_MINIMUM_RAW.exec(readSwapErrorReason(error))
  if (!match) return null
  const amount = formatFeeAmount(formatBaseUnitDecimalAmount(match[1]!, decimals))
  return `Minimum transfer amount is ${amount} ${symbol}.`
}

export interface BalanceTransferEstimate {
  readonly expiresAt: number
  readonly routeFeeRaw: string | null
  readonly sourceNetworkFee?: {
    readonly raw: string
    readonly symbol: string
    readonly decimals: number
    readonly storageReserveRaw?: string
    readonly attachedDepositsRaw?: string
  }
  /** Native yocto that must remain outside a direct NEAR amount. Not part of the displayed fee. */
  readonly nativeHoldRaw?: string
  readonly sourceEvmFee?: {
    readonly gasLimit: string
    readonly maxFeePerGasWei: string | null
    readonly maxPriorityFeePerGasWei: string | null
    readonly gasPriceWei: string | null
    readonly transactionType?: 'legacy' | 'eip1559'
    readonly tierMaximumFeeWei?: EvmFeeEstimate['tierMaximumFeeWei']
    readonly l1FeeWei?: string
  }
  readonly time: string
}

const DIRECT_MAXIMUM_MINUTES = 5
const CLUSTER_MAXIMUM_MINUTES = 10 + 2 // Batch execution and arrival allowance.

function formatTransferTime(seconds: number | undefined, maximumMinutes: number): string {
  const range = formatIntentsConfirmationTime(seconds, maximumMinutes)
  return range === '—' ? `Up to ${maximumMinutes} min` : range
}

function routeFee(amountRaw: string, outputRaw: string): string | null {
  const difference = BigInt(amountRaw) - BigInt(outputRaw)
  return difference.toString()
}

export function clusterTransferEstimate(
  amountRaw: string,
  preview: ConfidentialFundingPreview
): BalanceTransferEstimate {
  return {
    expiresAt: preview.expiresAt,
    routeFeeRaw: routeFee(amountRaw, preview.amountOutRaw),
    time: formatTransferTime(preview.timeEstimateSeconds, CLUSTER_MAXIMUM_MINUTES)
  }
}

async function estimateDirectSourceNetworkFee(
  input: {
    readonly asset: PortfolioAssetView
    readonly chain: PortfolioChainView
    readonly nativeFeeAsset: PortfolioAssetView
    readonly sender: string
    readonly executionMode: 'main' | 'private'
    readonly feeSelection?: EvmFeeSelection
    readonly stationPaysGas?: boolean
    readonly signal: AbortSignal
  },
  plan: RheaSwapEvmTransactionPlan
): Promise<Required<Pick<BalanceTransferEstimate, 'sourceNetworkFee' | 'sourceEvmFee'>>> {
  const approval = await requiredRheaEvmApproval({
    approval: plan.approval,
    chainId: input.chain.chain.id,
    owner: input.sender,
    executionMode: input.executionMode,
    getTokenAllowance: getChainAdapter('evm').transaction.getTokenAllowance
  })
  const calls = [...(approval ? [approval.transaction] : []), plan.transaction]
  const feeOptions = {
    executionMode: input.executionMode,
    ...(input.feeSelection ? { feeSelection: input.feeSelection } : {}),
    ...(input.stationPaysGas === true ? { stationPaysGas: true } : {})
  }
  const fees: EvmFeeEstimate[] = []
  for (const call of calls) {
    input.signal.throwIfAborted()
    const forApproval = call === approval?.transaction
    // Native Direct plans with empty calldata are plain transfers.
    fees.push(
      input.asset.asset.kind === 'native' && call.data === '0x' && !forApproval
        ? await getChainAdapter('evm').transaction.estimateFee(
            {
              assetId: input.asset.asset.id,
              recipient: call.to,
              amountRaw: call.value
            },
            feeOptions
          )
        : await getChainAdapter('evm').transaction.estimateContractCallFee(
            {
              chainId: input.chain.chain.id,
              contractAddress: call.to,
              valueRaw: call.value,
              calldata: call.data
            },
            feeOptions
          )
    )
  }
  input.signal.throwIfAborted()
  const lastFee = fees[fees.length - 1]!
  return {
    sourceNetworkFee: {
      raw: fees.reduce((sum, item) => sum + BigInt(item.maximumFeeWei), 0n).toString(),
      symbol: input.nativeFeeAsset.metadata.symbol,
      decimals: input.nativeFeeAsset.metadata.decimals
    },
    sourceEvmFee: {
      gasLimit: lastFee.gasLimit,
      maxFeePerGasWei: lastFee.maxFeePerGasWei,
      maxPriorityFeePerGasWei: lastFee.maxPriorityFeePerGasWei,
      gasPriceWei: lastFee.gasPriceWei ?? null,
      transactionType: lastFee.transactionType,
      ...(lastFee.tierMaximumFeeWei ? { tierMaximumFeeWei: lastFee.tierMaximumFeeWei } : {}),
      ...(lastFee.l1FeeWei ? { l1FeeWei: lastFee.l1FeeWei } : {})
    }
  }
}

type DirectTransferInput = {
  readonly asset: PortfolioAssetView
  readonly chain: PortfolioChainView
  readonly destinationAsset?: PortfolioAssetView
  readonly nativeFeeAsset: PortfolioAssetView | null
  readonly amountRaw: string
  readonly sender: string
  readonly recipient: string
  readonly executionMode: 'main' | 'private'
  readonly slippageBps: number
  readonly quoteMode: RheaSwapQuoteMode
  readonly feeSelection?: EvmFeeSelection
  readonly stationPaysGas?: boolean
  readonly signal: AbortSignal
}

type DirectTransferEstimator = (
  input: DirectTransferInput,
  tokens: readonly RheaSwapToken[]
) => Promise<BalanceTransferEstimate>

const directTransferEstimators: Partial<Record<AdapterFamily, DirectTransferEstimator>> =
  Object.freeze({ evm: estimateEvmDirectTransfer, near: estimateNearDirectTransfer })

function resolveDirectTransfer({ chain }: PortfolioChainView) {
  const { family, id } = chain
  const estimate = isAdapterFamily(family) ? directTransferEstimators[family] : undefined
  if (!estimate) return null
  const descriptor = findRheaSwapDescriptorForWalletChain(id)
  return descriptor?.walletFamily === family
    ? { estimate, tokenListChainId: descriptor.tokenListChainId }
    : null
}

export function isPrivateTransferChain(chain: PortfolioChainView): boolean {
  return (
    resolveDirectTransfer(chain) !== null &&
    chain.chain.capabilities.transaction.status === 'available'
  )
}

export async function estimateDirectTransfer(
  input: DirectTransferInput
): Promise<BalanceTransferEstimate> {
  if (input.destinationAsset) {
    if (input.destinationAsset.asset.chainId === input.asset.asset.chainId) {
      throw new Error('This destination is unavailable for the transfer')
    }
    return estimateCrossChainPrivateTransfer(input)
  }
  const direct = resolveDirectTransfer(input.chain)
  if (!direct || input.asset.asset.chainId !== input.chain.chain.id) {
    throw new Error('This network does not support the transfer')
  }
  const catalog = await rheaSwapClient
    .listTokens({ direction: 'from', tokenListChainIds: [direct.tokenListChainId] })
    .catch(() => null)
  input.signal.throwIfAborted()
  return direct.estimate(input, catalog?.tokens ?? [])
}

async function estimateEvmDirectTransfer(
  input: DirectTransferInput,
  tokens: readonly RheaSwapToken[]
): Promise<BalanceTransferEstimate> {
  const catalogToken = resolveRheaPrivateTransferToken(
    tokens,
    input.asset.asset.kind === 'token' ? input.asset.asset.reference : null
  )
  const token = preferWalletEvmQuoteToken(input.asset, catalogToken)
  if (!token) throw new Error('This asset is unavailable for the transfer')
  const asset = (item: typeof token) => ({
    chain: item.rheaChainId,
    address: item.rheaAddress,
    symbol: item.symbol,
    decimals: item.decimals,
    isNative: item.isNative
  })
  const quote = await rheaSwapClient.quote(
    {
      fromChain: token.rheaChainId,
      toChain: token.rheaChainId,
      tokenIn: asset(token),
      tokenOut: asset(token),
      amountIn: input.amountRaw,
      sender: input.sender,
      recipient: input.recipient,
      slippageBps: input.slippageBps,
      quoteMode: input.quoteMode,
      confidentiality: 'basic'
    },
    input.executionMode === 'private' ? 'private-transfer' : 'public-private-move'
  )
  try {
    input.signal.throwIfAborted()
    let result: BalanceTransferEstimate = {
      expiresAt: Math.min(quote.expiresAt ?? Infinity, Date.now() + 30_000),
      routeFeeRaw: routeFee(input.amountRaw, quote.estimatedOut),
      time: formatTransferTime(undefined, DIRECT_MAXIMUM_MINUTES)
    }
    // A route quote remains useful when RPC cannot estimate its source gas.
    try {
      const review = await rheaSwapClient.prepare(quote.quoteHandle)
      input.signal.throwIfAborted()
      result = {
        ...result,
        time: formatTransferTime(review.timeEstimateSeconds, DIRECT_MAXIMUM_MINUTES)
      }
      if (review.execution.kind !== 'evm-transaction') return result
      const plan = await rheaSwapClient.getEvmTransactionPlan(quote.quoteHandle)
      input.signal.throwIfAborted()
      if (!input.nativeFeeAsset) return result
      return {
        ...result,
        ...(await estimateDirectSourceNetworkFee(
          { ...input, nativeFeeAsset: input.nativeFeeAsset },
          plan
        ))
      }
    } catch {
      input.signal.throwIfAborted()
      return result
    }
  } finally {
    await rheaSwapClient.discard(quote.quoteHandle).catch(() => {})
  }
}

function sameTransferRecipient(actual: string, expected: string, chain: string): boolean {
  if (chain !== 'near') return actual.toLowerCase() === expected.toLowerCase()
  try {
    const canonical = parseNearAccountId(actual)
    const wanted = parseNearAccountId(expected)
    return canonical === actual && wanted === expected && canonical === wanted
  } catch {
    return false
  }
}

export function resolveCrossChainQuoteToken(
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

async function estimateCrossChainPrivateTransfer(
  input: DirectTransferInput
): Promise<BalanceTransferEstimate> {
  const destinationAsset = input.destinationAsset
  const sourceDescriptor = findRheaSwapDescriptorForWalletChain(input.chain.chain.id)
  const destinationDescriptor = destinationAsset
    ? findRheaSwapDescriptorForWalletChain(destinationAsset.asset.chainId)
    : undefined
  if (
    !destinationAsset ||
    input.asset.asset.chainId !== input.chain.chain.id ||
    !sourceDescriptor ||
    !destinationDescriptor
  ) {
    throw new Error(
      destinationAsset
        ? 'This destination is unavailable for the transfer'
        : 'This network does not support the transfer'
    )
  }
  const [sourceCatalog, destinationCatalog] = await Promise.all([
    rheaSwapClient
      .listTokens({
        direction: 'from',
        tokenListChainIds: [sourceDescriptor.tokenListChainId]
      })
      .catch(() => null),
    rheaSwapClient
      .listTokens({
        direction: 'cross-chain-to',
        tokenListChainIds: [destinationDescriptor.tokenListChainId]
      })
      .catch(() => null)
  ])
  input.signal.throwIfAborted()
  const token = resolveCrossChainQuoteToken(input.asset, sourceCatalog?.tokens ?? [])
  if (!token) throw new Error('This asset is unavailable for the transfer')
  const destination = resolveCrossChainQuoteToken(
    destinationAsset,
    destinationCatalog?.tokens ?? []
  )
  if (!destination || destination.rheaChainId === token.rheaChainId) {
    throw new Error('This destination is unavailable for the transfer')
  }
  const asset = (item: RheaSwapToken) => ({
    chain: item.rheaChainId,
    address: item.rheaAddress,
    symbol: item.symbol,
    decimals: item.decimals,
    isNative: item.isNative
  })
  const quote = await rheaSwapClient.quote(
    {
      fromChain: token.rheaChainId,
      toChain: destination.rheaChainId,
      tokenIn: asset(token),
      tokenOut: asset(destination),
      amountIn: input.amountRaw,
      sender: input.sender,
      recipient: input.recipient,
      slippageBps: input.slippageBps,
      quoteMode: input.quoteMode,
      confidentiality: 'basic'
    },
    input.executionMode === 'private' ? 'private-cross-chain-withdraw' : 'public-private-move'
  )
  try {
    input.signal.throwIfAborted()
    const review = await rheaSwapClient.prepare(quote.quoteHandle)
    input.signal.throwIfAborted()
    const validExecution =
      token.rheaChainId === 'near'
        ? review.execution.kind === 'near-transaction-batch'
        : review.execution.kind === 'evm-transaction' ||
          (input.executionMode === 'main' && review.execution.kind === 'evm-signature')
    if (
      !review.isCrossChain ||
      review.quoteHandle !== quote.quoteHandle ||
      !review.recipient ||
      !sameTransferRecipient(review.recipient, input.recipient, destination.rheaChainId) ||
      review.fromChain !== token.rheaChainId ||
      review.toChain !== destination.rheaChainId ||
      review.execution.chain !== token.rheaChainId ||
      !validExecution
    ) {
      throw new Error('Cross-chain transfer execution is unavailable')
    }
    let plan: RheaSwapEvmTransactionPlan | null = null
    if (input.executionMode === 'private' && token.rheaChainId !== 'near') {
      plan = await rheaSwapClient.getEvmTransactionPlan(quote.quoteHandle)
      input.signal.throwIfAborted()
      if (
        plan.quoteHandle !== review.quoteHandle ||
        plan.executionId !== review.executionId ||
        String(plan.transaction.chainId) !== token.rheaChainId ||
        (plan.transaction.from !== null &&
          plan.transaction.from.toLowerCase() !== input.sender.toLowerCase())
      ) {
        throw new Error('Cross-chain transfer execution is unavailable')
      }
    }
    const result: BalanceTransferEstimate = {
      expiresAt: Math.min(quote.expiresAt ?? Infinity, Date.now() + 30_000),
      routeFeeRaw: null,
      time: formatTransferTime(review.timeEstimateSeconds, DIRECT_MAXIMUM_MINUTES)
    }
    if (review.execution.kind !== 'evm-transaction' || !input.nativeFeeAsset) return result
    try {
      plan ??= await rheaSwapClient.getEvmTransactionPlan(quote.quoteHandle)
      input.signal.throwIfAborted()
      return {
        ...result,
        ...(await estimateDirectSourceNetworkFee(
          { ...input, nativeFeeAsset: input.nativeFeeAsset },
          plan
        ))
      }
    } catch {
      input.signal.throwIfAborted()
      return result
    }
  } finally {
    await rheaSwapClient.discard(quote.quoteHandle).catch(() => {})
  }
}

async function estimateNearDirectTransfer(
  input: DirectTransferInput,
  tokens: readonly RheaSwapToken[]
): Promise<BalanceTransferEstimate> {
  const token = resolveCrossChainQuoteToken(input.asset, tokens)
  if (!token) throw new Error('This asset is unavailable for the transfer')
  const asset = {
    chain: token.rheaChainId,
    address: token.rheaAddress,
    symbol: token.symbol,
    decimals: token.decimals,
    isNative: token.isNative
  }
  const quote = await rheaSwapClient.quote(
    {
      fromChain: token.rheaChainId,
      toChain: token.rheaChainId,
      tokenIn: asset,
      tokenOut: asset,
      amountIn: input.amountRaw,
      sender: input.sender,
      recipient: input.recipient,
      slippageBps: 100,
      confidentiality: 'basic'
    },
    input.executionMode === 'private' ? 'private-transfer' : 'public-private-move'
  )
  try {
    input.signal.throwIfAborted()
    let nativeHoldRaw: string | undefined
    let networkFeeRaw: string | undefined
    // A route quote remains useful when the batch gas cannot be read.
    try {
      await rheaSwapClient.prepare(quote.quoteHandle)
      input.signal.throwIfAborted()
      if (input.asset.asset.kind === 'native') {
        try {
          nativeHoldRaw = await rheaSwapClient.readNearDirectNativeHold(
            quote.quoteHandle,
            input.sender
          )
        } catch {
          input.signal.throwIfAborted()
        }
      }
    } catch {
      input.signal.throwIfAborted()
    }
    try {
      networkFeeRaw = await rheaSwapClient.readNearDirectNetworkFee(quote.quoteHandle, input.sender)
    } catch {
      input.signal.throwIfAborted()
    }
    input.signal.throwIfAborted()
    const feeAsset = input.nativeFeeAsset?.metadata ?? { symbol: 'NEAR', decimals: 24 }
    return {
      expiresAt: Math.min(quote.expiresAt ?? Infinity, Date.now() + 30_000),
      routeFeeRaw: routeFee(input.amountRaw, quote.estimatedOut),
      time: formatTransferTime(undefined, DIRECT_MAXIMUM_MINUTES),
      ...(nativeHoldRaw === undefined ? {} : { nativeHoldRaw }),
      ...(networkFeeRaw === undefined
        ? {}
        : {
            sourceNetworkFee: {
              raw: networkFeeRaw,
              symbol: feeAsset.symbol,
              decimals: feeAsset.decimals
            }
          })
    }
  } finally {
    await rheaSwapClient.discard(quote.quoteHandle).catch(() => {})
  }
}

export function formatBalanceTransferFee(
  estimate: BalanceTransferEstimate | null,
  asset: PortfolioAssetView | null
): { value: string; networkFee: string | null } {
  if (!estimate || !asset) return { value: '—', networkFee: null }
  const gas = estimate.sourceNetworkFee
  const format = (raw: string, decimals: number, symbol: string) => {
    const value = BigInt(raw)
    const amount = formatBaseUnitDecimalAmount(value < 0n ? -value : value, decimals)
    const display = formatFeeAmount(amount)
    return `${display.startsWith('<') ? '' : '≈ '}${value < 0n ? '-' : ''}${display} ${symbol}`
  }
  return {
    value:
      estimate.routeFeeRaw === null
        ? '—'
        : format(estimate.routeFeeRaw, asset.metadata.decimals, asset.metadata.symbol),
    networkFee: gas ? format(gas.raw, gas.decimals, gas.symbol) : null
  }
}

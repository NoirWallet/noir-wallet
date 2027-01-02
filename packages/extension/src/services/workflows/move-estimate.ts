import type { EvmFeeSelection } from '@/core/chains/evm/fee-selection'
import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import type { RheaSwapQuoteMode } from '@/core/swap/rhea-quote-view'
import { toWalletEvmQuoteToken } from '@/core/tokens/evm-swap-token'
import { spendableNativeMaximumRaw } from '@/core/transactions/transfer-maximum'
import { nearClusterNativeMaximumRaw } from '@/core/chains/near/near-intents-deposit-actions'
import { NEAR_DIRECT_RHEA_TOKEN_LIST_CHAIN_ID } from '@/core/chains/near/near-incognito-move'
import {
  clusterTransferEstimate,
  resolveCrossChainQuoteToken
} from '@/services/send/balance-transfer-estimate'
import { findRheaSwapDescriptorForWalletChain } from '@/services/send/cross-chain-send-assets'
import { createNativeTransferSource } from '@/services/send/transfer-maximum'
import { confidentialFundingClient } from '@/services/shield/funding/client'
import { buildFixedShieldFundsRequest } from '@/services/shield/funds-route'
import { buildShieldTransferRequest } from '@/services/shield/transfer'
import {
  estimateNearNativeSwapMaximum,
  estimateRheaRouteMaximum
} from '@/services/swap/rhea/route-maximum'
import { rheaSwapClient } from '@/services/swap/rhea/rhea-swap-client'

type ConfidentialMoveRoute = Pick<
  Parameters<typeof buildShieldTransferRequest>[0],
  | 'network'
  | 'keyDomainId'
  | 'accountId'
  | 'from'
  | 'to'
  | 'asset'
  | 'chain'
  | 'managed'
  | 'slippageBps'
>
type ConfidentialMoveMethod = 'cluster' | 'deposit'

function buildMoveEstimateRequest(
  route: ConfidentialMoveRoute,
  method: ConfidentialMoveMethod,
  amountRaw: string
) {
  return method === 'cluster'
    ? buildShieldTransferRequest({ ...route, method, amountRaw })
    : buildFixedShieldFundsRequest({
        ...route,
        amountRaw,
        direction: 'shield',
        accountDomain: route.from === 'private' ? 'private' : 'public'
      })
}

export function moveEstimateFeeSelection(fee: EvmFeeSelection): EvmFeeSelection {
  return fee.kind === 'tier' ? { kind: 'tier', tier: 'standard' } : fee
}

export async function estimateConfidentialMove(
  route: ConfidentialMoveRoute,
  method: ConfidentialMoveMethod,
  amountRaw: string,
  signal: AbortSignal
) {
  const preview = await confidentialFundingClient.preview(
    buildMoveEstimateRequest(route, method, amountRaw)
  )
  signal.throwIfAborted()
  return clusterTransferEstimate(amountRaw, preview)
}

export function previewConfidentialMoveFee(
  route: ConfidentialMoveRoute,
  method: ConfidentialMoveMethod,
  amountRaw: string,
  fee: EvmFeeSelection,
  options: { readonly maximum?: boolean; readonly stationPaysGas?: boolean } = {}
) {
  const request = {
    ...buildMoveEstimateRequest(route, method, amountRaw),
    ...(route.chain.chain.family === 'evm' || (options.maximum && method === 'cluster')
      ? { feeSelection: options.maximum ? fee : moveEstimateFeeSelection(fee) }
      : {}),
    ...(options.stationPaysGas ? { stationPaysGas: true } : {})
  }
  return method === 'cluster'
    ? confidentialFundingClient.previewClusterNetworkFee(request)
    : confidentialFundingClient.previewSourceNetworkFee(request)
}

export async function estimateConfidentialMoveMaximum(
  route: ConfidentialMoveRoute | null,
  method: ConfidentialMoveMethod,
  balanceRaw: string,
  feeSelection: EvmFeeSelection
) {
  if (!route) throw new Error('Cluster maximum is unavailable')
  const probeRaw = (BigInt(balanceRaw) / 2n || 1n).toString()
  const fee = await previewConfidentialMoveFee(route, method, probeRaw, feeSelection, {
    maximum: true
  })
  if (!fee) throw new Error('Cluster network fee is unavailable')
  let amountRaw: string
  if (route.chain.chain.family === 'near') {
    if (fee.storageReserveRaw === undefined || fee.storageFeeRaw === undefined) {
      throw new Error('Cluster network fee is unavailable')
    }
    amountRaw = nearClusterNativeMaximumRaw({
      availableRaw: balanceRaw,
      maximumFeeRaw: fee.raw,
      storageReserveRaw: fee.storageReserveRaw,
      storageDepositRaw: fee.storageFeeRaw
    })
  } else {
    amountRaw = spendableNativeMaximumRaw(balanceRaw, fee.raw)
  }
  return {
    amountRaw,
    networkFeeRaw: fee.raw,
    networkFeeSymbol: fee.symbol,
    networkFeeDecimals: fee.decimals
  }
}

export async function estimateDirectMoveMaximum(
  input: {
    readonly asset: PortfolioAssetView
    readonly chain: PortfolioChainView
    readonly destinationAsset?: PortfolioAssetView
    readonly balanceRaw: string
    readonly source: { readonly sender: string; readonly executionMode: 'main' | 'private' } | null
    readonly recipient?: string
    readonly crossChain: boolean
    readonly slippageBps: number
    readonly quoteMode: RheaSwapQuoteMode
    readonly feeSelection: EvmFeeSelection
  },
  rhea: Pick<
    typeof rheaSwapClient,
    'listTokens' | 'quote' | 'prepare' | 'readNearDirectNativeHold' | 'discard'
  > = rheaSwapClient
) {
  const { asset, chain, destinationAsset, balanceRaw, source, recipient, feeSelection } = input
  if (!source || !recipient) throw new Error('Transfer maximum is unavailable')
  if (chain.chain.family === 'near') {
    if (
      asset.asset.kind !== 'native' ||
      asset.asset.chainId !== 'near:mainnet' ||
      chain.chain.id !== asset.asset.chainId
    ) {
      throw new Error('Transfer maximum is unavailable')
    }
    const destination =
      input.crossChain && destinationAsset
        ? findRheaSwapDescriptorForWalletChain(destinationAsset.asset.chainId)
        : null
    if (input.crossChain && !destination) throw new Error('Transfer maximum is unavailable')
    const [from, to] = await Promise.all([
      rhea.listTokens({
        direction: 'from',
        tokenListChainIds: [NEAR_DIRECT_RHEA_TOKEN_LIST_CHAIN_ID]
      }),
      destination
        ? rhea
            .listTokens({
              direction: 'cross-chain-to',
              tokenListChainIds: [destination.tokenListChainId]
            })
            .catch(() => null)
        : null
    ])
    const tokenIn = resolveCrossChainQuoteToken(asset, from.tokens)
    const tokenOut =
      destination && destinationAsset
        ? resolveCrossChainQuoteToken(destinationAsset, to?.tokens ?? [])
        : tokenIn
    if (
      !tokenIn ||
      !tokenOut ||
      (input.crossChain && tokenIn.rheaChainId === tokenOut.rheaChainId)
    ) {
      throw new Error('Transfer maximum is unavailable')
    }
    const maximum = await estimateNearNativeSwapMaximum(
      {
        availableRaw: balanceRaw,
        tokenIn,
        tokenOut,
        sender: source.sender,
        recipient,
        confidential: true,
        purpose: input.crossChain ? 'private-cross-chain-withdraw' : 'private-transfer',
        executionMode: source.executionMode,
        slippageBps: input.slippageBps,
        quoteMode: input.quoteMode
      },
      rhea
    )
    return {
      amountRaw: maximum.amountRaw,
      networkFeeRaw: maximum.holdRaw,
      networkFeeSymbol: asset.metadata.symbol,
      networkFeeDecimals: asset.metadata.decimals
    }
  }
  const tokenIn = toWalletEvmQuoteToken(asset)
  const tokenOut = destinationAsset ? toWalletEvmQuoteToken(destinationAsset) : tokenIn
  if (chain.chain.family !== 'evm' || !tokenIn || !tokenOut) {
    throw new Error('Transfer maximum is unavailable')
  }
  return estimateRheaRouteMaximum({
    source: {
      ...createNativeTransferSource({ asset, chain, availableRaw: balanceRaw }),
      family: 'evm',
      refundAddress: source.sender,
      sourceAssetId: asset.asset.id
    },
    tokenIn,
    tokenOut,
    recipient,
    confidential: true,
    purpose: input.crossChain ? 'private-cross-chain-withdraw' : 'private-transfer',
    executionMode: source.executionMode,
    slippageBps: input.slippageBps,
    quoteMode: input.quoteMode,
    ...(feeSelection.kind === 'tier' ? { feeTier: feeSelection.tier } : {})
  })
}

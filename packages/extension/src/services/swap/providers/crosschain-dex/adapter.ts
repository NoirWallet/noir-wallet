import { INTENTS_ASSET_IDS, getEvmNativeProtocolAssetId } from '@/config/intents-asset-ids'
import { NOIR_MOVE_REFERRAL, NOIR_PRIVATELY_REFERRAL, NOIR_SWAP_REFERRAL } from '@/config/intents'
import {
  RHEA_SWAP_CHAIN_CATALOG,
  normalizeRheaSwapEvmTokenAssetId,
  type PrivateQuotePurpose,
  type RheaSwapExecutionView,
  type RheaSwapQuoteRequest,
  type RheaSwapToken
} from '@/core/transactions/rhea-swap/rhea-swap-model'
import {
  isRheaSwapRecord as isRecord,
  readRheaSwapString as readString
} from '@/core/transactions/rhea-swap/rhea-swap-validation'
import type {
  AssetRef,
  QuoteRequest,
  SwapTokenListItem
} from '@/services/clients/crosschain-dex/protocol'
import type { SwapBuild } from './build'

const RAW_AMOUNT_PATTERN = /^(0|[1-9][0-9]{0,77})$/

export function rheaSwapReferral(purpose?: PrivateQuotePurpose): string {
  if (purpose === 'public-private-send') return NOIR_PRIVATELY_REFERRAL
  if (purpose === 'public-private-move') return NOIR_MOVE_REFERRAL
  return NOIR_SWAP_REFERRAL
}

const RHEA_NATIVE_QUOTE_ADDRESSES = Object.freeze(
  new Map<string, string>([
    ['btc:nep141:btc.omft.near', 'btc'],
    ['solana:nep141:sol.omft.near', 'So11111111111111111111111111111111111111112'],
    ['zcash:nep141:zec.omft.near', 'zec']
  ])
)
const RHEA_NATIVE_CATALOG_ALIASES = new Map([
  ['zcash:zec:mainnet:native', { assetId: INTENTS_ASSET_IDS.zec, quoteAddress: 'zec' }]
])

export function getRheaSwapTokenRouteAddress(
  token: Pick<RheaSwapToken, 'rheaChainId' | 'rheaAddress' | 'isNative'>
): string {
  const address = token.isNative
    ? (RHEA_NATIVE_QUOTE_ADDRESSES.get(`${token.rheaChainId}:${token.rheaAddress}`) ??
      RHEA_NATIVE_CATALOG_ALIASES.get(`${token.rheaChainId}:${token.rheaAddress}`)?.quoteAddress ??
      token.rheaAddress)
    : token.rheaAddress
  return /^[1-9]\d*$/.test(token.rheaChainId) ? address.toLowerCase() : address
}

export function toRheaSwapProtocolRequest(
  value: RheaSwapQuoteRequest,
  purpose?: PrivateQuotePurpose
): QuoteRequest {
  const { quoteMode, ...quoteFields } = value
  const fast = quoteMode === 'fast'
  return Object.freeze({
    ...quoteFields,
    tokenIn: toRheaSwapProtocolAsset(value.tokenIn),
    tokenOut: toRheaSwapProtocolAsset(value.tokenOut),
    extensions: Object.freeze({ referral: rheaSwapReferral(purpose) }),
    quoteWaitingTimeMs: fast ? 2_000 : 6_000,
    sameChainTimeoutMs: fast ? 1_000 : 1_500,
    crossChainTimeoutMs: fast ? 2_000 : 6_000
  })
}

function toRheaSwapProtocolAsset(asset: AssetRef): AssetRef {
  // Retained catalog values must not leak a catalog-only identifier into the quote API.
  const alias = RHEA_NATIVE_CATALOG_ALIASES.get(`${asset.chain}:${asset.address}`)
  return alias ? Object.freeze({ ...asset, address: alias.quoteAddress, isNative: true }) : asset
}

export function toRheaSwapToken(item: SwapTokenListItem): RheaSwapToken {
  const descriptor = RHEA_SWAP_CHAIN_CATALOG.find(
    chain => chain.tokenListChainId === item.tokenListChainId
  )
  if (!descriptor || descriptor.apiChainId !== item.chain) {
    throw new Error('RHEA Swap token chain metadata mismatch')
  }
  const numericPrice = item.price === null ? 0 : Number(item.price)
  if (!Number.isFinite(numericPrice) || numericPrice < 0) {
    throw new Error('RHEA Swap token price is invalid')
  }
  const updatedAt = item.priceUpdatedAt ?? 0
  const priceUpdatedAt = new Date(updatedAt > 0 ? updatedAt * 1_000 : 0).toISOString()
  const icon = item.logoURI && item.logoURI.startsWith('https://') ? item.logoURI : null
  const catalogAssetId =
    RHEA_NATIVE_CATALOG_ALIASES.get(`${item.chain}:${item.assetId}`)?.assetId ?? item.assetId
  const nativeQuoteAddress = RHEA_NATIVE_QUOTE_ADDRESSES.get(`${item.chain}:${catalogAssetId}`)
  const isEvmChain = /^[0-9]+$/.test(descriptor.apiChainId)
  const evmNativeAssetId = isEvmChain
    ? getEvmNativeProtocolAssetId(`eip155:${descriptor.apiChainId}`)
    : null
  // NearIntents source rows may identify native EVM assets only by their protocol ID.
  const isNative =
    item.isNative ||
    nativeQuoteAddress !== undefined ||
    (evmNativeAssetId !== null && catalogAssetId === evmNativeAssetId)
  const chainScopedCatalogAssetId =
    isEvmChain && !evmNativeAssetId
      ? `eip155:${descriptor.apiChainId}/${isNative ? 'slip44:60' : `erc20:${readEvmQuoteAddress(item)}`}`
      : catalogAssetId
  const quoteAddress = nativeQuoteAddress
    ? nativeQuoteAddress
    : isEvmChain && !isNative
      ? readEvmQuoteAddress(item)
      : isRecord(item.raw) && typeof item.raw.address === 'string'
        ? readString(item.raw.address, 'RHEA Swap quote token address')
        : readString(item.address, 'RHEA Swap quote token address')
  const assetId = isNative
    ? (evmNativeAssetId ?? chainScopedCatalogAssetId)
    : normalizeRheaSwapEvmTokenAssetId(chainScopedCatalogAssetId, item.chain, quoteAddress, false)
  return Object.freeze({
    assetId: readString(assetId, 'RHEA Swap asset ID'),
    blockchain: descriptor.blockchain,
    contractAddress: isNative ? null : item.contractAddress,
    decimals: item.decimals,
    icon,
    price: numericPrice,
    priceUpdatedAt,
    symbol: readString(item.symbol, 'RHEA Swap token symbol', 64),
    rheaChainId: item.chain,
    tokenListChainId: item.tokenListChainId,
    rheaAddress: quoteAddress,
    isNative,
    sources: Object.freeze(
      item.sources.map(source => readString(source, 'RHEA Swap token source', 64))
    )
  })
}

function readEvmQuoteAddress(item: SwapTokenListItem): string {
  const candidate = item.contractAddress ?? item.address
  if (typeof candidate !== 'string' || !/^0x[0-9a-fA-F]{40}$/.test(candidate)) {
    throw new Error('RHEA Swap EVM quote token address is invalid')
  }
  return candidate.toLowerCase()
}

export function toRheaSwapExecutionView(build: SwapBuild): RheaSwapExecutionView {
  const execution = build.execution
  const target =
    execution.kind === 'evm-transaction'
      ? execution.tx.to
      : execution.kind === 'evm-signature'
        ? execution.request.router
        : execution.kind === 'near-transaction-batch'
          ? (execution.transactions[0]?.receiverId ?? null)
          : execution.kind === 'solana-transaction'
            ? null
            : 'depositAddress' in execution
              ? execution.depositAddress
              : null
  const amountRaw =
    'amount' in execution && RAW_AMOUNT_PATTERN.test(execution.amount)
      ? execution.amount
      : execution.kind === 'evm-transaction'
        ? execution.tx.value
        : null
  return Object.freeze({
    kind: execution.kind,
    chain: execution.chain,
    approvalRequired:
      (execution.kind === 'evm-transaction' || execution.kind === 'evm-signature') &&
      execution.approval !== undefined,
    target,
    amountRaw
  })
}

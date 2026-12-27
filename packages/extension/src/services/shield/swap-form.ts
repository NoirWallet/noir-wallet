import { findAssetPrice, type AssetPriceReadModel } from '@/core/prices'
import { getZcashChainId } from '@/core/chains/registry'
import {
  isConfidentialZecAsset,
  matchesConfidentialSwapAsset,
  nearConfidentialProvider
} from '@/services/shield/providers/near-confidential'
import type { ShieldSwapSourceContext } from './provider-types'
import { getEvmNetworkConfigs } from '@/config/networks'
import type { FundingSource, Network } from '@/types'
import type { FundingSourceOption } from '@/core/wallet/funding-source'
import { ZEC_ZCASH_ASSET } from '@/config/intents'
import { ZEC_DECIMALS } from '@/config/wallet'
import { parseZcashAddress } from '@/core/address-book/address-book'
import {
  nearDirectCatalogToken,
  nearDirectQuoteAsset
} from '@/core/chains/near/near-incognito-move'
import {
  NEAR_MAINNET_NATIVE_ASSET_ID,
  NEAR_WRAPPED_PROTOCOL_ASSET_ID
} from '@/core/chains/near/near-portfolio-assets'
import { hasTransparentIncludingUnifiedEncoding } from '@/core/zcash/address'
import type { ConfidentialFundingReview } from '@/services/shield'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { formatShieldSymbol } from '@/lib/format'
import type { Translator } from '@/i18n/translator'
import { formatBaseUnitDecimalAmount, parseDisplayUnitAmount } from '@/lib/number-format'
import type { PrepareConfidentialFundingRequest } from './funding/client'
import type { NativeZecSwapRow } from './swap-zec-sources'
import {
  buildExternalShieldWithdrawRequest,
  getZcashTokenPickerChain,
  matchesExternalShieldWithdrawReview,
  nearConfidentialHoldingSearchTerms,
  selectDefaultShieldWithdrawSource,
  shieldFundingAvailableRaw,
  type ShieldFundingAsset,
  type ShieldTokenPickerItem
} from './transfer'

export const nativeZecDestinationKey = (source: FundingSource) => `native-zec-destination:${source}`

export function resolveConfidentialSwapPair(input: {
  readonly context: ShieldSwapSourceContext
  readonly choices: readonly ShieldFundingAsset[]
  readonly options: readonly ShieldFundingAsset[]
  readonly balances: readonly Readonly<{ tokenId: string; available: string }>[] | null
  readonly prices: AssetPriceReadModel | null
  readonly sourceId: string | null
  readonly destinationId: string | null
  readonly nativeZecDestination: FundingSource | null
  readonly loading: boolean
}) {
  const { context, choices, options, balances, prices, sourceId, destinationId } = input
  let from: ShieldFundingAsset | null = null
  if (sourceId !== null) {
    from = nearConfidentialProvider.selectSwapSource(context, choices, sourceId)
  } else if (!input.loading) {
    const candidates = choices.filter(item => item.asset.asset.id !== destinationId)
    const preferred = selectDefaultShieldWithdrawSource(options, balances, prices, context.network)
    const selected = candidates.find(item => item === preferred) ?? candidates[0]
    if (selected) {
      from = nearConfidentialProvider.selectSwapSource(context, candidates, selected.asset.asset.id)
    }
  }
  if (input.nativeZecDestination) {
    return {
      from,
      to: options.find(item => item.managed.protocolAssetId === ZEC_ZCASH_ASSET) ?? null
    }
  }
  if (destinationId !== null) {
    return {
      from,
      to: options.find(item => matchesConfidentialSwapAsset(item, destinationId)) ?? null
    }
  }
  const destinations = options.filter(item => item.asset.asset.id !== from?.asset.asset.id)
  const ethereum = destinations.filter(item => item.asset.asset.chainId === 'eip155:1')
  const usdc = getEvmNetworkConfigs(context.network)
    .find(config => config.chainId === 'eip155:1')
    ?.usdcContract?.toLowerCase()
  const to =
    ethereum.find(
      item =>
        item.asset.asset.namespace === 'erc20' && item.asset.asset.reference.toLowerCase() === usdc
    ) ??
    ethereum.find(item => item.asset.asset.kind === 'native') ??
    destinations[0] ??
    null
  return { from, to }
}

type ShieldCatalogMatch = {
  readonly assetId: string
  readonly rheaAddress?: string
  readonly rheaChainId?: string
  readonly isNative?: boolean
}

/** Prefer the native NEAR catalog row when it shares wNEAR's protocol asset id. */
export function resolveShieldFormCatalogToken<T extends ShieldCatalogMatch>(
  tokens: readonly T[],
  asset: ShieldFundingAsset | null | undefined
): T | null {
  if (!asset) return null
  const quote = nearDirectQuoteAsset({
    ...asset.asset.asset,
    catalogProtocolAssetId: asset.managed.protocolAssetId
  })
  if (quote) {
    const routable = tokens.filter(
      (token): token is T & { readonly rheaAddress: string; readonly rheaChainId: string } =>
        typeof token.rheaAddress === 'string' && typeof token.rheaChainId === 'string'
    )
    const matched = nearDirectCatalogToken(routable, quote)
    if (matched) return matched
  }
  return tokens.find(token => token.assetId === asset.managed.protocolAssetId) ?? null
}

function isOnChainWrappedNearCatalogToken(token: {
  readonly assetId: string
  readonly contractAddress?: string | null
  readonly isNative?: boolean
}): boolean {
  if (token.isNative === true && token.contractAddress == null) return false
  return token.contractAddress === 'wrap.near' || token.assetId === NEAR_WRAPPED_PROTOCOL_ASSET_ID
}

export function resolveShieldFormDisplayToken<
  T extends ShieldCatalogMatch & {
    readonly contractAddress?: string | null
    readonly isNative?: boolean
    readonly icon?: string | null
    readonly symbol?: string
  }
>(tokens: readonly T[], asset: ShieldFundingAsset | null | undefined): T | null {
  const matched = resolveShieldFormCatalogToken(tokens, asset)
  if (!matched || asset?.asset.asset.id !== NEAR_MAINNET_NATIVE_ASSET_ID) return matched
  if (!isOnChainWrappedNearCatalogToken(matched)) return matched
  const native = tokens.find(
    token =>
      token.assetId === matched.assetId && token.isNative === true && token.contractAddress == null
  )
  if (native) return native
  const icon = asset.asset.metadata.iconUrl
  return {
    ...matched,
    isNative: true,
    contractAddress: null,
    symbol: asset.asset.metadata.symbol || matched.symbol,
    ...(icon ? { icon } : {})
  }
}

/** Shield spends native NEAR, so a wNEAR catalog symbol still displays as NEAR. */
export function shieldFormDisplaySymbol(
  asset: ShieldFundingAsset | null | undefined
): string | undefined {
  const symbol = asset?.asset.metadata.symbol
  return symbol ? formatShieldSymbol(symbol) : undefined
}

export function shieldSwapReference(asset: ShieldFundingAsset) {
  return {
    assetId: asset.managed.protocolAssetId,
    symbol: shieldFormDisplaySymbol(asset) ?? asset.asset.metadata.symbol
  }
}

export function shieldSwapPickerChain(asset: ShieldFundingAsset) {
  const chain = asset.chain.chain
  return {
    chainId: chain.id,
    chainName: chain.displayName,
    badgeBlockchain: resolveChainIconAlias(chain.family, chain.displayName, chain.id),
    sourceLabel: asset.managed.protocolAssetId === ZEC_ZCASH_ASSET ? 'NEAR Confidential' : undefined
  }
}

function canMoveShieldSwapZecToUnifiedAddress(
  source: ShieldFundingAsset | null,
  address: string | undefined,
  network: Network
): boolean {
  if (!source || !address || !isConfidentialZecAsset(source, network)) return false
  try {
    return parseZcashAddress(address, network).scheme === 'zcash-full-unified'
  } catch {
    return false
  }
}

function isShieldSwapNativeZecRecipient(
  address: string,
  network: Network,
  fundingSource?: FundingSource
): boolean {
  if (fundingSource === 'bonsai') return hasTransparentIncludingUnifiedEncoding(address, network)
  try {
    const { scheme } = parseZcashAddress(address, network)
    return (
      (fundingSource !== 'shielded' && scheme.startsWith('zcash-transparent-')) ||
      (fundingSource !== 'transparent' && scheme === 'zcash-full-unified')
    )
  } catch {
    return false
  }
}

export function buildShieldDestinationPickerRows({
  options,
  prices,
  balances,
  network,
  source = null,
  nativeZecDestinations = [],
  nativeZecSourceRows = []
}: Readonly<{
  options: readonly ShieldFundingAsset[]
  prices: AssetPriceReadModel | null
  balances: readonly Readonly<{ tokenId: string; available: string }>[] | null
  network: Network
  source?: ShieldFundingAsset | null
  nativeZecDestinations?: readonly FundingSourceOption[]
  nativeZecSourceRows?: readonly NativeZecSwapRow[]
}>): (ShieldTokenPickerItem &
  ({ kind: 'native-zec'; fundingSource: FundingSource } | { kind: 'confidential' }))[] {
  const nativePrice = findAssetPrice(prices, `${getZcashChainId(network)}/slip44:133`)?.priceUsd
  const excludedProtocolAssetId = source?.managed.protocolAssetId
  return [
    ...nativeZecDestinations
      .filter(({ type, address }) => isShieldSwapNativeZecRecipient(address, network, type))
      .map(({ address, type }) => {
        const availableRaw = nativeZecSourceRows.find(
          row => row.zcashFundingSource === type && row.option.address === address
        )?.availableRaw
        return {
          ...getZcashTokenPickerChain(network),
          kind: 'native-zec' as const,
          fundingSource: type,
          key: nativeZecDestinationKey(type),
          assetId: 'zec',
          searchTerms: [address],
          symbol: 'ZEC',
          name: 'Zcash',
          nativeIconChain: 'zcash',
          zcashFundingSource: type,
          decimals: ZEC_DECIMALS,
          availableRaw,
          displayBalance: availableRaw === undefined ? '—' : undefined,
          priceUsd: nativePrice,
          ariaLabel: `ZEC ${type} on Zcash`
        }
      }),
    ...options
      .filter(asset => asset.managed.protocolAssetId !== excludedProtocolAssetId)
      .map(asset => {
        const { id, reference } = asset.asset.asset
        const { symbol, name, iconUrl, decimals } = asset.asset.metadata
        const searchTerms = nearConfidentialHoldingSearchTerms(id)
        return {
          kind: 'confidential' as const,
          key: id,
          assetId: id,
          contractAddress: reference,
          symbol,
          name,
          ...(searchTerms.length > 0 ? { searchTerms } : {}),
          iconUrl,
          decimals,
          ...shieldSwapPickerChain(asset),
          availableRaw: balances ? shieldFundingAvailableRaw(asset, balances) : undefined,
          displayBalance: balances ? undefined : '—',
          priceUsd: findAssetPrice(prices, id)?.priceUsd
        }
      })
  ]
}

export function shieldSwapFormBalance(
  asset: ShieldFundingAsset | null,
  balances: readonly Readonly<{ tokenId: string; available: string }>[] | null
): string | null {
  return asset && balances
    ? formatBaseUnitDecimalAmount(
        shieldFundingAvailableRaw(asset, balances),
        asset.asset.metadata.decimals
      )
    : null
}

function getShieldSwapAmountIssue(
  amount: string,
  asset: ShieldFundingAsset | null,
  balances: readonly Readonly<{ tokenId: string; available: string }>[] | null
): 'non-positive' | 'balance-unavailable' | 'insufficient' | 'invalid' | null {
  if (!amount || !asset) return null
  try {
    const raw = BigInt(parseDisplayUnitAmount(amount, asset.asset.metadata.decimals))
    if (raw <= 0n) return 'non-positive'
    if (!balances) return 'balance-unavailable'
    if (raw > BigInt(shieldFundingAvailableRaw(asset, balances))) {
      return 'insufficient'
    }
    return null
  } catch {
    return 'invalid'
  }
}

export function shieldSwapFormAmountError(
  amount: string,
  asset: ShieldFundingAsset | null,
  balances: readonly Readonly<{ tokenId: string; available: string }>[] | null,
  t: Translator
): string | null {
  switch (getShieldSwapAmountIssue(amount, asset, balances)) {
    case 'non-positive':
      return t('swap.positiveAmount')
    case 'balance-unavailable':
      return t('swap.refreshShield')
    case 'insufficient': {
      const symbol = formatShieldSymbol(asset?.asset.metadata.symbol)
      return symbol ? t('swap.insufficientAsset', { symbol }) : t('swap.insufficient')
    }
    case 'invalid':
      return t('swap.invalidAmount')
    default:
      return null
  }
}

export function buildShieldSwapRequest(
  input: Readonly<{
    network: Network
    keyDomainId: string
    accountId: string
    from: ShieldFundingAsset
    to: ShieldFundingAsset
    amount: string
    balances: readonly Readonly<{ tokenId: string; available: string }>[] | null
    slippageBps: number
    nativeZecRecipient?: string
    nativeZecFundingSource?: FundingSource
  }>,
  preview = false
): PrepareConfidentialFundingRequest {
  const { nativeZecRecipient } = input
  const nativeZecSwap = nativeZecRecipient !== undefined
  const sameAsset = input.from.managed.protocolAssetId === input.to.managed.protocolAssetId
  const nativeZecMove =
    sameAsset &&
    input.nativeZecFundingSource === 'shielded' &&
    canMoveShieldSwapZecToUnifiedAddress(input.from, nativeZecRecipient, input.network)
  const amountIssue = getShieldSwapAmountIssue(input.amount, input.from, input.balances)
  if (
    (sameAsset && !nativeZecMove) ||
    (nativeZecSwap && !isConfidentialZecAsset(input.to, input.network)) ||
    (amountIssue &&
      !(preview && (amountIssue === 'insufficient' || amountIssue === 'balance-unavailable'))) ||
    !Number.isSafeInteger(input.slippageBps) ||
    input.slippageBps < 0 ||
    input.slippageBps > 10_000
  )
    throw new Error('Shield swap is unavailable')
  const amountRaw = parseDisplayUnitAmount(input.amount, input.from.asset.metadata.decimals)
  if (nativeZecMove && nativeZecRecipient !== undefined) {
    return Object.freeze({
      ...buildExternalShieldWithdrawRequest({
        network: input.network,
        keyDomainId: input.keyDomainId,
        accountId: input.accountId,
        amountRaw,
        recipient: nativeZecRecipient,
        source: input.from,
        destination: input.to,
        slippageBps: input.slippageBps
      }),
      purpose: 'same-asset-zec-swap' as const
    })
  }
  if (
    nativeZecSwap &&
    !isShieldSwapNativeZecRecipient(nativeZecRecipient, input.network, input.nativeZecFundingSource)
  )
    throw new Error('Shield swap recipient is invalid')
  const source = Object.freeze({
    chainId: input.from.managed.chainId,
    chainName: input.from.managed.blockchain,
    assetId: input.from.managed.assetId,
    protocolAssetId: input.from.managed.protocolAssetId,
    amountRaw
  })
  const destination = Object.freeze({
    chainId: input.to.managed.chainId,
    chainName: input.to.managed.blockchain,
    assetId: input.to.managed.assetId,
    protocolAssetId: input.to.managed.protocolAssetId
  })
  return Object.freeze({
    network: input.network,
    keyDomainId: input.keyDomainId,
    accountId: input.accountId,
    ...(nativeZecSwap ? { purpose: 'native-zec-swap' as const } : {}),
    operation: nativeZecSwap ? 'withdraw' : 'swap',
    sourceDomain: 'shield',
    destinationDomain: nativeZecSwap ? 'public' : 'shield',
    source,
    destination,
    slippageBps: input.slippageBps,
    ...(nativeZecSwap ? { externalRecipient: nativeZecRecipient } : {})
  })
}

export function buildShieldSwapPreviewRequest(
  input: Parameters<typeof buildShieldSwapRequest>[0]
): PrepareConfidentialFundingRequest {
  return buildShieldSwapRequest(input, true)
}

export function matchesShieldSwapReview(
  review: ConfidentialFundingReview,
  request: PrepareConfidentialFundingRequest
): boolean {
  if (request.purpose === 'same-asset-zec-swap') {
    return (
      review.purpose === request.purpose &&
      review.externalRecipient === request.externalRecipient &&
      review.destinationAddress === request.externalRecipient &&
      matchesExternalShieldWithdrawReview(review, request)
    )
  }
  const nativeZecSwap = request.purpose === 'native-zec-swap'
  return (
    review.operation === (nativeZecSwap ? 'withdraw' : 'swap') &&
    review.sourceDomain === 'shield' &&
    review.destinationDomain === (nativeZecSwap ? 'public' : 'shield') &&
    review.purpose === request.purpose &&
    review.network === request.network &&
    review.keyDomainId === request.keyDomainId &&
    review.accountId === request.accountId &&
    review.sourceAmountRaw === request.source.amountRaw &&
    review.slippageBps === request.slippageBps &&
    review.withdrawCount === 1 &&
    !review.requiresDeposit &&
    (nativeZecSwap
      ? review.externalRecipient === request.externalRecipient &&
        review.destinationAddress === request.externalRecipient
      : review.sourceAddress.toLowerCase() === review.destinationAddress.toLowerCase())
  )
}

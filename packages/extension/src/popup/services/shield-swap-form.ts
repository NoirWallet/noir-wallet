import { findAssetPrice, type AssetPriceReadModel } from '@/core/prices'
import { getZcashChainId } from '@/core/chains/registry'
import type { FundingSource, Network } from '@/types'
import type { FundingSourceOption } from '@/core/wallet/funding-source'
import { ZEC_ZCASH_ASSET } from '@/config/intents'
import { ZEC_DECIMALS } from '@/config/wallet'
import { parseZcashAddress } from '@/core/address-book/address-book'
import { hasTransparentIncludingUnifiedEncoding } from '@/core/zcash/address'
import type { ConfidentialFundingReview } from '@/core/services/confidential-funding'
import Big from '@/lib/big'
import { resolveChainIconAlias } from '@/lib/chain-icon'
import { formatSymbol } from '@/lib/format'
import type { Translator } from '@/i18n/translator'
import {
  formatBaseUnitDecimalAmount,
  formatTokenQuantity,
  parseDisplayUnitAmount
} from '@/lib/number-format'
import type { PrepareConfidentialFundingRequest } from './confidential-funding-client'
import type { NativeZecSwapRow } from './shield-swap-zec-sources'
import { sortTokenPickerRows } from './token-selector-visibility'
import {
  buildExternalShieldWithdrawRequest,
  getZcashTokenPickerChain,
  matchesExternalShieldWithdrawReview,
  shieldFundingAvailableRaw,
  shieldTokenPickerBalance,
  type ShieldFundingAsset,
  type ShieldTokenPickerItem
} from './shield-transfer'

export const nativeZecDestinationKey = (source: FundingSource) => `native-zec-destination:${source}`

export function shieldSwapPickerChain(asset: ShieldFundingAsset) {
  const chain = asset.chain.chain
  return {
    chainId: chain.id,
    chainName: chain.displayName,
    badgeBlockchain: resolveChainIconAlias(chain.family, chain.displayName, chain.id),
    sourceLabel: asset.managed.protocolAssetId === ZEC_ZCASH_ASSET ? 'NEAR Confidential' : undefined
  }
}

export function sortShieldSwapPickerRows<Row extends ShieldTokenPickerItem>(
  rows: readonly Row[]
): readonly Row[] {
  return sortTokenPickerRows(rows, shieldTokenPickerBalance, 'all')
}

function isNativeZecAsset(asset: ShieldFundingAsset, network: Network): boolean {
  const chainId = getZcashChainId(network)
  const assetId = `${chainId}/slip44:133`
  return (
    asset.chain.chain.id === chainId &&
    asset.asset.asset.id === assetId &&
    asset.managed.chainId === chainId &&
    asset.managed.assetId === assetId &&
    asset.managed.protocolAssetId === ZEC_ZCASH_ASSET
  )
}

function canMoveShieldSwapZecToUnifiedAddress(
  source: ShieldFundingAsset | null,
  address: string | undefined,
  network: Network
): boolean {
  if (!source || !address || !isNativeZecAsset(source, network)) return false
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
        return {
          kind: 'confidential' as const,
          key: id,
          assetId: id,
          contractAddress: reference,
          symbol,
          name,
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

export function formatShieldSwapPreviewRate(
  amount: string,
  amountOutRaw: string,
  outputDecimals: number
): string {
  const output = formatBaseUnitDecimalAmount(amountOutRaw, outputDecimals)
  return formatTokenQuantity(new Big(output).div(amount).toString())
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
      const symbol = formatSymbol(asset?.asset.metadata.symbol)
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
    (nativeZecSwap && !isNativeZecAsset(input.to, input.network)) ||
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

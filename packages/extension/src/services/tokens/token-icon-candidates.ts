import type { SwapToken } from '@/core/chains/swap-token-catalog'
import {
  NEAR_MAINNET_NATIVE_ASSET_ID,
  NEAR_MAINNET_WRAPPED_ASSET_ID,
  NEAR_WRAPPED_PROTOCOL_ASSET_ID
} from '@/core/chains/near/near-portfolio-assets'
import { ASSET_PRICE_SOURCE_ASSETS, MARKET_ASSETS } from '@/config/asset-market-assets'
import {
  findBundledWalletMarketAssetId,
  isBundledWalletAsset
} from '@/core/prices/bundled-market-assets'

interface TokenIconCandidateInput {
  readonly token?: Partial<Pick<SwapToken, 'blockchain'>> &
    Pick<SwapToken, 'contractAddress' | 'icon' | 'coingeckoIcon'> & {
      readonly isNative?: boolean
    }
  readonly icon?: string
  readonly assetId?: string
  readonly symbol?: string
  readonly blockchain?: string
  readonly nativeChain?: string
  readonly bundledIcon?: string
  readonly contractIcon?: string
  /** Cross-chain receive shows the wrap receipt as native NEAR. */
  readonly nativeReceipt?: boolean
}

/** Rhea catalog logo for wrap.near. Confirmed as the white mark, not the green NEAR coin. */
const WNEAR_CATALOG_ICON =
  'https://ref-new-1.s3.amazonaws.com/token/7ed44e2efd01104e008d40a3a2269240.jpg'
const GREEN_NEAR_PROVIDER_PATH = '/token/30c6d25381569047197b438656d22c7b.jpg'

const customTokenIcons: Readonly<Record<string, string>> = Object.freeze({
  [MARKET_ASSETS.eth]: 'https://assets.zknoir.com/chain/ethereum.svg'
})

export function formatTokenIcon({
  assetId,
  token,
  symbol,
  icon
}: Pick<TokenIconCandidateInput, 'assetId' | 'token' | 'symbol' | 'icon'>): string | undefined {
  const marketAsset = isBundledEthIconIdentity(assetId, token, symbol)
    ? MARKET_ASSETS.eth
    : assetId
      ? findBundledWalletMarketAssetId(assetId)
      : null
  return (marketAsset ? customTokenIcons[marketAsset] : undefined) ?? icon
}

const nativeAssetIconUrls: Readonly<Record<string, string>> = Object.freeze({
  [MARKET_ASSETS.bnb]:
    'https://coin-images.coingecko.com/coins/images/825/large/bnb-icon2_2x.png?1696501970',
  [MARKET_ASSETS.pol]:
    'https://coin-images.coingecko.com/coins/images/32440/large/pol.png?1759114181',
  [MARKET_ASSETS.avax]:
    'https://coin-images.coingecko.com/coins/images/12559/large/Avalanche_Circle_RedWhite_Trans.png?1696512369',
  [MARKET_ASSETS.mon]:
    'https://coin-images.coingecko.com/coins/images/38927/large/mon.png?1766029057',
  [MARKET_ASSETS.xdai]:
    'https://coin-images.coingecko.com/coins/images/11062/large/Identity-Primary-DarkBG.png?1696511004',
  [MARKET_ASSETS.xpl]:
    'https://coin-images.coingecko.com/coins/images/66489/large/Plasma-symbol-green-1.png?1755142558',
  [MARKET_ASSETS.okb]:
    'https://coin-images.coingecko.com/coins/images/4463/large/WeChat_Image_20220118095654.png?1696505053',
  [MARKET_ASSETS.bera]:
    'https://coin-images.coingecko.com/coins/images/25235/large/BERA.png?1738822008',
  [MARKET_ASSETS.btc]:
    'https://coin-images.coingecko.com/coins/images/1/large/bitcoin.png?1696501400',
  [MARKET_ASSETS.sol]:
    'https://coin-images.coingecko.com/coins/images/4128/large/solana.png?1718769756',
  [MARKET_ASSETS.near]:
    'https://coin-images.coingecko.com/coins/images/10365/large/near.jpg?1696510367'
})

/** Native NEAR and Intents wrap.near share one icon. On-chain wNEAR does not. */
function isCanonicalNearTokenAsset(assetId: string | undefined): boolean {
  return assetId === NEAR_MAINNET_NATIVE_ASSET_ID || assetId === NEAR_WRAPPED_PROTOCOL_ASSET_ID
}

const BNB_NEAR_CONTRACT = '0x1fa4a73a3f0133f0025378af00236f3abdee5d63'
const BNB_NEAR_ASSET_ID = `eip155:56/erc20:${BNB_NEAR_CONTRACT}`
const BNB_NEAR_PROTOCOL_ASSET_ID = `nep141:bnb-${BNB_NEAR_CONTRACT}.omdep.near`

function isBnbNearTokenAsset({
  assetId,
  token,
  blockchain
}: {
  readonly assetId?: string
  readonly token?: { readonly contractAddress?: string | null; readonly blockchain?: string }
  readonly blockchain?: string
}): boolean {
  const normalizedAssetId = assetId?.toLowerCase()
  if (normalizedAssetId === BNB_NEAR_ASSET_ID || normalizedAssetId === BNB_NEAR_PROTOCOL_ASSET_ID) {
    return true
  }
  if (token?.contractAddress?.toLowerCase() !== BNB_NEAR_CONTRACT) return false
  const chain = (token.blockchain ?? blockchain)?.trim().toLowerCase()
  return chain === 'bsc' || chain === 'bnb' || chain === 'eip155:56'
}

function iconPathname(value: string): string | null {
  try {
    return new URL(value).pathname
  } catch {
    return null
  }
}

function isGreenNearIcon(value: string | undefined): boolean {
  if (!value) return false
  const path = iconPathname(value)
  const green = iconPathname(nativeAssetIconUrls[MARKET_ASSETS.near] ?? '')
  return path !== null && (path === green || path === GREEN_NEAR_PROVIDER_PATH)
}

function isOnChainWrappedNear(input: {
  readonly token?: { readonly contractAddress?: string | null; readonly isNative?: boolean }
  readonly assetId?: string
  readonly nativeReceipt?: boolean
}): boolean {
  if (input.nativeReceipt) return false
  if (input.assetId === NEAR_MAINNET_NATIVE_ASSET_ID) return false
  if (input.token?.isNative === true && input.token.contractAddress == null) return false
  if (input.token?.contractAddress === 'wrap.near') return true
  return input.assetId === NEAR_MAINNET_WRAPPED_ASSET_ID
}

function getBundledNativeIconFallback(
  assetId: string | undefined,
  token?: Pick<SwapToken, 'contractAddress'>
): string | undefined {
  if (!assetId || (token !== undefined && token.contractAddress != null)) return undefined
  if (!(isBundledWalletAsset(assetId) && assetId.includes('/slip44:')) && !token) {
    return undefined
  }
  const marketAsset = findBundledWalletMarketAssetId(assetId)
  return marketAsset ? nativeAssetIconUrls[marketAsset] : undefined
}

export function isBundledEthIconIdentity(
  assetId: string | undefined,
  token?: Pick<SwapToken, 'contractAddress'>,
  symbol?: string
): boolean {
  if (!assetId) return false
  if (/^eip155:[1-9][0-9]*\/slip44:60$/.test(assetId)) {
    return (
      (token === undefined || token.contractAddress == null) &&
      (findBundledWalletMarketAssetId(assetId) === MARKET_ASSETS.eth ||
        symbol?.toUpperCase() === 'ETH')
    )
  }
  return (
    findBundledWalletMarketAssetId(assetId) === MARKET_ASSETS.eth &&
    token?.contractAddress == null &&
    token !== undefined
  )
}

function isCoinGeckoIconUrl(value: string | undefined): boolean {
  if (!value) return false
  try {
    return new URL(value).hostname === 'coin-images.coingecko.com'
  } catch {
    return false
  }
}

function isPublicIpfsIconUrl(value: string | undefined): boolean {
  if (!value) return false
  try {
    const url = new URL(value)
    return (
      url.protocol === 'ipfs:' ||
      url.pathname.toLowerCase().includes('/ipfs/') ||
      url.hostname === 'ipfs.io' ||
      url.hostname.startsWith('ipfs.') ||
      url.hostname.includes('.ipfs.') ||
      url.hostname === 'cloudflare-ipfs.com' ||
      url.hostname === 'dweb.link' ||
      url.hostname === 'gateway.pinata.cloud' ||
      url.hostname === 'nftstorage.link'
    )
  } catch {
    return false
  }
}

function isRetiredIconSource(value: string, depth = 0): boolean {
  if (depth > 3) return true
  try {
    const url = new URL(value)
    const host = url.hostname.toLowerCase()
    if (host === 'trustwallet.com' || host.endsWith('.trustwallet.com')) return true
    if (
      ['github.com', 'raw.githubusercontent.com', 'cdn.jsdelivr.net'].includes(host) &&
      /(?:^|\/)trustwallet\/assets(?:@|\/|$)/i.test(url.pathname)
    )
      return true
    // Previously cached history icons can wrap the original URL in our proxy.
    const source = url.searchParams.get('source')
    return source ? isRetiredIconSource(source, depth + 1) : false
  } catch {
    return false
  }
}

function isOnlineIconUrl(value: string): boolean {
  try {
    return new URL(value).protocol === 'https:'
  } catch {
    return false
  }
}

export function getTokenIconCandidates({
  token,
  icon,
  assetId,
  symbol,
  blockchain,
  bundledIcon,
  contractIcon,
  nativeReceipt
}: TokenIconCandidateInput): readonly string[] {
  const onChainWrappedNear = isOnChainWrappedNear({ token, assetId, nativeReceipt })
  const providerIcon = isPublicIpfsIconUrl(token?.icon ?? undefined) ? undefined : token?.icon
  const metadataIcon = isCoinGeckoIconUrl(icon) || isPublicIpfsIconUrl(icon) ? undefined : icon
  const coinGeckoIcon = isCoinGeckoIconUrl(icon) ? icon : token?.coingeckoIcon
  const nativeIcon = getBundledNativeIconFallback(assetId, token)
  const preferredNativeIcon =
    assetId && findBundledWalletMarketAssetId(assetId) === MARKET_ASSETS.avax
      ? nativeIcon
      : !onChainWrappedNear &&
          (isCanonicalNearTokenAsset(assetId) ||
            isBnbNearTokenAsset({ assetId, token, blockchain }))
        ? nativeAssetIconUrls[MARKET_ASSETS.near]
        : undefined
  const candidates = [
    formatTokenIcon({ assetId, token, symbol }),
    bundledIcon,
    preferredNativeIcon,
    providerIcon,
    metadataIcon,
    coinGeckoIcon,
    isCoinGeckoIconUrl(contractIcon) ? contractIcon : undefined,
    nativeIcon,
    assetId === ASSET_PRICE_SOURCE_ASSETS.usdt
      ? 'https://coin-images.coingecko.com/coins/images/325/large/Tether.png'
      : undefined
  ]
  const unique = candidates.filter(
    (candidate, index): candidate is string =>
      typeof candidate === 'string' &&
      candidate.length > 0 &&
      isOnlineIconUrl(candidate) &&
      !isRetiredIconSource(candidate) &&
      candidates.indexOf(candidate) === index
  )
  if (!onChainWrappedNear) return Object.freeze(unique)
  const ownIcon = [token?.icon, icon].find(
    (value): value is string =>
      typeof value === 'string' && value.length > 0 && !isGreenNearIcon(value)
  )
  const chosen =
    ownIcon && isOnlineIconUrl(ownIcon) && !isRetiredIconSource(ownIcon)
      ? ownIcon
      : WNEAR_CATALOG_ICON
  return Object.freeze([
    chosen,
    ...unique.filter(candidate => candidate !== chosen && !isGreenNearIcon(candidate))
  ])
}

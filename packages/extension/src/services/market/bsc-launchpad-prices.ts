import {
  FLAP_GRADUATED,
  FLAP_TOKEN_QUERY,
  FOUR_MEME_BSC,
  FOUR_MEME_TOKEN_QUERY
} from '@noir-wallet/bsc-trade'
import { decodeFunctionResult, encodeFunctionData, formatEther, parseAbi, zeroAddress } from 'viem'
import type { TrustedDexScreenerPool } from '@/config/asset-market-sources'
import { getActiveChainEndpointSettings } from '@/infrastructure/chains/active-chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import {
  ASSET_PRICE_QUOTE_SOURCES,
  normalizeUsdPrice,
  type AssetPriceQuote
} from '@/core/prices/asset-price'
import { createConfiguredEvmRpcClient, type EvmContractRpc } from '@/infrastructure/chains/evm'
import { readEvmMulticall } from '@/infrastructure/chains/evm/evm-portfolio-batch'
import Big from '@/lib/big'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { pancakeSwapKey } from '@/core/prices/batch-price-identity'
import type { LaunchpadToken } from '@/services/tokens/pancakeswap'
import { MAXIMUM_TRUSTED_PAIR_COUNT, readDexScreenerPools } from '@/services/market/dex-screener'
import { readFourMemePrices } from '@/services/market/four-meme'
import { readPancakeSwapPrices } from '@/services/market/pancakeswap'

const abi = parseAbi([FLAP_TOKEN_QUERY, FOUR_MEME_TOKEN_QUERY])
const verifiedPools = new WeakMap<
  LaunchpadToken,
  { rpcUrl: string; pool: TrustedDexScreenerPool }
>()

interface CurvePrice {
  assetId: string
  source: AssetPriceQuote['source']
  quoteId: string
  price: string
}

function quoteAssetId(address: string) {
  return address === zeroAddress
    ? 'eip155:56/slip44:714'
    : `eip155:56/erc20:${address.toLowerCase()}`
}

function marketQuote(
  assetId: string,
  source: AssetPriceQuote['source'],
  priceUsd: string,
  fetchedAt: number
): AssetPriceQuote {
  return Object.freeze({
    assetId,
    source,
    priceUsd,
    sourceUpdatedAt: fetchedAt,
    fetchedAt,
    freshness: 'fresh'
  })
}

async function convertCurvePrices(curves: CurvePrice[], known: readonly AssetPriceQuote[]) {
  if (!curves.length) return []
  const rates = new Map(known.map(quote => [quote.assetId, quote.priceUsd]))
  const requests = new Map<string, string>()
  for (const { quoteId } of curves) {
    const key = pancakeSwapKey(quoteId)
    if (key && !rates.has(quoteId)) requests.set(key, quoteId)
  }
  for (const quote of await readPancakeSwapPrices(requests))
    rates.set(quote.assetId, quote.priceUsd)
  const fetchedAt = Date.now()
  const quotes: AssetPriceQuote[] = []
  for (const { assetId, source, quoteId, price } of curves) {
    const rate = rates.get(quoteId)
    if (!rate) continue
    const priceUsd = normalizeUsdPrice(
      new Big(price).times(rate).round(18, Big.roundDown).toFixed()
    )
    if (priceUsd) quotes.push(marketQuote(assetId, source, priceUsd, fetchedAt))
  }
  return quotes
}

async function readStates(
  rpc: EvmContractRpc,
  rpcUrl: string,
  tokens: LaunchpadToken[],
  curvePrices: ReadonlyMap<string, string> | undefined,
  signal: AbortSignal
) {
  const calls = tokens.flatMap(token => {
    const args = [token.address] as const
    const batch = []
    if (token.platform !== 'four-meme')
      batch.push({
        token,
        target: FOUR_MEME_BSC.flapPortal,
        allowFailure: true,
        callData: encodeFunctionData({ abi, functionName: 'getTokenV8Safe', args })
      })
    if (token.platform !== 'flap')
      batch.push({
        token,
        target: FOUR_MEME_BSC.helper3,
        allowFailure: true,
        callData: encodeFunctionData({ abi, functionName: 'getTokenInfo', args })
      })
    return batch
  })
  const results = await readEvmMulticall(rpc, calls, signal)
  const curves: CurvePrice[] = []
  const graduated: LaunchpadToken[] = []
  results.forEach(({ success, returnData }, index) => {
    if (!success) return
    const { token, target } = calls[index]
    const { assetId } = token
    try {
      if (target === FOUR_MEME_BSC.helper3) {
        const info = decodeFunctionResult({ abi, functionName: 'getTokenInfo', data: returnData })
        const [version, manager, quote, lastPrice] = info
        if (!version || manager === zeroAddress) return
        if (info[11]) {
          if (!token.platform) graduated.push(token)
        } else {
          const price = lastPrice > 0n ? formatEther(lastPrice) : curvePrices?.get(assetId)
          if (!price) return
          curves.push({
            assetId,
            source: ASSET_PRICE_QUOTE_SOURCES.fourMeme,
            quoteId: quoteAssetId(quote),
            price
          })
        }
        return
      }
      const state = decodeFunctionResult({ abi, functionName: 'getTokenV8Safe', data: returnData })
      if (state.status !== FLAP_GRADUATED) {
        if (state.price > 0n)
          curves.push({
            assetId,
            source: ASSET_PRICE_QUOTE_SOURCES.flapPortal,
            quoteId: quoteAssetId(state.quoteTokenAddress),
            price: formatEther(state.price)
          })
        return
      }
      if (state.pool === zeroAddress) return
      const pairAddress = state.pool.toLowerCase()
      if (token.destinationPool && token.destinationPool !== pairAddress) return
      verifiedPools.set(token, {
        rpcUrl,
        pool: {
          chainId: 'bsc',
          dexId: 'pancakeswap',
          pairAddress,
          baseTokenAddress: token.address,
          quoteTokenAddress:
            state.quoteTokenAddress === zeroAddress ? FOUR_MEME_BSC.wbnb : state.quoteTokenAddress,
          minimumLiquidityUsd: 1,
          minimumVolume24hUsd: 1
        }
      })
    } catch {
      return
    }
  })
  return { curves, graduated }
}

async function readPoolPrices(pools: TrustedDexScreenerPool[], signal: AbortSignal) {
  const prices = await readDexScreenerPools(pools, {
    signal,
    timeoutMs: 2_000,
    maxBytes: 128 * 1024
  })
  const fetchedAt = Date.now()
  return prices.flatMap((result, index) => {
    if (result.status !== 'available') return []
    const assetId = `eip155:56/erc20:${pools[index].baseTokenAddress}`
    return [marketQuote(assetId, ASSET_PRICE_QUOTE_SOURCES.flapPool, result.priceUsd, fetchedAt)]
  })
}

export async function readBscLaunchpadPrices(
  tokens: readonly LaunchpadToken[],
  known: readonly AssetPriceQuote[],
  curvePrices?: ReadonlyMap<string, string>
): Promise<AssetPriceQuote[]> {
  if (DEFAULT_NETWORK !== 'mainnet' || !tokens.length) return []
  const signal = AbortSignal.timeout(2_500)
  const network = resolveEvmNetworkCatalog('mainnet', getActiveChainEndpointSettings()).find(
    config => config.chainId === 'eip155:56'
  )
  if (!network) return []
  let rpc: EvmContractRpc | undefined
  const curves: CurvePrice[] = []
  const graduated: LaunchpadToken[] = []
  const poolRequests: Promise<AssetPriceQuote[]>[] = []
  for (
    let offset = 0;
    offset < tokens.length && !signal.aborted;
    offset += MAXIMUM_TRUSTED_PAIR_COUNT
  ) {
    const batch = tokens.slice(offset, offset + MAXIMUM_TRUSTED_PAIR_COUNT)
    const unknown = batch.filter(token => verifiedPools.get(token)?.rpcUrl !== network.rpcUrl)
    if (unknown.length) {
      rpc ??= createConfiguredEvmRpcClient('mainnet', network)
      const states = await readStates(rpc, network.rpcUrl, unknown, curvePrices, signal).catch(
        () => null
      )
      if (states) {
        curves.push(...states.curves)
        graduated.push(...states.graduated)
      }
    }
    const pools = batch.flatMap(token => {
      const cached = verifiedPools.get(token)
      return cached?.rpcUrl === network.rpcUrl ? [cached.pool] : []
    })
    if (pools.length) poolRequests.push(readPoolPrices(pools, signal).catch(() => []))
  }
  return (
    await Promise.all([
      ...poolRequests,
      convertCurvePrices(curves, known),
      readFourMemePrices(graduated).then(result => result.quotes)
    ])
  ).flat()
}

import { type AssetPriceQuote } from '@/core/prices/asset-price'
import { readBscLaunchpadPrices } from './bsc-launchpad-prices'
import { readFourMemePrices } from './four-meme'
import { readPancakeSwapPrices } from './pancakeswap'
import { readRheaBatchPrices } from './rhea-batch-prices'
import { resolveBscLaunchpads } from '@/services/tokens/pancakeswap'

import { pancakeSwapKey } from '@/core/prices/batch-price-identity'

export async function readBatchPrices(
  assetIds: readonly string[]
): Promise<readonly AssetPriceQuote[]> {
  const pancake = new Map<string, string>()
  const other = []
  for (const assetId of assetIds) {
    const key = pancakeSwapKey(assetId)
    if (key) pancake.set(key, assetId.toLowerCase())
    else other.push(assetId)
  }
  const [prices, remaining] = await Promise.all([
    readPancakeSwapPrices(pancake),
    readRheaBatchPrices(other)
  ])
  const quotes = [...prices, ...remaining]
  const missing = new Set(pancake.values())
  for (const quote of prices) missing.delete(quote.assetId)
  if (!missing.size) return Object.freeze(quotes)
  function collect(results: readonly AssetPriceQuote[]) {
    for (const quote of results) {
      if (missing.delete(quote.assetId)) quotes.push(quote)
    }
  }
  const routes = await resolveBscLaunchpads([...missing])
  const [four, flap, fallback] = await Promise.all([
    readFourMemePrices(routes.fourMeme),
    readBscLaunchpadPrices(routes.flap, quotes).catch(() => []),
    readRheaBatchPrices(routes.other)
  ])
  collect([...four.quotes, ...flap, ...fallback])
  const unresolved = [...routes.fourMeme, ...routes.unclassified].filter(token =>
    missing.has(token.assetId)
  )
  if (unresolved.length)
    collect(await readBscLaunchpadPrices(unresolved, quotes, four.curvePrices).catch(() => []))
  for (const id of routes.other) missing.delete(id)
  if (missing.size) collect(await readRheaBatchPrices([...missing]))
  return Object.freeze(quotes)
}

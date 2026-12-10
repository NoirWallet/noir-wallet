import { createMarketAssetId, type MarketAssetId } from '@/core/prices/market-asset'

export const MARKET_ASSETS = Object.freeze({
  zec: createMarketAssetId('zcash'),
  eth: createMarketAssetId('ethereum'),
  usdc: createMarketAssetId('usd-coin'),
  usdt: createMarketAssetId('tether'),
  weth: createMarketAssetId('weth'),
  bnb: createMarketAssetId('bnb'),
  pol: createMarketAssetId('polygon-ecosystem-token'),
  avax: createMarketAssetId('avalanche'),
  mon: createMarketAssetId('monad'),
  xdai: createMarketAssetId('xdai'),
  xpl: createMarketAssetId('plasma'),
  okb: createMarketAssetId('okb'),
  bera: createMarketAssetId('berachain-bera'),
  btc: createMarketAssetId('bitcoin'),
  sol: createMarketAssetId('solana'),
  near: createMarketAssetId('near')
})

export const EVM_NATIVE_MARKET_ASSET_BY_CHAIN_ID: Readonly<Record<string, MarketAssetId>> =
  Object.freeze({
    'eip155:1': MARKET_ASSETS.eth,
    'eip155:10': MARKET_ASSETS.eth,
    'eip155:56': MARKET_ASSETS.bnb,
    'eip155:97': MARKET_ASSETS.bnb,
    'eip155:137': MARKET_ASSETS.pol,
    'eip155:143': MARKET_ASSETS.mon,
    'eip155:196': MARKET_ASSETS.okb,
    'eip155:100': MARKET_ASSETS.xdai,
    'eip155:8453': MARKET_ASSETS.eth,
    'eip155:9745': MARKET_ASSETS.xpl,
    'eip155:43113': MARKET_ASSETS.avax,
    'eip155:43114': MARKET_ASSETS.avax,
    'eip155:80094': MARKET_ASSETS.bera,
    'eip155:80002': MARKET_ASSETS.pol,
    'eip155:84532': MARKET_ASSETS.eth,
    'eip155:42161': MARKET_ASSETS.eth,
    'eip155:421614': MARKET_ASSETS.eth,
    'eip155:11155111': MARKET_ASSETS.eth,
    'eip155:11155420': MARKET_ASSETS.eth
  })

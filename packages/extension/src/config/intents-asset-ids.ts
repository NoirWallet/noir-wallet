import type { AssetRegistry } from '@/core/chains/registry/asset-registry'
import {
  getBitcoinChainId,
  getZcashChainId
} from '@/core/chains/registry/product-chain-definitions'
import type { Network } from '@/types'
import { getEvmNetworkConfigs } from './networks'

export const INTENTS_ASSET_IDS = Object.freeze({
  zec: 'nep141:zec.omft.near',
  eth: 'nep141:eth.omft.near',
  usdc: 'nep141:eth-0xa0b86991c6218b36c1d19d4a2e9eb0ce3606eb48.omft.near',
  usdt: 'nep141:eth-0xdac17f958d2ee523a2206206994597c13d831ec7.omft.near',
  weth: 'nep141:eth-0xc02aaa39b223fe8d0a0e5c4f27ead9083c756cc2.omft.near',
  bnb: 'nep141:bnb.omdep.near',
  pol: 'nep141:pol.omdep.near',
  avax: 'nep141:avax.omdep.near',
  mon: 'nep245:v2_1.omni.hot.tg:143_11111111111111111111',
  xdai: 'nep141:gnosis.omft.near',
  xpl: 'nep141:plasma.omft.near',
  okb: 'nep245:v2_1.omni.hot.tg:196_11111111111111111111',
  bera: 'nep141:bera.omft.near',
  btc: 'nep141:btc.omft.near',
  sol: 'nep141:sol.omft.near',
  near: 'nep141:wrap.near'
})

const EVM_NATIVE_PROTOCOL_ASSET_BY_CHAIN_ID: Readonly<Record<string, string>> = Object.freeze({
  'eip155:1': INTENTS_ASSET_IDS.eth,
  'eip155:10': 'nep245:v2_1.omni.hot.tg:10_11111111111111111111',
  'eip155:56': INTENTS_ASSET_IDS.bnb,
  'eip155:137': INTENTS_ASSET_IDS.pol,
  'eip155:143': INTENTS_ASSET_IDS.mon,
  'eip155:196': INTENTS_ASSET_IDS.okb,
  'eip155:100': INTENTS_ASSET_IDS.xdai,
  'eip155:8453': 'nep141:base.omft.near',
  'eip155:9745': INTENTS_ASSET_IDS.xpl,
  'eip155:42161': 'nep141:arb.omft.near',
  'eip155:43114': INTENTS_ASSET_IDS.avax,
  'eip155:80094': INTENTS_ASSET_IDS.bera
})

export function getEvmNativeProtocolAssetId(chainId: string): string | null {
  return EVM_NATIVE_PROTOCOL_ASSET_BY_CHAIN_ID[chainId] ?? null
}

export const EVM_USDC_PROTOCOL_ASSET_BY_CHAIN_ID: Readonly<Record<string, string>> = Object.freeze({
  'eip155:1': INTENTS_ASSET_IDS.usdc,
  'eip155:10': 'nep245:v2_1.omni.hot.tg:10_A2ewyUyDp6qsue1jqZsGypkCxRJ',
  'eip155:56': 'nep141:bnb-0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d.omdep.near',
  'eip155:137': 'nep141:pol-0x3c499c542cef5e3811e1192ce70d8cc03d5c3359.omdep.near',
  'eip155:8453': 'nep141:base-0x833589fcd6edb6e08f4c7c32d4f71b54bda02913.omft.near',
  'eip155:42161': 'nep141:arb-0xaf88d065e77c8cc2239327c5edb3a432268e5831.omft.near',
  'eip155:43114': 'nep141:avax-0xb97ef9ef8734c71904d8002f8b6bc66dd9c48a6e.omdep.near'
})

export interface IntentsProtocolAssetMapping {
  readonly assetId: string
  readonly protocolAssetId: string
}

export function getIntentsProtocolAssetMappings(
  network: Network,
  assets: AssetRegistry
): readonly IntentsProtocolAssetMapping[] {
  if (network !== 'mainnet') return Object.freeze([])
  const zcashChainId = getZcashChainId(network)
  const bitcoinChainId = getBitcoinChainId(network)
  const evmNetworks = getEvmNetworkConfigs(network)

  return Object.freeze(
    assets.list().flatMap(entry => {
      const asset = entry.asset
      const evm = evmNetworks.find(candidate => candidate.chainId === asset.chainId)
      let protocolAssetId: string | null = null
      if (
        asset.chainId === zcashChainId &&
        asset.namespace === 'slip44' &&
        asset.reference === '133'
      ) {
        protocolAssetId = INTENTS_ASSET_IDS.zec
      } else if (
        evm &&
        asset.namespace === 'slip44' &&
        asset.reference === evm.nativeCurrency.slip44Reference
      ) {
        protocolAssetId = getEvmNativeProtocolAssetId(evm.chainId)
      } else if (
        evm &&
        asset.namespace === 'erc20' &&
        (asset.reference === evm.usdcContract?.toLowerCase() ||
          (entry.source === 'bundled' &&
            evm.bundledErc20Assets?.some(
              token => token.symbol === 'USDC' && token.contract.toLowerCase() === asset.reference
            )))
      ) {
        protocolAssetId = EVM_USDC_PROTOCOL_ASSET_BY_CHAIN_ID[evm.chainId] ?? null
      } else if (
        asset.chainId === bitcoinChainId &&
        asset.namespace === 'slip44' &&
        asset.reference === '0'
      ) {
        protocolAssetId = INTENTS_ASSET_IDS.btc
      }
      return protocolAssetId === null ? [] : [Object.freeze({ assetId: asset.id, protocolAssetId })]
    })
  )
}

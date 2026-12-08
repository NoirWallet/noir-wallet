export interface IntentsEvmAsset {
  readonly protocolAssetId: string
  readonly assetId: string
  readonly chainId: string
  readonly contractAddress: `0x${string}`
  readonly blockchain: string
  readonly symbol: string
  readonly decimals: number
  readonly iconUrl?: string
}

export interface ManagedProtocolAsset {
  readonly protocolAssetId: string
  readonly assetId: string
  readonly chainId: string
  readonly namespace: string
  readonly reference: string
  readonly blockchain: string
  readonly symbol: string
  readonly decimals: number
  readonly iconUrl?: string
  readonly management: 'evm' | 'protocol'
}

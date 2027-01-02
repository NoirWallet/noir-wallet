export interface PagePaymentAsset {
  readonly chainId: string
  readonly chainName: string
  readonly iconChain: string
  // null is the chain's native coin.
  readonly tokenContract: string | null
  readonly assetId: string
  readonly symbol: string
  readonly decimals: number
  readonly iconUrl?: string
}

export interface PagePaymentView {
  readonly origin: string
  readonly host: string
  readonly favicon: string
  readonly assets: readonly PagePaymentAsset[]
  // Null when it is not clear. The amount and asset may be left for the user to fill in.
  readonly found: Readonly<{
    recipient: string
    amount: string | null
    asset: PagePaymentAsset | null
  }> | null
}

export interface PagePaymentRequest {
  readonly origin: string
  readonly chainId: string
  readonly tokenContract: string | null
  readonly recipient: string
  readonly amountRaw: string
}

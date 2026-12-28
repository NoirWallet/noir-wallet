export interface TransferIntent {
  readonly assetId: string
  readonly recipient: string
  readonly amountRaw: string
}

export interface TransactionAdapter<Build extends (...input: never[]) => unknown> {
  readonly buildTransaction: Build
  readonly estimateFee: (...input: never[]) => Promise<unknown>
  readonly sendTransaction: (review: Awaited<ReturnType<Build>>) => Promise<unknown>
}

export interface RpcAdapter {
  readonly attest: (input: {
    chainId: string
    rpcUrl: string
    signal?: AbortSignal
  }) => Promise<void>
}

export type TransactionNetworkAdapter<
  BroadcastInput,
  StatusArgs extends readonly unknown[],
  Observation,
  PresenceRpc = never
> = {
  readonly getTransactionStatus: (...args: StatusArgs) => Promise<Observation>
} & ([BroadcastInput] extends [never]
  ? { readonly broadcastTransaction?: never }
  : { readonly broadcastTransaction: (input: BroadcastInput) => Promise<string> }) &
  ([PresenceRpc] extends [never]
    ? object
    : {
        readonly hasTransaction: (
          rpc: PresenceRpc,
          hash: string,
          signal?: AbortSignal
        ) => Promise<boolean>
      })

export interface SignedBase64Transaction<Rpc> {
  readonly rpc: Rpc
  readonly transactionBase64: string
  readonly expectedTransactionHash: string
  readonly signal?: AbortSignal
}

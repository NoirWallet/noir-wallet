import type { AdapterFamily } from './chain-adapter'

export type TransactionNetworkAdapter<
  Family extends AdapterFamily,
  BroadcastInput,
  StatusArgs extends readonly unknown[],
  Observation,
  PresenceRpc = never
> = {
  readonly getTransactionStatus: (...args: StatusArgs) => Promise<Observation>
} & (Family extends 'zcash'
  ? { readonly broadcastTransaction?: never }
  : { readonly broadcastTransaction: (input: BroadcastInput) => Promise<string> }) &
  (Family extends 'evm' | 'bitcoin'
    ? {
        readonly hasTransaction: (
          rpc: PresenceRpc,
          hash: string,
          signal?: AbortSignal
        ) => Promise<boolean>
      }
    : object)

export interface SignedBase64Transaction<Rpc> {
  readonly rpc: Rpc
  readonly transactionBase64: string
  readonly expectedTransactionHash: string
  readonly signal?: AbortSignal
}

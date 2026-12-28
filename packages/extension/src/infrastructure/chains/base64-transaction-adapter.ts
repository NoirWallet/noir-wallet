import type { SignedBase64Transaction } from '@/core/chains/transaction-network-adapter'

interface Base64BroadcastRpc {
  readonly broadcastSignedTransaction: (payload: string, signal?: AbortSignal) => Promise<string>
}

export async function broadcastBase64Transaction(
  input: SignedBase64Transaction<Base64BroadcastRpc>
): Promise<string> {
  const hash = await input.rpc.broadcastSignedTransaction(input.transactionBase64, input.signal)
  if (hash !== input.expectedTransactionHash) {
    throw new Error('RPC returned a different transaction hash')
  }
  return hash
}

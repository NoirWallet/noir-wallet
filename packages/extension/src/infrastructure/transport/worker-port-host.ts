import type {
  TransportFetchRequest,
  TransportFetchResponse,
  TransportRouteCategory,
  TransportRouting,
  TransportWorkerReply,
  TransportWorkerRequest
} from '@/core/transport/protocol'

interface TransportWorkerPortHandlers {
  readRouting(): Promise<TransportRouting>
  fetch(
    request: TransportFetchRequest,
    signal: AbortSignal,
    providerId: string,
    category: TransportRouteCategory
  ): Promise<TransportFetchResponse>
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Private broadcast network failed'
}

export function serveTransportWorkerPort(
  port: MessagePort,
  handlers: TransportWorkerPortHandlers
): () => void {
  const withdrawals = new Map<number, AbortController>()
  let closed = false
  const reply = (message: TransportWorkerReply, transfer: Transferable[] = []) => {
    if (!closed) port.postMessage(message, transfer)
  }
  port.onmessage = (event: MessageEvent<TransportWorkerRequest>) => {
    const message = event.data
    if (message.kind === 'cancel') {
      withdrawals.get(message.id)?.abort()
      return
    }
    const fail = (error: unknown) => {
      reply({ id: message.id, ok: false, error: errorMessage(error) })
    }
    if (message.kind === 'mode') {
      void handlers.readRouting().then(routing => {
        reply({ id: message.id, ok: true, kind: 'mode', routing })
      }, fail)
      return
    }
    const withdrawal = new AbortController()
    withdrawals.set(message.id, withdrawal)
    void handlers
      .fetch(message.request, withdrawal.signal, message.providerId, message.category)
      .then(response => {
        reply({ id: message.id, ok: true, kind: 'fetch', response }, [response.body.buffer])
      }, fail)
      .finally(() => withdrawals.delete(message.id))
  }
  return () => {
    closed = true
    port.onmessage = null
    port.close()
    for (const withdrawal of withdrawals.values()) withdrawal.abort()
    withdrawals.clear()
  }
}

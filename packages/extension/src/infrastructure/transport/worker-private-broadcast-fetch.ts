import { lightwalletdKind, selectTransportProvider } from '@/core/transport/route-policy'
import { PRIVATE_TRANSPORT } from '@/config/private-transport'
import { FetchError } from '@/lib/fetch/errors'
import type { TransportResolver } from './fetch-router'
import {
  TRANSPORT_CATEGORY_GROUPS,
  TRANSPORT_INCOMPLETE_ERROR,
  TRANSPORT_PRIVATE_BROADCAST_PORT_MESSAGE,
  TRANSPORT_UNAVAILABLE_ERROR,
  isTransportRouting,
  type TransportRouteCategory,
  type TransportRouting,
  type TransportWorkerReply,
  type TransportWorkerRequest
} from '@/core/transport/protocol'

function workerFailure(unsent = true) {
  return new TypeError(unsent ? TRANSPORT_UNAVAILABLE_ERROR : TRANSPORT_INCOMPLETE_ERROR, {
    cause: FetchError.transport(unsent ? 'unsent' : 'unknown')
  })
}

interface PrivateBroadcastFetchScope {
  addEventListener(type: 'message', listener: (event: MessageEvent) => void): void
}

interface PrivateBroadcastFetchController {
  resolve: TransportResolver
  usesPrivateBroadcast(): Promise<boolean>
  routing(): Promise<TransportRouting | null>
  duringWalletSync<T>(operation: () => Promise<T>): Promise<T>
  beginSend(): () => void
}

type DistributiveOmit<T, K extends keyof T> = T extends unknown ? Omit<T, K> : never
type TransportWorkerSuccess = Extract<TransportWorkerReply, { ok: true }>
type TransportWorkerQuestion = Exclude<TransportWorkerRequest, { kind: 'cancel' }>

function requestUrl(input: RequestInfo | URL, base: string): URL | null {
  try {
    if (input instanceof Request) return new URL(input.url)
    return new URL(input instanceof URL ? input.href : String(input), base)
  } catch {
    return null
  }
}

export function createTransportPrivateBroadcastFetch(
  scope: PrivateBroadcastFetchScope,
  options: {
    requestTimeoutMs?: number
    modeTimeoutMs?: number
    base: string
  }
): PrivateBroadcastFetchController {
  const pending = new Map<number, (reply?: TransportWorkerReply) => void>()
  let port: MessagePort | null = null
  let nextId = 1
  let walletSyncSteps = 0
  let sends = 0

  const walletSyncDirect = () => walletSyncSteps > 0 && sends === 0

  scope.addEventListener('message', event => {
    if (event.data?.type !== TRANSPORT_PRIVATE_BROADCAST_PORT_MESSAGE) return
    event.stopImmediatePropagation()
    const nextPort = event.ports[0]
    if (!nextPort) return
    for (const cancel of pending.values()) cancel()
    port?.close()
    port = nextPort
    port.onmessage = (message: MessageEvent<TransportWorkerReply>) => {
      pending.get(message.data?.id)?.(message.data)
    }
  })

  function exchange(
    activePort: MessagePort,
    command: DistributiveOmit<TransportWorkerQuestion, 'id'>,
    signal: AbortSignal | null | undefined,
    timeoutMs: number,
    transfer: Transferable[] = []
  ): Promise<TransportWorkerSuccess> {
    return new Promise((resolve, reject) => {
      signal?.throwIfAborted()
      if (activePort !== port) throw new TypeError(TRANSPORT_UNAVAILABLE_ERROR)
      const id = nextId++
      const settle = (reply?: TransportWorkerReply) => {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        pending.delete(id)
        if (reply?.ok === true) {
          resolve(reply)
        } else if (reply) {
          reject(new TypeError(reply.error))
        } else {
          reject(signal?.reason ?? new TypeError(TRANSPORT_INCOMPLETE_ERROR))
          if (command.kind === 'fetch') {
            activePort.postMessage({ id, kind: 'cancel' } satisfies TransportWorkerRequest)
          }
        }
      }
      const onAbort = () => settle()
      const timer = setTimeout(onAbort, timeoutMs)
      signal?.addEventListener('abort', onAbort, { once: true })
      pending.set(id, settle)
      try {
        activePort.postMessage({ ...command, id } satisfies TransportWorkerQuestion, transfer)
      } catch {
        settle({ id, ok: false, error: TRANSPORT_UNAVAILABLE_ERROR })
      }
    })
  }

  const requestTimeoutMs = options.requestTimeoutMs ?? PRIVATE_TRANSPORT.workerRequestTimeoutMs
  const modeTimeoutMs = options.modeTimeoutMs ?? PRIVATE_TRANSPORT.workerModeTimeoutMs

  async function readRouting(
    activePort: MessagePort | null,
    signal?: AbortSignal | null
  ): Promise<TransportRouting | null> {
    if (!activePort) return null
    try {
      const mode = await exchange(activePort, { kind: 'mode' }, signal, modeTimeoutMs)
      return activePort === port && mode.kind === 'mode' && isTransportRouting(mode.routing)
        ? mode.routing
        : null
    } catch {
      signal?.throwIfAborted()
      return null
    }
  }

  async function providerFor(
    activePort: MessagePort,
    category: TransportRouteCategory,
    signal?: AbortSignal | null
  ) {
    const routing = await readRouting(activePort, signal)
    if (!routing || activePort !== port) throw workerFailure()
    try {
      return selectTransportProvider(routing, TRANSPORT_CATEGORY_GROUPS[category])
    } catch {
      throw workerFailure()
    }
  }

  async function tunnelFetch(
    activePort: MessagePort,
    request: Request,
    providerId: string,
    category: TransportRouteCategory
  ): Promise<Response> {
    const signal = request.signal
    const body =
      request.method === 'GET' || request.method === 'HEAD'
        ? null
        : new Uint8Array(await request.arrayBuffer())
    const reply = await exchange(
      activePort,
      {
        kind: 'fetch',
        providerId,
        category,
        request: { url: request.url, method: request.method, headers: [...request.headers], body }
      },
      signal,
      requestTimeoutMs,
      body ? [body.buffer] : []
    )
    if (reply.kind !== 'fetch') throw new TypeError(TRANSPORT_INCOMPLETE_ERROR)
    return new Response(reply.response.body, reply.response)
  }

  return {
    routing: () => readRouting(port),
    async usesPrivateBroadcast() {
      if (!port) throw workerFailure()
      return (await providerFor(port, 'broadcast')) !== null
    },
    async resolve(input, _init, purpose, signal) {
      const url = requestUrl(input, options.base)
      const category = url && lightwalletdKind(url, purpose, walletSyncDirect())
      if (!category) return null
      const activePort = port
      if (!activePort) throw workerFailure()
      const providerId = await providerFor(activePort, category, signal)
      signal?.throwIfAborted()
      if (providerId === null) return null
      return {
        timeoutMs: category === 'feeQuote' ? PRIVATE_TRANSPORT.feeQuoteTimeoutMs : requestTimeoutMs,
        submission: category === 'broadcast',
        async fetcher(target, init) {
          const request = new Request(target, init)
          try {
            return await tunnelFetch(activePort, request, providerId, category)
          } catch (error) {
            request.signal.throwIfAborted()
            throw workerFailure(
              error instanceof Error && error.message.startsWith(TRANSPORT_UNAVAILABLE_ERROR)
            )
          }
        }
      }
    },
    async duringWalletSync(operation) {
      walletSyncSteps += 1
      try {
        return await operation()
      } finally {
        walletSyncSteps -= 1
      }
    },
    beginSend() {
      sends += 1
      let ended = false
      return () => {
        if (ended) return
        ended = true
        sends -= 1
      }
    }
  }
}

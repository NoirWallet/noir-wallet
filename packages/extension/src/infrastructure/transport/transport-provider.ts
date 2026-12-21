import {
  TRANSPORT_TUNNEL_PORT_MESSAGE,
  TRANSPORT_UNAVAILABLE_ERROR,
  type TransportFetchRequest,
  type TransportFetchResponse,
  type TransportSession,
  type TransportTunnelCommand,
  type TransportTunnelReply
} from '@/core/transport/protocol'

interface TransportAdapter {
  setup(session: TransportSession): Promise<void>
  fetch(request: TransportFetchRequest): Promise<TransportFetchResponse>
}

export function serveTransportProvider(adapter: TransportAdapter) {
  async function handle(port: MessagePort, command: TransportTunnelCommand): Promise<void> {
    try {
      if (command.kind === 'setup') {
        await adapter.setup(command.session)
        const reply: TransportTunnelReply = { id: command.id, ok: true }
        port.postMessage(reply)
        return
      }
      const response = await adapter.fetch(command.request)
      const reply: TransportTunnelReply = { id: command.id, ok: true, response }
      port.postMessage(reply, [response.body.buffer])
    } catch (error) {
      const reply: TransportTunnelReply = {
        id: command.id,
        ok: false,
        error:
          command.kind === 'fetch' && error instanceof Error
            ? error.message
            : TRANSPORT_UNAVAILABLE_ERROR
      }
      port.postMessage(reply)
    }
  }

  window.addEventListener('message', event => {
    if (
      event.source !== window.parent ||
      event.origin !== location.origin ||
      event.data?.type !== TRANSPORT_TUNNEL_PORT_MESSAGE
    ) {
      return
    }
    const port = event.ports[0]
    if (!port) return
    port.onmessage = (message: MessageEvent<TransportTunnelCommand>) =>
      void handle(port, message.data)
  })
}

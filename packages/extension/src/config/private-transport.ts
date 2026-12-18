const providers =
  typeof __TRANSPORT_PROVIDERS__ === 'undefined' ? undefined : __TRANSPORT_PROVIDERS__
export const transportProviders = providers ?? []
export const defaultProvider = providers?.[0]

export function transportProvider(id: unknown) {
  return transportProviders.find(provider => provider.id === id)
}

export const PRIVATE_TRANSPORT = Object.freeze({
  available: !!defaultProvider,
  zeroIndexerSendTimeoutMs: 150_000,
  /** Worker-side bound on one routed request, above the WASM's own per-endpoint timeout. */
  workerRequestTimeoutMs: 160_000,
  /** Worker-side bound on learning the user's routing choice before a broadcast. */
  workerModeTimeoutMs: 10_000,
  /**
   * Worker-side bound on a routed fee quote. Covers a warm tunnel and a tunnel build already
   * under way, and stays under the Worker RPC's 60 s LIGHT bound so a slow tunnel yields the
   * fallback rate instead of an RPC error.
   */
  feeQuoteTimeoutMs: 45_000,
  tunnelSetupTimeoutMs: 90_000,
  healthCheckTimeoutMs: 60_000,
  /** Re-check of a destination the tunnel already reached; such answers arrive within seconds. */
  recheckTimeoutMs: 20_000,
  /** A tunnel idle for longer than this is re-checked before it carries a request. */
  healthFreshMs: 60_000,
  idleCloseMs: () => 120_000 + Math.random() * 60_000,
  /** While a send is being prepared, the tunnel is re-proven at most this often. */
  prewarmIntervalMs: 30_000,
  fetchTimeoutMs: 150_000,
  /**
   * How long an estimate or quote waits for a usable tunnel before it fails unsent. Covers one
   * tunnel build with its destination check; the build goes on, so the next try starts ahead.
   */
  estimateTunnelWaitMs: 60_000,
  maxTunnelBuildAttempts: 3,
  /**
   * Wait for one relayed request (an estimate or quote, a status lookup, a history read). A
   * request that outlasts a tunnel rebuild reports an error and its caller retries on its next
   * poll or quote; the rebuild continues.
   */
  relayTimeoutMs: 240_000
})

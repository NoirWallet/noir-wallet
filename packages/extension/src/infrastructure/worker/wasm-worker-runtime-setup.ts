import { PRIVATE_TRANSPORT } from '@/config/private-transport'
import { createTransportPrivateBroadcastFetch } from '@/infrastructure/transport/worker-private-broadcast-fetch'
import { installWasmWorkerWindowCompatibility } from './wasm-worker-runtime'

export const workerTransport = PRIVATE_TRANSPORT.available
  ? createTransportPrivateBroadcastFetch(self, { base: self.location.href })
  : null

installWasmWorkerWindowCompatibility(globalThis, workerTransport?.resolve)

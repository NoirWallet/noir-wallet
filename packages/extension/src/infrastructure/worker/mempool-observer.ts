import { sha256 } from '@noble/hashes/sha256'
import type { Network } from '@/types'
import type { MempoolReceive, WebWallet } from '../../wasm/zcash/zcash_wallet_wasm'
import type { WalletOperationQueue } from '@/core/worker/wallet-operation-queue'
import { waitForDelayOrAbort, waitForSharedPromise } from '@/lib/async-utils'
import { bytesToHex } from '@/lib/bytes'
import { GrpcError } from '@/infrastructure/chains/zcash/grpc-web'
import {
  MAX_TRANSACTION_BYTES,
  mempoolStreams
} from '@/infrastructure/chains/zcash/lightwalletd-client'

const MAX_BUFFER_BYTES = 8 * 1024 * 1024
const BATCH_SIZE = 8
const BATCH_WAIT_MS = 50
const CACHE_SIZE = 4096
const CACHE_MS = 60_000

export interface MempoolSubscription {
  id: string
  walletId: string
  network: Network
  poolKey: string
  expiresAt?: number
}

type IndexedReceive = Omit<MempoolReceive, 'accountId'> & { accountIndex: number }

interface WalletSource {
  network: Network
  lightwalletdUrl: string
  lightwalletdFallbackUrls: readonly string[]
  instance: Pick<WebWallet, 'get_account_hd_index' | 'scan_mempool_transactions'>
}

export class MempoolObserver {
  private subscription: MempoolSubscription | null = null
  private controller?: AbortController
  private timer?: ReturnType<typeof setTimeout>

  constructor(
    private readonly queue: WalletOperationQueue,
    private readonly getWallet: (walletId: string) => WalletSource | undefined,
    private readonly publish: (id: string, entries: IndexedReceive[]) => void,
    private readonly bonsaiDefaults?: (
      walletId: string,
      network: Network
    ) => Map<number, string> | undefined
  ) {}

  configure(next: MempoolSubscription | null) {
    clearTimeout(this.timer)
    if (next?.expiresAt !== undefined) {
      const remaining = next.expiresAt - Date.now()
      if (remaining <= 0) next = null
      else this.timer = setTimeout(() => this.stop(), remaining)
    }
    const previous = this.subscription
    this.subscription = next
    if (!next || next.id !== previous?.id || !this.controller) this.restart()
  }

  stop() {
    this.configure(null)
  }

  walletChanged(walletId: string) {
    if (this.subscription?.walletId === walletId) this.restart()
  }

  private restart() {
    this.controller?.abort()
    this.controller = undefined
    if (!this.subscription) return
    const { walletId, network, poolKey, id } = this.subscription
    const wallet = this.getWallet(walletId)
    if (!wallet || wallet.network !== network) return
    const urls = [wallet.lightwalletdUrl, ...wallet.lightwalletdFallbackUrls]
    if (poolKey !== JSON.stringify(urls)) return

    this.controller = new AbortController()
    const { signal } = this.controller
    const active = () =>
      !signal.aborted &&
      this.getWallet(walletId) === wallet &&
      Date.now() < (this.subscription?.expiresAt ?? Infinity)
    const scan = (transactions: Uint8Array[]) =>
      this.queue.runRead(walletId, async () => {
        if (!active()) return
        const hits = await wallet.instance.scan_mempool_transactions(
          transactions,
          this.bonsaiDefaults?.(walletId, network)
        )
        const entries: IndexedReceive[] = []
        for (const { accountId, ...hit } of hits) {
          if (!active()) return
          const accountIndex = await wallet.instance.get_account_hd_index(accountId)
          if (accountIndex !== undefined) entries.push({ ...hit, accountIndex })
        }
        if (entries.length && active()) this.publish(id, entries)
      })
    void observeMempool({ network, urls, signal, scan })
      .catch(() => {})
      .finally(() => {
        if (!signal.aborted) this.controller = undefined
      })
  }
}

interface ObserverOptions {
  network: Network
  urls: readonly string[]
  signal: AbortSignal
  scan: (transactions: Uint8Array[]) => Promise<void>
}

async function scanStream(
  openStream: (signal: AbortSignal) => Promise<AsyncGenerator<Uint8Array>>,
  { scan, signal }: ObserverOptions,
  seen: Map<string, number>
): Promise<boolean> {
  const controller = new AbortController()
  const frames = await openStream(AbortSignal.any([signal, controller.signal]))
  let batch = new Map<string, Uint8Array>()
  let bytes = 0
  let received = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let deadline: Promise<void> | undefined

  async function flush() {
    clearTimeout(timer)
    deadline = undefined
    if (!batch.size || signal.aborted) return
    const current = batch
    batch = new Map()
    bytes = 0
    await waitForSharedPromise(scan([...current.values()]), signal)
    const expires = Date.now() + CACHE_MS
    for (const key of current.keys()) {
      seen.delete(key)
      seen.set(key, expires)
      if (seen.size > CACHE_SIZE) seen.delete(seen.keys().next().value!)
    }
    await waitForDelayOrAbort(0, signal)
  }

  try {
    while (!signal.aborted) {
      const pending = frames.next()
      let result = deadline ? await Promise.race([pending, deadline]) : await pending
      if (!result) {
        await flush()
        result = await pending
      }
      if (result.done || signal.aborted) break
      const data = result.value
      received = true
      const key = bytesToHex(sha256(data))
      if (batch.has(key) || (seen.get(key) ?? 0) > Date.now()) continue

      batch.set(key, data)
      bytes += data.buffer.byteLength
      deadline ??= new Promise<void>(resolve => {
        timer = setTimeout(resolve, BATCH_WAIT_MS)
      })
      if (batch.size === BATCH_SIZE || bytes > MAX_BUFFER_BYTES - MAX_TRANSACTION_BYTES)
        await flush()
    }
  } finally {
    try {
      await flush()
    } finally {
      controller.abort()
      await frames.return(undefined)
    }
  }
  return received
}

export async function observeMempool(options: ObserverOptions): Promise<void> {
  const { network, urls, signal } = options
  const streams = mempoolStreams(network, urls)
  const seen = new Map<string, number>()
  let retryMs = 1000
  while (streams.length && !signal.aborted) {
    let received = false
    try {
      received = await scanStream(streams[0], options, seen)
    } catch (error) {
      if (error instanceof GrpcError && error.status === '12') {
        streams.shift()
        continue
      }
    }
    if (received) retryMs = 1000
    else streams.push(streams.shift()!)
    const jitter = 0.8 + Math.random() * 0.4
    await waitForDelayOrAbort(Math.min(30_000, retryMs * jitter), signal)
    if (!received) retryMs = Math.min(retryMs * 2, 32_000)
  }
}

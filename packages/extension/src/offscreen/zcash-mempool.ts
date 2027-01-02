import { getOffscreenClient } from '@/infrastructure/worker/client'
import type { MempoolSubscription } from '@/infrastructure/worker/mempool-observer'
import type { CredentialSessionHost } from '@/infrastructure/keyring/session'
import {
  isRuntimeRecord,
  type KeyringWorkerRpcRuntimeMessage
} from '@/lib/runtime-message-security'

export function createOffscreenMempool(
  session: CredentialSessionHost,
  canReadWallet: (walletId: string) => boolean
) {
  const pending = new Map<string, unknown>()
  let active: { subscription: MempoolSubscription; workerId: string } | null = null

  function configure(next: MempoolSubscription | null) {
    const lifetime = session.sessionLifetime
    if (next && (!lifetime || !canReadWallet(next.walletId))) next = null
    if (next?.id !== active?.subscription.id) {
      pending.clear()
      active = next && { subscription: next, workerId: crypto.randomUUID() }
    }
    const worker = active && { ...active.subscription, id: active.workerId, ...lifetime }
    getOffscreenClient().configureMempool(worker)
  }

  function renew() {
    if (active) configure(active.subscription)
  }

  function handleRpc(
    { method, payload }: KeyringWorkerRpcRuntimeMessage,
    respond: (value: unknown) => void
  ) {
    if (method === 'mempool.configure') {
      configure(payload.subscription as MempoolSubscription | null)
      respond(true)
    } else if (method === 'mempool.read' && typeof payload.requestId === 'string') {
      respond(pending.get(payload.requestId) ?? null)
      pending.delete(payload.requestId)
    } else return false
    return true
  }

  function forward(event: unknown) {
    if (!isRuntimeRecord(event) || event.type !== 'MEMPOOL_HITS') return false
    if (!active || event.subscriptionId !== active.workerId || pending.size >= 128) return true
    const requestId = crypto.randomUUID()
    pending.set(requestId, { subscriptionId: active.subscription.id, entries: event.entries })
    void chrome.runtime
      .sendMessage({ type: 'ZCASH_MEMPOOL_READY', requestId })
      .catch(() => {})
      .finally(() => pending.delete(requestId))
    return true
  }

  function invalidate(walletId?: string) {
    if (active && (!walletId || active.subscription.walletId === walletId)) configure(null)
  }

  function ready() {
    void chrome.runtime.sendMessage({ type: 'ZCASH_MEMPOOL_READY' }).catch(() => {})
  }

  return { handleRpc, forward, invalidate, ready, renew }
}

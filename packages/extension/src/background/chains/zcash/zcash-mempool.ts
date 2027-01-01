import { sha256 } from '@noble/hashes/sha256'
import { WALLET_CONFIG } from '@/config/wallet'
import { isAccountNetworkEnabled } from '@/core/wallet/account-network-selection'
import { CREDENTIAL_SESSION_DESCRIPTOR_KEY } from '@/core/wallet/credential-session-state'
import { isZcashAccountIndex } from '@/core/wallet/account-index'
import type { MempoolSubscription } from '@/infrastructure/worker/mempool-observer'
import { isBonsaiEnabled } from '@/infrastructure/chains/rpc-endpoints'
import { bytesToHex } from '@/lib/bytes'
import {
  DEFAULT_NETWORK,
  getNetworkConfig,
  getZcashRpcPoolKey
} from '@/infrastructure/chains/runtime-network'
import { isRuntimeRecord } from '@/lib/runtime-message-security'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import { useWalletStore, waitForHydration } from '@/store/wallet-store'
import { useAccountDataStore, waitForAccountDataHydration } from '@/store/account-data-store'
import { credentialSession } from '../../wallet/credential-session'
import {
  addMempoolReceives,
  parseMempoolReceive,
  pruneMempoolReceives
} from './zcash-mempool-activity'

function selectTarget(state: ReturnType<typeof useWalletStore.getState>, epoch: string) {
  const wallet = state.getCurrentWallet()
  const network = state.currentNetwork
  if (!wallet || network !== DEFAULT_NETWORK) return null
  const poolKey = getZcashRpcPoolKey(getNetworkConfig(network))
  const accounts = new Map(
    wallet.accounts
      .filter(account => isAccountNetworkEnabled(account, network, 'zcash'))
      .map(account => [account.derivationIndex, account.id] as const)
  )
  if (!accounts.size) return null
  const indices = [...accounts].sort(([left], [right]) => left - right)
  const key = JSON.stringify([epoch, wallet.id, network, poolKey, indices])
  const id = bytesToHex(sha256(new TextEncoder().encode(key)))
  return {
    epoch,
    wallets: state.wallets,
    accounts,
    supportsBonsai: (wallet.keySource ?? 'software') === 'software' && !wallet.privateKeyScope,
    subscription: { id, walletId: wallet.id, network, poolKey }
  }
}

function sendToOffscreen(
  payload: { requestId: string } | { subscription: MempoolSubscription | null }
) {
  const method = 'requestId' in payload ? 'mempool.read' : 'mempool.configure'
  return chrome.runtime.sendMessage({ type: 'KEYRING_WORKER_RPC', method, payload })
}

export function acceptMempoolHits(
  target: NonNullable<ReturnType<typeof selectTarget>>,
  result: unknown,
  height: number,
  isActive: () => boolean
) {
  const { id, network, walletId } = target.subscription
  if (!isRuntimeRecord(result) || result.subscriptionId !== id || !Array.isArray(result.entries))
    return
  const observedAt = Date.now()
  const rows = []
  for (const entry of result.entries) {
    if (!isRuntimeRecord(entry) || !isZcashAccountIndex(entry.accountIndex)) continue
    if (entry.bonsaiAddress !== undefined && (!target.supportsBonsai || !isBonsaiEnabled(network)))
      continue
    const row = parseMempoolReceive({
      network,
      walletId,
      observedAt,
      accountId: target.accounts.get(entry.accountIndex),
      txHash: entry.txid,
      amountZatoshis: entry.amountZatoshis,
      bonsaiAddress: entry.bonsaiAddress,
      outputIndex: entry.outputIndex,
      expiryHeight: entry.expiryHeight
    })
    if (row && (!row.expiryHeight || row.expiryHeight > height)) rows.push(row)
  }
  if (rows.length) return addMempoolReceives(target.epoch, rows, isActive)
}

export function registerZcashMempool(
  networkReady: Promise<unknown>,
  blocked: () => boolean,
  hasActivePage: () => boolean
) {
  let refreshing: Promise<void> | undefined
  let active: ReturnType<typeof selectTarget> = null
  const enabled = () => WALLET_CONFIG.SYNC.MEMPOOL_RECEIVES && !blocked()

  function handleMessage(
    message: unknown,
    sender: chrome.runtime.MessageSender,
    respond: (accepted: boolean) => void
  ) {
    if (!isRuntimeRecord(message) || message.type !== 'ZCASH_MEMPOOL_READY') return false
    const { requestId } = message
    if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'offscreen-document') {
      respond(false)
    } else if (requestId === undefined) {
      void reconcile()
      respond(true)
    } else if (typeof requestId === 'string' && requestId.length === 36) {
      void receive(requestId).then(
        () => respond(true),
        () => respond(false)
      )
    } else respond(false)
    return true
  }

  function configure(target: ReturnType<typeof selectTarget>) {
    active = target
    refreshing = undefined
    void sendToOffscreen({ subscription: target?.subscription ?? null }).catch(() => {})
  }

  function stop() {
    configure(null)
    void pruneMempoolReceives(() => false).catch(() => {})
  }

  function reconcile() {
    if (!enabled()) return stop()
    if (!hasActivePage()) return configure(null)
    if (refreshing) return refreshing
    const task: Promise<void> = Promise.all([
      networkReady,
      waitForHydration(),
      waitForAccountDataHydration()
    ])
      .then(() => (refreshing === task ? credentialSession.getUnlockEpoch() : null))
      .then(epoch => {
        if (refreshing !== task) return
        if (!epoch || !enabled()) return stop()
        const state = useWalletStore.getState()
        const previous = active
        configure(selectTarget(state, epoch))
        if (previous?.wallets === state.wallets && previous.epoch === epoch) return
        const { currentNetwork, getAccount } = state
        void pruneMempoolReceives(row => {
          const account = getAccount(row.walletId, row.accountId)
          return (
            row.network === currentNetwork &&
            !!account &&
            isAccountNetworkEnabled(account, currentNetwork, 'zcash')
          )
        }).catch(() => {})
      })
      .catch(() => {
        if (refreshing === task) configure(null)
      })
    refreshing = task
    return task
  }

  async function receive(requestId: string) {
    const result = await sendToOffscreen({ requestId })
    if (!active || refreshing) await reconcile()
    if (!active || !enabled()) return
    const { id, network, walletId } = active.subscription
    const { currentHeight } = useAccountDataStore.getState().getWalletSyncState(network, walletId)
    const isActive = () => enabled() && active?.subscription.id === id
    return acceptMempoolHits(active, result, currentHeight, isActive)
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    const descriptor = changes[CREDENTIAL_SESSION_DESCRIPTOR_KEY]
    if (area !== 'session' || !descriptor) return
    if (
      descriptor.newValue &&
      descriptor.oldValue?.globalUnlockEpoch === descriptor.newValue.globalUnlockEpoch
    )
      return
    stop()
    if (descriptor.newValue) reconcile()
  })
  useWalletStore.subscribe((next, previous) => {
    const scopeChanged =
      next.currentWalletId !== previous.currentWalletId ||
      next.currentNetwork !== previous.currentNetwork
    if (scopeChanged && previous.currentWalletId) configure(null)
    if (scopeChanged || next.wallets !== previous.wallets) reconcile()
  })
  return { stop, reconcile, handleMessage }
}

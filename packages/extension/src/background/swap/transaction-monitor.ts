import { request } from '@/lib/runtime-request'
import { IntentsProgressMonitor } from '@/services/clients/near-intents/intents-progress-monitor'
import { transactionRecorder } from '@/background/activity/transaction-recorder'
import { zcashTxMonitor } from '@/background/network/zcash/zcash-tx-monitor'
import { loadTransactions } from '@/lib/indexed-db'
import { ANALYTICS_EVENTS, trackEvent } from '@/background/platform/analytics/reporter'
import { useWalletStore } from '@/store/wallet-store'
import { evaluateNearIntentsStatusQuoteBinding } from '@/services/clients/near-intents/status-binding'
import { parseSwapStatusResponse } from '@/services/clients/near-intents/status'
import {
  backgroundSwapTokenCatalog,
  markNativeZecNearIntentsSwapTerminal,
  queryNearIntentsOrderStatus,
  readNativeZecNearIntentsStatusViewer,
  readNativeZecNearIntentsSwapMetadata,
  readNativeZecNearIntentsSwapStatus
} from '@/services/swap/dispatch'

export { INTENTS_PROGRESS_MONITOR_ALARM } from '@/core/transactions/monitor-alarms'

export const transactionMonitor = new IntentsProgressMonitor({
  readWallets: () => useWalletStore.getState().wallets,
  loadTransactions,
  recorder: transactionRecorder,
  zcashMonitor: zcashTxMonitor,
  trackSwapCompleted: event => {
    trackEvent(ANALYTICS_EVENTS.SWAP_COMPLETED, event)
  },
  tokenCatalog: backgroundSwapTokenCatalog,
  nearIntents: {
    queryOrderStatus: queryNearIntentsOrderStatus,
    readStatus: readNativeZecNearIntentsSwapStatus,
    readMetadata: readNativeZecNearIntentsSwapMetadata,
    readViewer: readNativeZecNearIntentsStatusViewer,
    markTerminal: markNativeZecNearIntentsSwapTerminal
  },
  parseStatus: value => parseSwapStatusResponse(value),
  evaluateBinding: evaluateNearIntentsStatusQuoteBinding,
  storage: {
    get: key => chrome.storage.local.get(key),
    set: items => chrome.storage.local.set(items)
  },
  alarms: {
    clear: name => {
      void chrome.alarms.clear(name)
    },
    create: (name, info) => {
      void chrome.alarms.create(name, info)
    }
  },
  sendMessage: message => {
    void request(message as { type: string }).catch(() => {})
  }
})

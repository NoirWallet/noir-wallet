import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import {
  NEAR_INTENTS_TRANSACTION_MONITOR_ALARM,
  type BackgroundNearIntentsTransactionMonitor
} from '@/services/swap/providers/near-intents/background/transaction-monitor'
import {
  RHEA_SWAP_TRANSACTION_MONITOR_ALARM,
  recoverSignedRheaSwapsAndPoll,
  type RheaSwapTransactionMonitor
} from '@/services/swap/providers/rhea/background/transaction-monitor'
import { COMBINED_EVM_SWAP_ALARM } from './combined-evm-swap'
import { backgroundSwapTokenCatalog, SWAP_CATALOG_REFRESH_ALARM } from './token-catalog'

export function handleCombinedEvmSwapAlarm(
  alarmName: string,
  deps: Readonly<{
    startupReady: Promise<unknown>
    poll: () => Promise<unknown>
  }>
): boolean {
  if (alarmName !== COMBINED_EVM_SWAP_ALARM) return false
  void deps.startupReady.then(() => deps.poll()).catch(() => {})
  return true
}

export function handleNetworkSwapAlarm(
  alarmName: string,
  deps: Readonly<{
    refreshNearIntentsProtocolAssets: () => Promise<void>
    rheaSignedRecoveryJobs: () => Parameters<typeof recoverSignedRheaSwapsAndPoll>[0]
    rheaSwapTransactionMonitor: RheaSwapTransactionMonitor | null
    nearIntentsTransactionMonitor: BackgroundNearIntentsTransactionMonitor | null
  }>
): void {
  if (alarmName === SWAP_CATALOG_REFRESH_ALARM) {
    if (DEFAULT_NETWORK === 'mainnet') {
      void backgroundSwapTokenCatalog.refresh().catch(() => {})
      void deps.refreshNearIntentsProtocolAssets().catch(() => {})
    } else {
      void chrome.alarms.clear(SWAP_CATALOG_REFRESH_ALARM)
    }
  }
  if (alarmName === RHEA_SWAP_TRANSACTION_MONITOR_ALARM) {
    void recoverSignedRheaSwapsAndPoll(
      deps.rheaSignedRecoveryJobs(),
      deps.rheaSwapTransactionMonitor
    ).catch(error => {
      console.warn('[RHEA Swap Monitor] Poll failed:', error)
    })
  }
  if (alarmName === NEAR_INTENTS_TRANSACTION_MONITOR_ALARM) {
    void deps.nearIntentsTransactionMonitor?.handleAlarm().catch(error => {
      console.warn('[Near Intents Transaction Monitor] Poll failed:', error)
    })
  }
}

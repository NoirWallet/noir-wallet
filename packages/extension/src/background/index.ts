import '@/lib/buffer-polyfill'
import '@/core/nym/install-fetch-router'
import { createBackground } from './background-assembly'

export { zcashTxMonitor } from '@/background/transactions/zcash-tx-monitor'

const background = createBackground({
  onNotificationClicked: listener => chrome.notifications.onClicked.addListener(listener),
  onInstalled: listener => chrome.runtime.onInstalled.addListener(listener),
  onSuspend: listener => chrome.runtime.onSuspend.addListener(listener),
  onStartup: listener => chrome.runtime.onStartup.addListener(listener),
  onForegroundConnect: listener => chrome.runtime.onConnect.addListener(listener),
  onPortConnect: listener => chrome.runtime.onConnect.addListener(listener),
  onAlarm: listener => chrome.alarms.onAlarm.addListener(listener),
  onStorageChanged: listener => chrome.storage.onChanged.addListener(listener),
  onMessage: listener => chrome.runtime.onMessage.addListener(listener)
})

background.start()

import { EXTENSION_POPUP_PATH, UI_CONFIG } from '@/config/extension'
import { InFlightRequests, ReadyFlag, SerialTaskQueue, withTimeout } from '@/lib/async-utils'
import { isRuntimeRecord } from '@/lib/runtime-message-security'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import type { AccountRef } from '@/core/dapp/dapp-manager'
import { accountNetworksPath, type ActivityRoute, type WalletEntryRoute } from '@/lib/wallet-entry'
import { getAppliedSidePanelMode, openWalletPopup } from '../settings/extension-display-mode'

const opening = new InFlightRequests<void>()
const navigation = new SerialTaskQueue()
let waiting: { windowId: number; sidePanel: boolean; ready: ReadyFlag } | undefined

export function handleWalletSurfaceReadyMessage(
  message: unknown,
  sender: chrome.runtime.MessageSender
): boolean {
  if (!isRuntimeRecord(message) || message.type !== 'WALLET_SURFACE_READY') return false
  if (
    waiting &&
    message.windowId === waiting.windowId &&
    message.sidePanel === waiting.sidePanel &&
    getOwnExtensionSenderContext(sender, chrome.runtime.id) === 'extension-page'
  ) {
    waiting.ready.markReady()
  }
  return true
}

async function navigateWallet(
  windowId: number,
  sidePanel: boolean,
  route: WalletEntryRoute
): Promise<boolean | undefined> {
  const result = await chrome.runtime
    .sendMessage({ type: 'OPEN_WALLET_ENTRY', windowId, sidePanel, route })
    .catch(() => undefined)
  return typeof result === 'boolean' ? result : undefined
}

async function openWalletSurface(
  windowId: number,
  sidePanel: boolean,
  route: WalletEntryRoute
): Promise<boolean> {
  const ready = new ReadyFlag()
  waiting = { windowId, sidePanel, ready }
  try {
    try {
      if (sidePanel) await chrome.sidePanel.open({ windowId })
      else await openWalletPopup(windowId)
    } catch {
      return (await navigateWallet(windowId, sidePanel, route)) === true
    }
    const handled = await navigateWallet(windowId, sidePanel, route)
    if (handled !== undefined) return handled
    await withTimeout(ready.wait(), 5_000, 'Wallet startup').catch(() => {})
    return (await navigateWallet(windowId, sidePanel, route)) === true
  } finally {
    waiting = undefined
  }
}

async function openStandaloneWallet(route: WalletEntryRoute): Promise<void> {
  const url = chrome.runtime.getURL(`${EXTENSION_POPUP_PATH}#${route}`)
  const contexts = await chrome.runtime.getContexts({
    contextTypes: [chrome.runtime.ContextType.TAB],
    documentUrls: [url]
  })
  for (const context of contexts) {
    if (!(await navigateWallet(context.windowId, false, route))) continue
    await chrome.windows.update(context.windowId, { focused: true })
    return
  }
  await chrome.windows.create({
    url,
    type: 'popup',
    width: UI_CONFIG.DAPP_WINDOW.WIDTH,
    height: UI_CONFIG.DAPP_WINDOW.HEIGHT,
    focused: true
  })
}

function openWalletEntry(route: WalletEntryRoute, windowId?: number): Promise<void> {
  const key = `${windowId}:${route}`
  return (
    opening.get(key) ??
    opening.start([key], () =>
      navigation.run(async () => {
        if (windowId !== undefined && windowId >= 0) {
          if (getAppliedSidePanelMode() && (await openWalletSurface(windowId, true, route))) return
          if (await openWalletSurface(windowId, false, route)) return
        }
        await openStandaloneWallet(route)
      })
    )
  )
}

export function openTokenManager(windowId?: number): Promise<void> {
  return openWalletEntry('/manage-tokens', windowId)
}

export function openNetworkManager(account: AccountRef, windowId?: number): Promise<void> {
  return openWalletEntry(accountNetworksPath(account.walletId, account.accountId), windowId)
}

export async function openWalletActivity(route: ActivityRoute): Promise<void> {
  const source = await chrome.windows.getLastFocused({ windowTypes: ['normal'] }).catch(() => null)
  await openWalletEntry(route, source?.id)
}

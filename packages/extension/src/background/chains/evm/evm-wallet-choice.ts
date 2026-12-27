import { UI_CONFIG } from '@/config/extension'
import {
  EVM_WALLET_PREFERENCE_STORAGE_KEY,
  parseEvmWalletOptions,
  readEvmWalletPreference,
  type EvmWalletChoiceRequest
} from '@/lib/evm-wallet-preference'
import { isOwnExtensionRouteSender } from '@/lib/runtime-message-security'
import { isTrustedExtensionSender } from '@/lib/runtime-sender'
import { bindDappDocument, getDappSender } from '../../dapp/dapp-document'
import {
  isAssignedSidePanelPromptSender,
  openExtensionPrompt,
  type ExtensionPromptSession
} from '../../surface/extension-prompt-surface'

interface PendingChoice {
  readonly request: EvmWalletChoiceRequest
  readonly sourceTabId: number
  windowId?: number
  choiceTabId?: number
  session?: ExtensionPromptSession
  finish(walletId: string | null, error?: string): void
}

const pendingChoices = new Map<string, PendingChoice>()

export async function readStoredEvmWalletPreference() {
  const stored = await chrome.storage.local.get(EVM_WALLET_PREFERENCE_STORAGE_KEY)
  return readEvmWalletPreference(stored[EVM_WALLET_PREFERENCE_STORAGE_KEY])
}

async function requestWalletChoice(
  walletsValue: unknown,
  sender: chrome.runtime.MessageSender
): Promise<string> {
  const requester = getDappSender(sender)
  const sourceTabId = sender.tab?.id
  const sourceWindowId = sender.tab?.windowId
  if (!requester || sourceTabId === undefined)
    throw new Error('Unauthorized wallet choice request.')
  const wallets = parseEvmWalletOptions(walletsValue).map(wallet =>
    wallet.id === 'noir'
      ? { id: 'noir', name: 'Noir Wallet', icon: chrome.runtime.getURL('icons/icon128.png') }
      : wallet
  )
  if (wallets.length === 0) throw new Error('No other EVM wallet was found. Refresh and try again.')
  if (wallets.length === 1) return wallets[0].id
  const source = await bindDappDocument(requester.frame, 'evm', 'wallet_choice')
  if (
    pendingChoices.size >= 8 ||
    [...pendingChoices.values()].some(choice => choice.sourceTabId === sourceTabId)
  ) {
    source?.dispose()
    throw new Error('A wallet selection is already open.')
  }

  const requestId = crypto.randomUUID()
  const request: EvmWalletChoiceRequest = { requestId, origin: requester.access.siteKey, wallets }
  return new Promise<string>((resolve, reject) => {
    let settled = false
    const finish = (walletId: string | null, error?: string) => {
      if (settled) return
      settled = true
      pendingChoices.delete(requestId)
      clearTimeout(timer)
      chrome.tabs.onRemoved.removeListener(onTabRemoved)
      chrome.tabs.onUpdated.removeListener(onTabUpdated)
      choice.session?.finish()
      source?.dispose()
      if (walletId) resolve(walletId)
      else reject(new Error(error ?? 'Wallet selection was cancelled.'))
    }
    const choice: PendingChoice = { request, sourceTabId, finish }
    const onTabRemoved = (tabId: number) => {
      if (tabId === sourceTabId) finish(null)
    }
    const onTabUpdated = (tabId: number, change: chrome.tabs.TabChangeInfo) => {
      if (tabId === sourceTabId && (change.status === 'loading' || change.url !== undefined)) {
        finish(null, 'The website changed. Connect again.')
      }
    }
    const timer = setTimeout(() => finish(null, 'Wallet selection timed out.'), 120_000)
    pendingChoices.set(requestId, choice)
    source?.signal.addEventListener('abort', () => finish(null), { once: true })
    chrome.tabs.onRemoved.addListener(onTabRemoved)
    chrome.tabs.onUpdated.addListener(onTabUpdated)
    void openExtensionPrompt({
      sourceWindowId,
      route: `/evm-wallet-choice?requestId=${requestId}`,
      popupUrl: chrome.runtime.getURL(`index.html#/evm-wallet-choice?requestId=${requestId}`),
      width: UI_CONFIG.DAPP_WINDOW.WIDTH,
      height: UI_CONFIG.DAPP_WINDOW.HEIGHT,
      failureMessage: 'The wallet selection window could not open.'
    })
      .then(session => {
        if (settled) {
          session.finish()
          return
        }
        if (session.surface === 'popup' && session.tabId === undefined) {
          session.finish()
          finish(null, 'The wallet selection window could not open.')
          return
        }
        choice.session = session
        if (session.surface === 'popup') {
          choice.windowId = session.windowId
          choice.choiceTabId = session.tabId
        }
        void session.dismissed.then(() => {
          if (!settled) finish(null)
        })
      })
      .catch(() => finish(null, 'The wallet selection window could not open.'))
  })
}

export function handleEvmWalletChoiceMessage(
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void
): boolean {
  if (message.type === 'GET_EVM_WALLET_PREFERENCE') {
    if (!getDappSender(sender) && !isTrustedExtensionSender(sender, chrome.runtime.id)) {
      sendResponse({ error: 'Unauthorized wallet preference request.' })
      return true
    }
    void readStoredEvmWalletPreference().then(
      result => sendResponse({ result }),
      () => sendResponse({ error: 'Wallet preference could not be loaded.' })
    )
    return true
  }
  if (message.type === 'REQUEST_EVM_WALLET_CHOICE') {
    void requestWalletChoice(message.wallets, sender).then(
      result => sendResponse({ result }),
      error =>
        sendResponse({ error: error instanceof Error ? error.message : 'Wallet selection failed.' })
    )
    return true
  }
  if (message.type !== 'GET_EVM_WALLET_CHOICE' && message.type !== 'RESOLVE_EVM_WALLET_CHOICE') {
    return false
  }
  const choice =
    typeof message.requestId === 'string' ? pendingChoices.get(message.requestId) : undefined
  const acceptsSender =
    choice?.session?.surface === 'side-panel'
      ? isAssignedSidePanelPromptSender(sender, choice.session)
      : !!choice &&
        choice.windowId !== undefined &&
        choice.choiceTabId !== undefined &&
        isOwnExtensionRouteSender(sender, chrome.runtime.id, '/evm-wallet-choice', {
          windowId: choice.windowId,
          tabId: choice.choiceTabId
        })
  if (!choice || !acceptsSender) {
    sendResponse({ error: 'This wallet selection is no longer available.' })
    return true
  }
  if (message.type === 'GET_EVM_WALLET_CHOICE') {
    sendResponse({ result: choice.request })
    return true
  }
  if (
    message.walletId !== null &&
    !choice.request.wallets.some(wallet => wallet.id === message.walletId)
  ) {
    sendResponse({ error: 'Choose an available wallet.' })
    return true
  }
  sendResponse({ result: true })
  choice.finish(message.walletId as string | null)
  return true
}

import { isSidePanelSurface } from '@/lib/extension-display-mode'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'

export type SigningHostBinding = {
  readonly hostTabId?: number
  readonly hostDocumentId?: string
}

// Live Chrome side panel MessageSender omits documentId. Bind this stable id so
// later messages from that same panel still match register, submit, and unregister.
const LIVE_SIDE_PANEL_HOST_DOCUMENT_ID = 'side-panel'

const tabHosts = new Set<number>()
const documentHosts = new Set<string>()
const activeHosts = new Set<SigningHostBinding>()

function senderUrl(sender: chrome.runtime.MessageSender): string {
  return sender.tab?.url ?? sender.url ?? ''
}

function senderSearch(sender: chrome.runtime.MessageSender): string {
  try {
    return new URL(senderUrl(sender)).search
  } catch {
    return ''
  }
}

function sidePanelSenderSearch(sender: chrome.runtime.MessageSender): string {
  try {
    return new URL(sender.url ?? '').search
  } catch {
    return ''
  }
}

function chromeDocumentId(sender: chrome.runtime.MessageSender): string | undefined {
  return typeof sender.documentId === 'string' && sender.documentId.length > 0
    ? sender.documentId
    : undefined
}

function isSidePanelSigningHostSender(sender: chrome.runtime.MessageSender): boolean {
  return isSidePanelSurface(sidePanelSenderSearch(sender))
}

function sidePanelHostDocumentId(sender: chrome.runtime.MessageSender): string | undefined {
  const documentId = chromeDocumentId(sender)
  if (documentId) return documentId
  if (isSidePanelSigningHostSender(sender)) return LIVE_SIDE_PANEL_HOST_DOCUMENT_ID
  return undefined
}

export function isPersistentHardwareWalletSender(sender: chrome.runtime.MessageSender): boolean {
  const surface = new URLSearchParams(senderSearch(sender)).get('surface')
  return surface === 'hardware-shield' || surface === 'hardware-wallet'
}

export function canRegisterSigningHost(sender: chrome.runtime.MessageSender): boolean {
  if (getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page') return false
  if (isPersistentHardwareWalletSender(sender) && sender.tab?.id !== undefined) return true
  return isSidePanelSigningHostSender(sender)
}

export function registerSigningHost(sender: chrome.runtime.MessageSender): SigningHostBinding {
  if (!canRegisterSigningHost(sender)) {
    throw new Error('This wallet surface cannot host device signing')
  }
  if (isPersistentHardwareWalletSender(sender) && sender.tab?.id !== undefined) {
    tabHosts.add(sender.tab.id)
    return { hostTabId: sender.tab.id }
  }
  const hostDocumentId = sidePanelHostDocumentId(sender)
  if (!hostDocumentId) {
    throw new Error('Device signing host is unavailable')
  }
  documentHosts.add(hostDocumentId)
  return { hostDocumentId }
}

export function unregisterSigningHost(sender: chrome.runtime.MessageSender): void {
  if (sender.tab?.id !== undefined) tabHosts.delete(sender.tab.id)
  const documentId = chromeDocumentId(sender)
  if (documentId) {
    documentHosts.delete(documentId)
    return
  }
  if (isSidePanelSigningHostSender(sender)) {
    documentHosts.delete(LIVE_SIDE_PANEL_HOST_DOCUMENT_ID)
  }
}

export function registeredSigningHost(
  sender: chrome.runtime.MessageSender
): SigningHostBinding | null {
  if (sender.tab?.id !== undefined && tabHosts.has(sender.tab.id)) {
    return { hostTabId: sender.tab.id }
  }
  const documentId = chromeDocumentId(sender)
  if (documentId) {
    return documentHosts.has(documentId) ? { hostDocumentId: documentId } : null
  }
  if (isSidePanelSigningHostSender(sender) && documentHosts.has(LIVE_SIDE_PANEL_HOST_DOCUMENT_ID)) {
    return { hostDocumentId: LIVE_SIDE_PANEL_HOST_DOCUMENT_ID }
  }
  return null
}

export function senderIsRegisteredSigningHost(sender: chrome.runtime.MessageSender): boolean {
  return registeredSigningHost(sender) !== null
}

export function currentSigningHost(): SigningHostBinding {
  const [host] = activeHosts
  if (!host) return {}
  if (
    (host.hostTabId !== undefined && !tabHosts.has(host.hostTabId)) ||
    (host.hostDocumentId !== undefined && !documentHosts.has(host.hostDocumentId))
  )
    throw new Error('Signing host is no longer registered')
  for (const other of activeHosts) {
    if (host.hostTabId !== other.hostTabId || host.hostDocumentId !== other.hostDocumentId) {
      throw new Error('Ambiguous signing host. Review this action again.')
    }
  }
  return host
}

export async function runWithSigningHost<T>(
  sender: chrome.runtime.MessageSender,
  operation: () => Promise<T>
): Promise<T> {
  const host = registeredSigningHost(sender) ?? {}
  activeHosts.add(host)
  try {
    return await operation()
  } finally {
    activeHosts.delete(host)
  }
}

export function mergeSigningHost<T extends SigningHostBinding>(binding: T): T {
  if (binding.hostTabId !== undefined || binding.hostDocumentId !== undefined) return binding
  const host = currentSigningHost()
  if (host.hostTabId === undefined && host.hostDocumentId === undefined) return binding
  return { ...binding, ...host }
}

export function walletHostDocumentMatches(
  sender: chrome.runtime.MessageSender,
  documentId: string
): boolean {
  const senderDocumentId = chromeDocumentId(sender)
  if (senderDocumentId) {
    return senderDocumentId === documentId && documentHosts.has(documentId)
  }
  return (
    isSidePanelSigningHostSender(sender) &&
    documentId === LIVE_SIDE_PANEL_HOST_DOCUMENT_ID &&
    documentHosts.has(LIVE_SIDE_PANEL_HOST_DOCUMENT_ID)
  )
}

if (typeof chrome !== 'undefined' && chrome.tabs?.onRemoved) {
  chrome.tabs.onRemoved.addListener(tabId => {
    tabHosts.delete(tabId)
  })
}

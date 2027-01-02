import { resolveDappAccess, type DappAccess } from '@/core/dapp/access-policy'
import { getDappRequestTimeoutMs } from '@/core/dapp/request-timeout'
import { parseDappSiteKey } from '@/core/dapp/site-scope'
import {
  getContentScriptSenderOrigin,
  getEmbeddedDappSender,
  type NoirRuntimeEventMessage
} from '@/lib/runtime-message-security'

// Time for the answer to reach the page before the page stops waiting.
const ANSWER_MARGIN_MS = 5_000

export interface DappDocument {
  readonly id: string
  readonly signal: AbortSignal
  readonly check: () => Promise<void>
  readonly dispose: () => void
}

export interface DAppTabInfo {
  readonly signal?: AbortSignal
  readonly access?: DappAccess
  readonly sourceDocument?: DappDocument
  readonly isPageOpen?: () => Promise<boolean>
  readonly windowId?: number
  readonly title?: string
  readonly favIconUrl?: string
  readonly pageUrl?: string
}

export const approvalDocument = Symbol('approvalDocument')

export function dappApprovalMetadata(tabInfo: DAppTabInfo) {
  return {
    ...(tabInfo.sourceDocument ? { [approvalDocument]: tabInfo.sourceDocument } : {}),
    ...(tabInfo.favIconUrl === undefined ? {} : { favicon: tabInfo.favIconUrl }),
    ...(tabInfo.pageUrl === undefined ? {} : { faviconPageUrl: tabInfo.pageUrl })
  }
}

type EmbeddedFrame = ReturnType<typeof getEmbeddedDappSender>

export function getDappSender(sender: chrome.runtime.MessageSender) {
  try {
    if (!sender.frameId) {
      const origin = getContentScriptSenderOrigin(sender, chrome.runtime.id)
      return origin ? { access: resolveDappAccess(origin), frame: null } : null
    }
    const frame = getEmbeddedDappSender(sender, chrome.runtime.id)
    return frame ? { access: resolveDappAccess(frame.origin, frame.topOrigin), frame } : null
  } catch {
    return null
  }
}

/** Whether the page that sent a request at `since` still waits for the answer. */
export async function isRequestingPageOpen(
  { tab, frameId, documentId }: chrome.runtime.MessageSender,
  method: string,
  since: number
): Promise<boolean> {
  if (tab?.id === undefined || !documentId) return false
  if (Date.now() - since > getDappRequestTimeoutMs(method) - ANSWER_MARGIN_MS) return false
  const answer: unknown = await chrome.tabs
    .sendMessage(tab.id, { type: 'NOIR_PAGE_CHECK', since }, { documentId, frameId })
    .catch(() => null)
  return answer === true
}

const expired = () => new Error('The requesting page changed. Try again.')

export async function bindDappDocument(
  frame: EmbeddedFrame,
  chainId: string,
  method: string
): Promise<DappDocument | undefined> {
  if (!frame) return undefined
  const { tabId, documentId, topOrigin, frameId } = frame
  const target = { documentId, frameId }
  const lifetime = new AbortController()
  const port = chrome.tabs.connect(tabId, { ...target, name: 'noir-dapp-document' })
  const dispose = () => {
    if (lifetime.signal.aborted) return
    lifetime.abort(expired())
    port.disconnect()
  }
  const check = async () => {
    lifetime.signal.throwIfAborted()
    const parent = await chrome.tabs.sendMessage(tabId, { type: 'NOIR_DOCUMENT_CHECK' }, target)
    if (parent !== topOrigin) throw expired()
    lifetime.signal.throwIfAborted()
  }
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError
    lifetime.abort(expired())
  })
  try {
    const [, allowed] = await Promise.all([
      check(),
      chrome.tabs.sendMessage(
        tabId,
        { type: 'NOIR_FRAME_REQUEST', chainId, method },
        { frameId: 0 }
      )
    ])
    if (allowed !== topOrigin) throw expired()
    lifetime.signal.throwIfAborted()
    return { id: documentId, signal: lifetime.signal, check, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}

const pendingEvents = new Map<
  string,
  {
    site: string
    tabId: number
    event: NoirRuntimeEventMessage
    documents: Set<string>
  }
>()

export async function deliverDappEvent(id: unknown, sender: chrome.runtime.MessageSender) {
  if (typeof id !== 'string') return
  const pending = pendingEvents.get(id)
  const { frameId, documentId, tab } = sender
  if (
    !pending ||
    pending.tabId !== tab?.id ||
    frameId === undefined ||
    !documentId ||
    sender.documentLifecycle !== 'active' ||
    pending.documents.has(documentId) ||
    pending.site !== getDappSender(sender)?.access.siteKey
  )
    return
  pending.documents.add(documentId)
  await chrome.tabs.sendMessage(
    pending.tabId,
    { type: 'NOIR_DOCUMENT_EVENT', id, event: pending.event },
    { frameId, documentId }
  )
}

export async function broadcastDappEvent(site: string, event: NoirRuntimeEventMessage) {
  const { topOrigin } = parseDappSiteKey(site)
  const tabs = await chrome.tabs.query({})
  await Promise.all(
    tabs.map(async tab => {
      if (tab.id === undefined || !tab.url) return
      try {
        if (new URL(tab.url).origin === topOrigin) {
          const id = crypto.randomUUID()
          pendingEvents.set(id, { site, tabId: tab.id, event, documents: new Set() })
          setTimeout(() => pendingEvents.delete(id), 5_000)
          await chrome.tabs.sendMessage(tab.id, { type: 'NOIR_EVENT_READY', id })
        }
      } catch {
        return
      }
    })
  )
}

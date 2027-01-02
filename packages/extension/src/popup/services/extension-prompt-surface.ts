import { EXTENSION_PROMPT_PORT } from '@/config/extension'
import { isSidePanelSurface } from '@/lib/extension-display-mode'

const PROMPT_PATHS = new Set(['/approval', '/unlock', '/evm-wallet-choice'])

let activePort: chrome.runtime.Port | null = null
let navigateTo: ((path: string) => void) | null = null
let replaceTo: ((path: string) => void) | null = null
let readPath: (() => string) | null = null
let returnPath = '/'
let activePromptId: string | null = null
let sidePanelConnected = false

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function pathnameOf(path: string): string {
  const pathname = path.split('?')[0] ?? ''
  return pathname.startsWith('/') ? pathname : `/${pathname}`
}

export function isExtensionPromptPath(path: string): boolean {
  return PROMPT_PATHS.has(pathnameOf(path))
}

export function isExtensionPromptOpen(): boolean {
  return activePromptId !== null
}

/** Closing the open prompt leads home instead of back to the page that opened it. */
export function returnHomeAfterPrompt(): void {
  returnPath = '/'
}

function isPromptPath(path: string): boolean {
  return isExtensionPromptPath(path)
}

function inSidePanelDocument(): boolean {
  return sidePanelConnected || isSidePanelSurface(window.location.search)
}

function onPortMessage(message: unknown): void {
  if (!isRecord(message) || typeof message.promptId !== 'string') return
  if (message.type === 'SHOW_PROMPT' && typeof message.route === 'string' && navigateTo) {
    const currentPath = readPath?.() ?? returnPath
    if (!isPromptPath(currentPath)) returnPath = currentPath
    activePromptId = message.promptId
    // Replace an in-flight prompt so Back cannot reopen a finished request.
    if (isPromptPath(currentPath) && replaceTo) replaceTo(message.route)
    else navigateTo(message.route)
    // Report the requested route now. The router effect can still be on the previous page.
    activePort?.postMessage({ type: 'ROUTE', path: message.route })
    return
  }
  if (message.type === 'FINISH_PROMPT' && message.promptId === activePromptId) {
    finishExtensionPrompt()
  }
}

function chromeCallback<T>(
  invoke: (callback: (value: T | undefined) => void) => unknown
): Promise<T | undefined> {
  return new Promise(resolve => {
    let settled = false
    const finish = (value: T | undefined) => {
      if (settled) return
      settled = true
      resolve(value)
    }
    try {
      const result = invoke(value => finish(chrome.runtime.lastError ? undefined : value))
      if (
        typeof result === 'object' &&
        result !== null &&
        'then' in result &&
        typeof result.then === 'function'
      ) {
        void (result as Promise<T | undefined>).then(
          value => finish(value),
          () => finish(undefined)
        )
      }
    } catch {
      finish(undefined)
    }
  })
}

function sameSidePanelDocument(documentUrl: string): boolean {
  try {
    const contextUrl = new URL(documentUrl)
    const pageUrl = new URL(window.location.href)
    if (contextUrl.origin !== pageUrl.origin || contextUrl.pathname !== pageUrl.pathname) {
      return false
    }
    contextUrl.searchParams.delete('surface')
    pageUrl.searchParams.delete('surface')
    return contextUrl.searchParams.toString() === pageUrl.searchParams.toString()
  } catch {
    return false
  }
}

async function listSidePanelContexts(): Promise<chrome.runtime.ExtensionContext[]> {
  if (!chrome.runtime.getContexts) return []
  const contextType = chrome.runtime.ContextType?.SIDE_PANEL ?? 'SIDE_PANEL'
  try {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [contextType as chrome.runtime.ContextType]
    })
    return Array.isArray(contexts) ? contexts : []
  } catch {
    return []
  }
}

async function isCurrentSidePanelDocument(): Promise<boolean> {
  if (isSidePanelSurface(window.location.search)) return true
  if (!chrome.windows?.getCurrent) return false
  const currentWindow = await chromeCallback<chrome.windows.Window>(callback =>
    chrome.windows.getCurrent(callback)
  )
  if (!currentWindow || currentWindow.type === 'popup') return false
  const tab = chrome.tabs?.getCurrent
    ? await chromeCallback<chrome.tabs.Tab>(callback => chrome.tabs.getCurrent(callback))
    : undefined
  if (typeof tab?.id === 'number') return false
  const contexts = await listSidePanelContexts()
  return contexts.some(
    context => typeof context.documentUrl === 'string' && sameSidePanelDocument(context.documentUrl)
  )
}

export function connectExtensionPromptSurface(
  navigate: (path: string) => void,
  getPath: () => string,
  replace?: (path: string) => void
): () => void {
  if (!chrome.runtime?.connect) return () => {}
  navigateTo = navigate
  replaceTo = replace ?? null
  readPath = getPath
  let disposed = false
  let port: chrome.runtime.Port | null = null
  let started = false
  const connect = () => {
    if (disposed) return
    const next = chrome.runtime.connect({ name: EXTENSION_PROMPT_PORT })
    port = next
    activePort = next
    next.onMessage.addListener(onPortMessage)
    next.onDisconnect.addListener(() => {
      next.onMessage.removeListener(onPortMessage)
      if (activePort === next) activePort = null
      // The service worker restart drops this port while the side panel stays open.
      if (!disposed) queueMicrotask(connect)
    })
    chrome.windows.getCurrent(window => {
      if (activePort !== next) return
      if (!chrome.runtime.lastError && typeof window?.id === 'number') {
        next.postMessage({ type: 'REGISTER', windowId: window.id })
      }
      if (!activePromptId) next.postMessage({ type: 'ROUTE', path: getPath() })
    })
  }
  const start = () => {
    if (disposed || started) return
    started = true
    sidePanelConnected = true
    document.documentElement.dataset.surface = 'side-panel'
    connect()
  }
  if (isSidePanelSurface(window.location.search)) start()
  else {
    void isCurrentSidePanelDocument().then(isSidePanel => {
      if (isSidePanel) start()
    })
  }
  return () => {
    disposed = true
    port?.disconnect()
    if (port && activePort === port) activePort = null
  }
}

export function reportExtensionPromptRoute(path: string): void {
  if (!activePort) return
  activePort.postMessage({ type: 'ROUTE', path })
}

export function finishExtensionPrompt(): void {
  if (!inSidePanelDocument() || !navigateTo) {
    window.close()
    return
  }
  const path = returnPath || '/'
  activePromptId = null
  const target = isPromptPath(path) ? '/' : path
  // Replace the prompt route so Gas Station Back does not reopen a completed request.
  if (replaceTo) replaceTo(target)
  else navigateTo(target)
}

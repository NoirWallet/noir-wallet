import { EXTENSION_PROMPT_PORT, UI_CONFIG } from '@/config/extension'
import { sleep } from '@/lib/utils'

const SIDE_PANEL_PORT_TIMEOUT_MS = 1_500

export interface ExtensionPromptSession {
  readonly surface: 'popup' | 'side-panel'
  readonly windowId: number
  readonly documentId?: string
  readonly route: string
  readonly tabId?: number
  readonly dismissed: Promise<void>
  finish(): void
}

interface OpenExtensionPromptInput {
  readonly sourceWindowId?: number
  readonly route: string
  readonly popupUrl: string
  readonly width?: number
  readonly height?: number
  readonly failureMessage?: string
  /** Runs synchronously once the popup window or side panel is ready to receive the prompt. */
  readonly onReady?: (session: ExtensionPromptSession) => void
}

interface PanelConnection {
  port: chrome.runtime.Port
  windowId: number | null
  documentId: string
  route: string
}

interface ActiveSidePanelPrompt {
  promptId: string
  route: string
  windowId: number
  documentId: string
  matched: boolean
  /** True after the side panel reports the prompt route. Earlier reports are the previous page. */
  confirmed: boolean
  settled: boolean
  dismiss(): void
}

const panels = new Map<number, PanelConnection>()
const panelsByDocument = new Map<string, PanelConnection>()
const prompts = new Map<string, ActiveSidePanelPrompt>()
let attachedRuntime: typeof chrome.runtime | null = null

function promptFailure(input: OpenExtensionPromptInput): Error {
  return new Error(input.failureMessage ?? 'Wallet approval window could not be opened.')
}

function isWindowId(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0
}

function isCreatedWindow(value: unknown): value is chrome.windows.Window {
  return isRecord(value) && isWindowId(value.id)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isOwnExtensionDocument(value: string | undefined): boolean {
  if (!value) return true
  if (!chrome.runtime?.id) return false
  try {
    const url = new URL(value)
    return url.protocol === 'chrome-extension:' && url.hostname === chrome.runtime.id
  } catch {
    return false
  }
}

function isSidePanelSender(sender: chrome.runtime.MessageSender | undefined): boolean {
  if (sender?.id !== chrome.runtime.id) return false
  // Content scripts share this extension id, but their URL is the web page.
  // The prompt port is only opened from the side panel document.
  return isOwnExtensionDocument(sender.url)
}

function isSidePanelPageSender(sender: chrome.runtime.MessageSender | undefined): boolean {
  if (!isSidePanelSender(sender) || !sender?.url) return false
  try {
    return new URL(sender.url).pathname === '/index.html'
  } catch {
    return false
  }
}

class SidePanelPromptMissed extends Error {
  constructor() {
    super('Side panel did not show the approval prompt.')
    this.name = 'SidePanelPromptMissed'
  }
}

export function readPromptSourceWindowId(value: object | null | undefined): number | undefined {
  if (!value || !('windowId' in value)) return undefined
  return isWindowId(value.windowId) ? value.windowId : undefined
}

function splitRoute(route: string): { pathname: string; params: URLSearchParams } {
  const [pathname = '', query = ''] = route.split('?')
  const normalized = pathname.startsWith('/') ? pathname : `/${pathname}`
  return { pathname: normalized, params: new URLSearchParams(query) }
}

function routesMatch(actual: string, expected: string): boolean {
  const left = splitRoute(actual)
  const right = splitRoute(expected)
  if (left.pathname !== right.pathname || left.params.size !== right.params.size) return false
  for (const [key, value] of right.params) {
    if (left.params.get(key) !== value) return false
  }
  return true
}

function callChrome<T>(
  invoke: (callback: (value: T | undefined) => void) => unknown
): Promise<T | undefined> {
  return new Promise(resolve => {
    let settled = false
    const finish = (value: T | undefined, failed = false) => {
      if (settled) return
      settled = true
      resolve(failed ? undefined : value)
    }
    try {
      const result = invoke(value => finish(value, Boolean(chrome.runtime.lastError)))
      if (isPromise(result)) {
        void result.then(
          value => finish(value as T | undefined),
          () => finish(undefined, true)
        )
      }
    } catch {
      finish(undefined, true)
    }
  })
}

function isPromise(value: unknown): value is Promise<unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'then' in value &&
    typeof value.then === 'function'
  )
}

function bindPanelWindow(panel: PanelConnection, windowId: number): void {
  if (
    panel.windowId !== null &&
    panel.windowId !== windowId &&
    panels.get(panel.windowId) === panel
  ) {
    panels.delete(panel.windowId)
  }
  panel.windowId = windowId
  panels.set(windowId, panel)
}

function updatePanelRoute(panel: PanelConnection, route: string): void {
  panel.route = route
  for (const prompt of prompts.values()) {
    if (prompt.documentId !== panel.documentId || prompt.settled) continue
    if (routesMatch(route, prompt.route)) {
      prompt.matched = true
      prompt.confirmed = true
      continue
    }
    // Reports before the prompt route, and later reports that stay on a prompt
    // path, belong to navigation in flight. Only a normal wallet page cancels.
    if (!prompt.confirmed || isPromptRoute(route)) continue
    prompt.dismiss()
  }
}

function isPromptRoute(route: string): boolean {
  const { pathname } = splitRoute(route)
  return pathname === '/approval' || pathname === '/unlock' || pathname === '/evm-wallet-choice'
}

function forgetPanel(panel: PanelConnection, port: chrome.runtime.Port): void {
  if (panel.port !== port) return
  if (panel.windowId !== null && panels.get(panel.windowId) === panel) panels.delete(panel.windowId)
  if (panelsByDocument.get(panel.documentId) === panel) panelsByDocument.delete(panel.documentId)
  for (const prompt of prompts.values()) {
    if (prompt.documentId !== panel.documentId || prompt.settled) continue
    prompt.settled = true
    prompts.delete(prompt.promptId)
    prompt.dismiss()
  }
}

function onPromptPort(port: chrome.runtime.Port): void {
  if (port.name !== EXTENSION_PROMPT_PORT) return
  if (!isSidePanelSender(port.sender)) {
    port.disconnect()
    return
  }
  const senderDocumentId = port.sender?.documentId
  const documentId =
    typeof senderDocumentId === 'string' && senderDocumentId.length > 0
      ? senderDocumentId
      : `unbound:${crypto.randomUUID()}`
  const panel: PanelConnection = { port, windowId: null, documentId, route: '' }
  panelsByDocument.set(documentId, panel)
  const onMessage = (message: unknown) => {
    if (!isRecord(message)) return
    if (message.type === 'REGISTER' && isWindowId(message.windowId)) {
      bindPanelWindow(panel, message.windowId)
      return
    }
    if (message.type === 'ROUTE' && typeof message.path === 'string') {
      updatePanelRoute(panel, message.path)
    }
  }
  port.onMessage.addListener(onMessage)
  port.onDisconnect.addListener(() => {
    port.onMessage.removeListener(onMessage)
    forgetPanel(panel, port)
  })
}

function ensurePromptPortListener(): void {
  const runtime = globalThis.chrome?.runtime
  if (!runtime?.onConnect || attachedRuntime === runtime) return
  attachedRuntime = runtime
  runtime.onConnect.addListener(onPromptPort)
}

try {
  ensurePromptPortListener()
} catch {
  // Chrome is installed later in tests that construct the runtime themselves.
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

function isUnboundWindowId(windowId: number | undefined): boolean {
  // Chrome reports side panels with windowId -1 even while they are attached to a window.
  return typeof windowId !== 'number' || windowId < 0
}

function sidePanelDocumentId(context: chrome.runtime.ExtensionContext): string | null {
  return typeof context.documentId === 'string' && context.documentId.length > 0
    ? context.documentId
    : null
}

function attachedSidePanelContexts(
  contexts: readonly chrome.runtime.ExtensionContext[],
  sourceWindowId: number
): chrome.runtime.ExtensionContext[] {
  const matched = contexts.filter(context => context.windowId === sourceWindowId)
  if (matched.length > 0) return matched
  // Chrome often reports the only open side panel with windowId -1.
  if (contexts.length === 1 && isUnboundWindowId(contexts[0]?.windowId)) return [...contexts]
  return []
}

async function resolveSidePanel(
  sourceWindowId: number
): Promise<{ panel: PanelConnection } | { unavailable: true } | null> {
  const contexts = await listSidePanelContexts()
  const attached = attachedSidePanelContexts(contexts, sourceWindowId)
  if (attached.length === 0) return null

  const accept = (): PanelConnection | null => {
    const byDocument = attached.flatMap(context => {
      const documentId = sidePanelDocumentId(context)
      const panel = documentId ? panelsByDocument.get(documentId) : undefined
      if (!panel || (panel.windowId !== null && panel.windowId !== sourceWindowId)) return []
      return [panel]
    })
    if (byDocument.length === 1) return byDocument[0] ?? null
    // getContexts().documentId can disagree with the port sender. The page still
    // registered this window, and it is the only side panel attached here.
    const registered = panels.get(sourceWindowId)
    if (
      !registered ||
      (registered.windowId !== null && registered.windowId !== sourceWindowId) ||
      attached.length !== 1
    ) {
      return null
    }
    return registered
  }
  const claim = (panel: PanelConnection): PanelConnection => {
    bindPanelWindow(panel, sourceWindowId)
    return panel
  }
  const existing = accept()
  if (existing) return { panel: claim(existing) }

  const deadline = Date.now() + SIDE_PANEL_PORT_TIMEOUT_MS
  while (Date.now() < deadline) {
    await sleep(50)
    const panel = accept()
    if (panel) return { panel: claim(panel) }
  }
  return { unavailable: true }
}

function popupPosition(anchor: chrome.windows.Window | undefined, width: number) {
  const left =
    anchor?.left !== undefined && anchor.width !== undefined
      ? anchor.left + anchor.width - width - 20
      : undefined
  const top = anchor?.top !== undefined ? anchor.top + 100 : undefined
  return { left, top }
}

async function createPopupWindow(
  createData: chrome.windows.CreateData,
  onWindow?: (window: chrome.windows.Window) => void
): Promise<{ window?: chrome.windows.Window; error?: string }> {
  return new Promise(resolve => {
    let settled = false
    let delivered = false
    const finish = (window?: chrome.windows.Window, error?: string) => {
      if (window?.id && !delivered) {
        delivered = true
        onWindow?.(window)
      }
      if (settled) return
      settled = true
      resolve({ window: window?.id ? window : undefined, error })
    }
    try {
      const result = chrome.windows.create(createData, window => {
        finish(window, window?.id ? undefined : chrome.runtime.lastError?.message)
      })
      if (isPromise(result)) {
        void result.then(
          value => {
            const window = isCreatedWindow(value) ? value : undefined
            finish(window, window ? undefined : 'Window creation failed.')
          },
          () => finish(undefined, 'Window creation failed.')
        )
      }
    } catch {
      finish(undefined, 'Window creation failed.')
    }
  })
}

function watchPopupDismissal(windowId: number, dismiss: () => void): () => void {
  let stopped = false
  const onRemoved = (removedId: number) => {
    if (removedId === windowId) dismiss()
  }
  chrome.windows.onRemoved?.addListener(onRemoved)
  const timer =
    typeof chrome.windows.get === 'function'
      ? setInterval(() => {
          if (stopped) return
          void callChrome<chrome.windows.Window>(callback =>
            chrome.windows.get(windowId, callback)
          ).then(window => {
            if (!stopped && !window) dismiss()
          })
        }, 500)
      : undefined
  return () => {
    if (stopped) return
    stopped = true
    if (timer) clearInterval(timer)
    chrome.windows.onRemoved?.removeListener(onRemoved)
  }
}

function createPopupSession(
  window: chrome.windows.Window,
  input: OpenExtensionPromptInput
): ExtensionPromptSession {
  const windowId = window.id
  if (!isWindowId(windowId)) throw promptFailure(input)
  let dismiss = () => {}
  let stopWatching = () => {}
  let watchStopped = false
  let removalStarted = false
  const dismissed = new Promise<void>(resolve => {
    dismiss = () => {
      if (watchStopped) return
      watchStopped = true
      stopWatching()
      resolve()
    }
  })
  stopWatching = watchPopupDismissal(windowId, dismiss)
  return {
    surface: 'popup',
    windowId,
    route: input.route,
    tabId: window.tabs?.[0]?.id,
    dismissed,
    finish() {
      if (!watchStopped) {
        watchStopped = true
        stopWatching()
      }
      if (removalStarted) return
      removalStarted = true
      const removed = chrome.windows.remove(windowId)
      if (isPromise(removed))
        void removed.then(
          () => undefined,
          () => undefined
        )
    }
  }
}

async function openPopup(
  input: OpenExtensionPromptInput,
  anchor: chrome.windows.Window | undefined
): Promise<ExtensionPromptSession> {
  const width = input.width ?? UI_CONFIG.DAPP_WINDOW.WIDTH
  const height = input.height ?? UI_CONFIG.DAPP_WINDOW.HEIGHT
  const { left, top } = popupPosition(anchor, width)
  const createData = (includePosition: boolean): chrome.windows.CreateData => ({
    url: input.popupUrl,
    type: 'popup',
    width,
    height,
    focused: true,
    ...(includePosition && left !== undefined ? { left } : {}),
    ...(includePosition && top !== undefined ? { top } : {})
  })
  let session: ExtensionPromptSession | undefined
  const acceptWindow = (window: chrome.windows.Window) => {
    if (session || !window.id) return
    session = createPopupSession(window, input)
    input.onReady?.(session)
  }
  let created = await createPopupWindow(createData(true), acceptWindow)
  if (
    !session &&
    !created.window?.id &&
    (left !== undefined || top !== undefined) &&
    /bounds|screen space/i.test(created.error ?? chrome.runtime.lastError?.message ?? '')
  ) {
    created = await createPopupWindow(createData(false), acceptWindow)
  }
  if (!session) throw promptFailure(input)
  return session
}

async function openSidePanel(
  input: OpenExtensionPromptInput,
  panel: PanelConnection
): Promise<ExtensionPromptSession> {
  if (!isWindowId(panel.windowId)) throw new SidePanelPromptMissed()
  const windowId = panel.windowId
  const promptId = crypto.randomUUID()
  let dismiss = () => {}
  const dismissed = new Promise<void>(resolve => {
    dismiss = resolve
  })
  const alreadyShowing = routesMatch(panel.route, input.route)
  const prompt: ActiveSidePanelPrompt = {
    promptId,
    route: input.route,
    windowId,
    documentId: panel.documentId,
    matched: alreadyShowing,
    confirmed: alreadyShowing,
    settled: false,
    dismiss
  }
  prompts.set(promptId, prompt)
  try {
    panel.port.postMessage({ type: 'SHOW_PROMPT', promptId, route: input.route })
  } catch {
    prompts.delete(promptId)
    throw new SidePanelPromptMissed()
  }
  if (prompt.settled) throw new SidePanelPromptMissed()
  const session: ExtensionPromptSession = {
    surface: 'side-panel',
    windowId,
    documentId: panel.documentId,
    route: input.route,
    dismissed,
    finish() {
      if (!prompt.settled) {
        prompt.settled = true
        prompts.delete(promptId)
      }
      try {
        panel.port.postMessage({ type: 'FINISH_PROMPT', promptId })
      } catch {
        // The side panel is already gone. Dismissal is tracked separately.
      }
    }
  }
  input.onReady?.(session)
  return session
}

export async function openExtensionPrompt(
  input: OpenExtensionPromptInput
): Promise<ExtensionPromptSession> {
  ensurePromptPortListener()
  const anchor = isWindowId(input.sourceWindowId)
    ? await callChrome<chrome.windows.Window>(callback =>
        chrome.windows.get(input.sourceWindowId as number, callback)
      )
    : await callChrome<chrome.windows.Window>(callback => chrome.windows.getLastFocused(callback))
  const usableAnchor =
    anchor &&
    (!isWindowId(input.sourceWindowId) || anchor.id === input.sourceWindowId) &&
    (!isWindowId(input.sourceWindowId) || anchor.type === 'normal' || anchor.type === 'popup')
      ? anchor
      : undefined
  const sourceWindowId = isWindowId(input.sourceWindowId)
    ? input.sourceWindowId
    : isWindowId(usableAnchor?.id)
      ? usableAnchor.id
      : undefined
  if (sourceWindowId !== undefined) {
    const resolved = await resolveSidePanel(sourceWindowId)
    if (resolved && 'panel' in resolved) {
      try {
        return await openSidePanel(input, resolved.panel)
      } catch (error) {
        // The port closed before the panel could show the prompt. A popup is the
        // only surface in that case. A delivered prompt stays in the side panel.
        if (!(error instanceof SidePanelPromptMissed)) throw error
      }
    }
  }
  return openPopup(input, usableAnchor)
}

export function isAssignedSidePanelPromptSender(
  sender: chrome.runtime.MessageSender,
  session: Pick<ExtensionPromptSession, 'surface' | 'windowId' | 'documentId' | 'route'>
): boolean {
  if (session.surface !== 'side-panel' || !session.documentId) return false
  if (!isSidePanelPageSender(sender)) return false
  const panel = panelsByDocument.get(session.documentId)
  if (!panel) return false
  const senderDocumentId =
    typeof sender.documentId === 'string' && sender.documentId.length > 0
      ? sender.documentId
      : undefined
  // Runtime messages from a side panel can omit documentId, or the port can be
  // created before Chrome assigns one. A different document must not approve.
  if (senderDocumentId && !session.documentId.startsWith('unbound:')) {
    if (senderDocumentId !== session.documentId) return false
  } else if (!senderDocumentId && sender.tab !== undefined) {
    return false
  } else if (senderDocumentId && panelsByDocument.size !== 1) {
    return false
  }
  return [...prompts.values()].some(
    candidate =>
      candidate.windowId === session.windowId &&
      candidate.documentId === session.documentId &&
      candidate.route === session.route &&
      !candidate.settled
  )
}

export function isSidePanelPromptSender(
  sender: chrome.runtime.MessageSender,
  route: string
): boolean {
  return [...prompts.values()].some(
    prompt =>
      prompt.route === route &&
      isAssignedSidePanelPromptSender(sender, { ...prompt, surface: 'side-panel' })
  )
}

export function isActiveSidePanelApprovalSender(sender: chrome.runtime.MessageSender): boolean {
  return [...prompts.values()].some(
    prompt =>
      !prompt.settled &&
      prompt.route.startsWith('/approval') &&
      isAssignedSidePanelPromptSender(sender, { ...prompt, surface: 'side-panel' })
  )
}

export function sidePanelApprovalDocumentMatches(
  sender: chrome.runtime.MessageSender,
  documentId: string
): boolean {
  return [...prompts.values()].some(
    prompt =>
      !prompt.settled &&
      prompt.documentId === documentId &&
      prompt.route.startsWith('/approval') &&
      isAssignedSidePanelPromptSender(sender, { ...prompt, surface: 'side-panel' })
  )
}

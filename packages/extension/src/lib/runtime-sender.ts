export interface RuntimeMessageSenderLike {
  readonly id?: string
  readonly documentId?: string
  readonly documentLifecycle?: string
  readonly origin?: string
  readonly url?: string
  readonly documentUrl?: string
  readonly frameId?: number
  readonly tab?: {
    readonly id?: number
    readonly url?: string
    readonly windowId?: number
  }
}

export type OwnExtensionSenderContext = 'service-worker' | 'offscreen-document' | 'extension-page'

export function parseSenderUrl(value: string | undefined): URL | null {
  if (!value) return null
  try {
    return new URL(value)
  } catch {
    return null
  }
}

function isOwnExtensionUrl(url: URL | null, extensionId: string): url is URL {
  return url?.protocol === 'chrome-extension:' && url.hostname === extensionId
}

export function getOwnExtensionSenderUrl(
  sender: RuntimeMessageSenderLike,
  extensionId: string
): URL | null {
  if (sender.id !== extensionId) return null

  const explicitUrls = [sender.url, sender.documentUrl, sender.tab?.url].filter(
    (value): value is string => typeof value === 'string' && value.length > 0
  )
  if (explicitUrls.length > 0) {
    const parsed = explicitUrls.map(parseSenderUrl)
    if (parsed.some(url => !isOwnExtensionUrl(url, extensionId))) {
      return null
    }
    return parsed[0]
  }

  const originUrl = parseSenderUrl(sender.origin)
  return isOwnExtensionUrl(originUrl, extensionId) ? originUrl : null
}

export function isTrustedExtensionSender(
  sender: RuntimeMessageSenderLike,
  extensionId: string
): boolean {
  return getOwnExtensionSenderUrl(sender, extensionId) !== null
}

export function getOwnExtensionSenderContext(
  sender: RuntimeMessageSenderLike,
  extensionId: string
): OwnExtensionSenderContext | null {
  const url = getOwnExtensionSenderUrl(sender, extensionId)
  if (!url) return null
  if (sender.tab === undefined && url.pathname === '/service-worker-loader.js') {
    return 'service-worker'
  }
  if (sender.tab === undefined && url.pathname === '/src/offscreen/index.html') {
    return 'offscreen-document'
  }
  if (url.pathname === '/index.html') {
    return 'extension-page'
  }
  return null
}

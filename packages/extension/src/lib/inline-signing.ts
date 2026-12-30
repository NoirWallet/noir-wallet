export async function reportInlineSigningFailure(
  tabId: number | undefined,
  error: unknown,
  hostDocumentId?: string
): Promise<void> {
  const raw =
    error instanceof Error && error.message ? error.message : 'Device signing could not start'
  const message = raw.replace(/\s+/g, ' ').trim().slice(0, 300) || 'Device signing could not start'
  if (hostDocumentId) {
    await chrome.runtime.sendMessage({ type: 'INLINE_SIGNING_FAILED', message }).catch(() => {})
    return
  }
  if (tabId === undefined || !Number.isSafeInteger(tabId) || tabId < 0) return
  await chrome.tabs
    .sendMessage(tabId, {
      type: 'INLINE_SIGNING_FAILED',
      message
    })
    .catch(() => {})
}

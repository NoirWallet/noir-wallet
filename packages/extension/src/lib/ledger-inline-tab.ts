export async function reportLedgerInlineFailure(
  tabId: number | undefined,
  error: unknown,
  hostDocumentId?: string
): Promise<void> {
  const raw =
    error instanceof Error && error.message ? error.message : 'Ledger signing could not start'
  const message = raw.replace(/\s+/g, ' ').trim().slice(0, 300) || 'Ledger signing could not start'
  if (hostDocumentId) {
    await chrome.runtime.sendMessage({ type: 'LEDGER_INLINE_FAILED', message }).catch(() => {})
    return
  }
  if (tabId === undefined || !Number.isSafeInteger(tabId) || tabId < 0) return
  await chrome.tabs
    .sendMessage(tabId, {
      type: 'LEDGER_INLINE_FAILED',
      message
    })
    .catch(() => {})
}

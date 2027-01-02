import { DAppManager } from '@/core/dapp/dapp-manager'

export const dappManager = new DAppManager({
  get: keys => chrome.storage.local.get(keys),
  set: items => chrome.storage.local.set(items),
  withLock: async operation =>
    typeof navigator !== 'undefined' && navigator.locks
      ? navigator.locks.request('noir-dapp-authorization', operation)
      : operation()
})

export async function getCurrentTabDAppForWallet() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true })
    return tab ? await dappManager.getSiteForWallet(tab) : null
  } catch (error) {
    console.error('Failed to get current tab dApp:', error)
    return null
  }
}

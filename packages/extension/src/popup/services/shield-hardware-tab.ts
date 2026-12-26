import { isSidePanelSurface } from '@/lib/extension-display-mode'

const HARDWARE_SHIELD_SURFACE = 'hardware-shield'
const HARDWARE_WALLET_SURFACE = 'hardware-wallet'

export function isShieldHardwareTab(search: string): boolean {
  return new URLSearchParams(search).get('surface') === HARDWARE_SHIELD_SURFACE
}

export function isPersistentHardwareWalletSurface(search: string): boolean {
  const surface = new URLSearchParams(search).get('surface')
  return surface === HARDWARE_SHIELD_SURFACE || surface === HARDWARE_WALLET_SURFACE
}

export function canHostLedgerWalletSigning(search = window.location.search): boolean {
  return isSidePanelSurface(search) || isPersistentHardwareWalletSurface(search)
}

export function needsShieldHardwareTab(hardware: boolean): boolean {
  const { search } = window.location
  return hardware && !isSidePanelSurface(search) && !isPersistentHardwareWalletSurface(search)
}

export function needsHardwareWalletTab(ledger: boolean): boolean {
  return needsShieldHardwareTab(ledger)
}

export async function openShieldHardwareTab(path: string): Promise<void> {
  await openPersistentHardwareTab(HARDWARE_SHIELD_SURFACE, path)
}

export async function openHardwareWalletTab(path: string): Promise<void> {
  await openPersistentHardwareTab(HARDWARE_WALLET_SURFACE, path)
}

async function openPersistentHardwareTab(surface: string, path: string): Promise<void> {
  const hash = path.startsWith('#') ? path.slice(1) : path
  await chrome.tabs.create({
    url: chrome.runtime.getURL(`index.html?surface=${surface}#${hash}`)
  })
}

export function currentWalletRoute(): string {
  const hash = window.location.hash.slice(1)
  return hash.startsWith('/') ? hash : `/${hash}`
}

export function walletRouteWithQuery(route: string, key: string, value: string): string {
  const hash = route.startsWith('#') ? route.slice(1) : route
  const normalized = hash.startsWith('/') ? hash : `/${hash}`
  const queryIndex = normalized.indexOf('?')
  const path = queryIndex === -1 ? normalized : normalized.slice(0, queryIndex)
  const params = new URLSearchParams(queryIndex === -1 ? '' : normalized.slice(queryIndex + 1))
  params.set(key, value)
  const query = params.toString()
  return query ? `${path}?${query}` : path
}

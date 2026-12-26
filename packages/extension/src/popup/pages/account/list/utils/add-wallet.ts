import type { AddWalletAction } from '@/popup/components/account/AddWalletContent'
import type { HardwareConnectVendor } from '@/lib/hardware-connect-options'

export type AddWalletNavigation =
  | { readonly type: 'navigate'; readonly path: string }
  | { readonly type: 'hardware'; readonly vendor: HardwareConnectVendor }

export function resolveAddWalletNavigation(
  action: AddWalletAction | undefined
): AddWalletNavigation | null {
  if (action === 'import') return { type: 'navigate', path: '/import-wallet' }
  if (action === 'private-key') return { type: 'navigate', path: '/import-private-key' }
  if (action === 'create') return { type: 'navigate', path: '/add-wallet' }
  if (action === 'ledger' || action === 'keystone') return { type: 'hardware', vendor: action }
  return null
}

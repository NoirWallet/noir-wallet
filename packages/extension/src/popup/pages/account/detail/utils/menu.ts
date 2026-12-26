import type { MessageKey } from '@/i18n'
import type { WalletItem } from '@/types'
import type { DetailCapabilities } from './scope'

export type MenuActionKind =
  | 'zcash-settings'
  | 'account-networks'
  | 'ledger-add-networks'
  | 'export-viewing-key'
  | 'view-seed-phrase'
  | 'export-private-key'
  | 'hardware-type'

export type MenuItemDescriptor = {
  readonly labelKey: MessageKey
  readonly icon: string
  readonly action?: MenuActionKind
  readonly valueKey?: MessageKey
  readonly valueParams?: Readonly<Record<string, string>>
}

export function buildMenuItems(input: {
  readonly wallet?: WalletItem
  readonly capabilities: DetailCapabilities
}): readonly MenuItemDescriptor[] {
  const { wallet, capabilities } = input
  const items: Array<MenuItemDescriptor | null> = [
    capabilities.zcashEnabled
      ? {
          labelKey: 'portfolio.zcashSettings',
          icon: 'lucide:settings',
          action: 'zcash-settings'
        }
      : null,
    capabilities.isLedgerWallet
      ? {
          labelKey: 'account.addNetworks',
          icon: 'lucide:hard-drive',
          action: 'ledger-add-networks'
        }
      : wallet && !capabilities.isHardwareWallet && wallet.keySource !== 'private-key'
        ? {
            labelKey: 'settings.networks',
            icon: 'lucide:network',
            action: 'account-networks'
          }
        : null,
    capabilities.canExportViewingKey
      ? {
          labelKey: 'account.exportViewingKey',
          icon: 'lucide:key-round',
          action: 'export-viewing-key'
        }
      : null,
    capabilities.isHardwareWallet
      ? {
          labelKey: 'account.walletType',
          icon: 'lucide:hard-drive',
          valueKey: 'account.hardwareType',
          valueParams: {
            vendor: capabilities.hardwareVendor === 'ledger' ? 'Ledger' : 'Keystone'
          }
        }
      : wallet && wallet.keySource !== 'private-key'
        ? {
            labelKey: 'account.seedPhrase',
            icon: 'lucide:panel-left',
            action: 'view-seed-phrase'
          }
        : null,
    capabilities.showPrivateKey
      ? {
          labelKey: 'account.privateKeyMenu',
          icon: 'lucide:key-round',
          action: 'export-private-key'
        }
      : null
  ]
  return items.filter(item => item !== null)
}

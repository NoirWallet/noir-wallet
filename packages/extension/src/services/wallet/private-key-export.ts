import { detectPrivateKeyImport } from '@/core/keyring/application/private-key-import-detection'
import { nearAccessKeyMessages } from '@/i18n/messages/near-access-key'
import type {
  AccountNetworkView,
  AccountNetworksView
} from '@/services/account/account-networks-client'

export type PrivateKeyExportFormat = 'hex' | 'wif' | 'base58' | 'near_ed25519' | 'near_ml_dsa_65'

export type PrivateKeyFooterAction = 'reveal' | 'manage'

const revealFamilies = new Set<AccountNetworkView['chain']['family']>(['evm', 'bitcoin', 'solana'])

export function privateKeyExportCatalog(account: AccountNetworksView | undefined) {
  const hardware = account?.walletSource.kind === 'hardware'
  const networks =
    account?.networks.filter(
      ({ chain }) => chain.family === 'near' || (!hardware && revealFamilies.has(chain.family))
    ) ?? []
  return { hardware, networks }
}

export function privateKeyFooterAction(input: {
  readonly hardware: boolean
  readonly family: string | undefined
}): PrivateKeyFooterAction {
  if (input.hardware || input.family === 'near') return 'manage'
  return 'reveal'
}

export function defaultPrivateKeyExportChainId(
  networks: readonly { readonly chain: { readonly id: string; readonly family: string } }[],
  requestedChain: string | null
): string {
  if (requestedChain === 'near') {
    const near = networks.find(network => network.chain.family === 'near')
    if (near) return near.chain.id
  }
  return networks[0]?.chain.id ?? ''
}

function isNearAccessKeyCopyKey(value: string): value is keyof typeof nearAccessKeyMessages {
  return Object.prototype.hasOwnProperty.call(nearAccessKeyMessages, value)
}

export function privateKeyManageErrorMessage(messageKey: string): string {
  if (messageKey === 'incorrectPassword') return 'Incorrect password. Please try again.'
  if (isNearAccessKeyCopyKey(messageKey)) return nearAccessKeyMessages[messageKey][0]
  return 'Could not complete this request'
}

export function isValidPrivateKeyExport(
  family: AccountNetworkView['chain']['family'],
  value: Readonly<{ privateKey?: unknown; format?: unknown }>
): value is Readonly<{ privateKey: string; format: PrivateKeyExportFormat }> {
  if (typeof value.privateKey !== 'string') return false
  switch (family) {
    case 'evm':
      return value.format === 'hex' && /^0x[0-9a-f]{64}$/.test(value.privateKey)
    case 'bitcoin':
      return value.format === 'wif' && /^[1-9A-HJ-NP-Za-km-z]{51,52}$/.test(value.privateKey)
    case 'solana':
      return value.format === 'base58' && /^[1-9A-HJ-NP-Za-km-z]{87,88}$/.test(value.privateKey)
    case 'near':
      return (
        (value.format === 'near_ed25519' &&
          /^ed25519:[1-9A-HJ-NP-Za-km-z]{87,88}$/.test(value.privateKey)) ||
        (value.format === 'near_ml_dsa_65' &&
          detectPrivateKeyImport(value.privateKey)?.format === 'near-ml-dsa-65')
      )
    default:
      return false
  }
}

export function getPrivateKeyExportErrorMessage(reason: unknown): string {
  const message = reason instanceof Error ? reason.message : String(reason)
  if (/credential envelope authentication failed|incorrect password/i.test(message)) {
    return 'Incorrect password. Please try again.'
  }
  return message || 'Private-key export failed'
}

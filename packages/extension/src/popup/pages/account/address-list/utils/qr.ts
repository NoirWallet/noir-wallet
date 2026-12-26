import type {
  AccountNetworkAddressView,
  AccountNetworkView
} from '@/services/account/account-networks-client'
import { zcashAddressSource } from '@/services/account/account-network-presentation'

export type AddressQrTarget = {
  readonly network: AccountNetworkView
  readonly address: AccountNetworkAddressView
  readonly displayName?: string
  readonly confidential?: boolean
}

export type PrivateAddressAction = {
  readonly address: string
  readonly qrTarget?: AddressQrTarget
  readonly copyKey?: string
}

export function isQuantumSafeQr(target: AddressQrTarget | null): boolean {
  return target !== null && zcashAddressSource(target.address) === 'bonsai'
}

export function qrDialogOpen(target: AddressQrTarget | null, bonsai: string | undefined): boolean {
  if (!target) return false
  return !isQuantumSafeQr(target) || target.address.value === bonsai
}

export function receiveFocusedChainId(
  target: AddressQrTarget | null,
  routeChainId: string | null
): string | undefined {
  const chainId = target && !target.displayName ? target.network.chain.id : routeChainId
  return chainId ?? undefined
}

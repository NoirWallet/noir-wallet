import { parseZcashAddress } from '@/core/address-book/address-book'
import { getZcashChainId } from '@/core/chains/registry'
import {
  isCanonicalNearAccountId,
  isNonZeroEvmAddress
} from '@/services/clients/near-intents/address'
import type { Network } from '@/types'

export function isValidExternalRecipient(
  address: string,
  destinationChainId: string,
  network: Network
): boolean {
  if (destinationChainId === getZcashChainId(network)) {
    try {
      return parseZcashAddress(address, network).address === address
    } catch {
      return false
    }
  }
  if (destinationChainId.startsWith('near:')) return isCanonicalNearAccountId(address)
  return isNonZeroEvmAddress(address)
}

export function externalRecipientsMatch(
  left: string,
  right: string,
  destinationChainId: string,
  network: Network
): boolean {
  return destinationChainId === getZcashChainId(network) || destinationChainId.startsWith('near:')
    ? left === right
    : left.toLowerCase() === right.toLowerCase()
}

import { isAddress } from 'viem'
import { parseZcashAddress } from '@/core/address-book/address-book'
import { parseNearAccountId } from '@/core/chains/near/identifiers'
import { getZcashChainId, parseChainId } from '@/core/chains/registry'
import { parseSolanaPublicKey } from '@/core/chains/solana/identifiers'
import type { ConfidentialFundingPurpose } from '@/core/services/confidential-funding'
import { hasTransparentIncludingUnifiedEncoding } from '@/core/zcash/address'
import type { Network } from '@/types'

function isCanonicalNearAccount(address: string): boolean {
  try {
    return parseNearAccountId(address) === address
  } catch {
    return false
  }
}

export function isValidExternalRecipient(
  address: unknown,
  destinationChainId: string,
  network: Network,
  purpose?: ConfidentialFundingPurpose
): boolean {
  if (typeof address !== 'string') return false
  if (destinationChainId === getZcashChainId(network)) {
    if (purpose === 'native-zec-swap' && hasTransparentIncludingUnifiedEncoding(address, network))
      return true
    try {
      return parseZcashAddress(address, network).address === address
    } catch {
      return false
    }
  }
  if (destinationChainId.startsWith('near:')) return isCanonicalNearAccount(address)
  if (parseChainId(destinationChainId).namespace === 'solana') {
    try {
      return parseSolanaPublicKey(address) === address
    } catch {
      return false
    }
  }
  return isAddress(address) && !/^0x0{40}$/i.test(address)
}

export function externalRecipientsMatch(
  left: string,
  right: string,
  destinationChainId: string,
  network: Network
): boolean {
  return destinationChainId === getZcashChainId(network) ||
    destinationChainId.startsWith('near:') ||
    parseChainId(destinationChainId).namespace === 'solana'
    ? left === right
    : left.toLowerCase() === right.toLowerCase()
}

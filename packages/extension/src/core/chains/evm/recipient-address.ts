import { isAddress } from 'viem'

/**
 * Checks an EVM address a person typed or pasted. Mixed-case input carries an EIP-55 checksum,
 * so a wrong character is caught here; single-case input carries none and stays accepted.
 */
export function isEvmRecipientAddress(value: string): boolean {
  return isAddress(value) || /^0x[0-9A-F]{40}$/.test(value)
}

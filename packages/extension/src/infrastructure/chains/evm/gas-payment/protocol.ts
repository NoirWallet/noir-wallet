import { EVM_GAS_PAYMENT_PROTOCOL } from '@/config/evm-gas-payment'

export { EVM_GAS_PAYMENT_PROTOCOL }

export type DelegationState = 'none' | 'ours' | 'other' | 'contract'

const DESIGNATOR_PREFIX = '0xef0100'
const ADDRESS_HEX_LENGTH = 40

export interface ParsedDelegationCode {
  readonly state: DelegationState
  /** Present when the account already has an EIP-7702 delegation designator. */
  readonly delegate?: `0x${string}`
}

function isHexAddress(value: string): value is `0x${string}` {
  return /^0x[0-9a-fA-F]{40}$/.test(value)
}

/**
 * `0x` is an EOA. `0xef0100 || delegate` is a 7702 designator.
 * Any other bytecode, including a truncated designator, is a contract.
 */
export function parseDelegationCode(
  code: string,
  delegateAddress: string = EVM_GAS_PAYMENT_PROTOCOL.delegate
): ParsedDelegationCode {
  if (!isHexAddress(delegateAddress)) throw new Error('Invalid sponsored delegation address')
  const normalized = code.toLowerCase()
  if (normalized === '0x' || normalized === '0x0') {
    return Object.freeze({ state: 'none' })
  }
  if (!/^0x(?:[0-9a-f]{2})+$/.test(normalized)) {
    throw new Error('Invalid EVM delegation code')
  }
  const expected = `${DESIGNATOR_PREFIX}${delegateAddress.slice(2).toLowerCase()}`
  if (normalized === expected) {
    return Object.freeze({
      state: 'ours',
      delegate: delegateAddress as `0x${string}`
    })
  }
  const designatorLength = DESIGNATOR_PREFIX.length + ADDRESS_HEX_LENGTH
  if (normalized.startsWith(DESIGNATOR_PREFIX) && normalized.length === designatorLength) {
    return Object.freeze({
      state: 'other',
      delegate: `0x${normalized.slice(DESIGNATOR_PREFIX.length)}` as `0x${string}`
    })
  }
  return Object.freeze({ state: 'contract' })
}

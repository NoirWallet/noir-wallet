import { registeredCredentials } from './hardware-capabilities'

export const HARDWARE_CHAIN_CAPABILITIES = Object.freeze([
  'zcash',
  'bitcoin',
  'evm',
  'solana',
  'tron',
  'near'
] as const)

export const KEYSTONE_FIRMWARE_PROFILES = Object.freeze([
  'cypherpunk',
  'multi-coin',
  'bitcoin-only'
] as const)

export type HardwareChainCapability = (typeof HARDWARE_CHAIN_CAPABILITIES)[number]
export type KeystoneFirmwareProfile = (typeof KEYSTONE_FIRMWARE_PROFILES)[number]

export interface HardwareCredentialMetadata {
  readonly vendor: string
  readonly firmwareProfile: string
  readonly capabilities: readonly HardwareChainCapability[]
}

export function readHardwarePrincipal(
  device: Pick<HardwareCredentialMetadata, 'vendor'> | undefined,
  principal: unknown
): 'evm' | 'near' | undefined {
  if (
    device &&
    device.vendor !== 'ledger' &&
    !registeredCredentials(device.vendor)?.preservesPrincipal
  )
    return undefined
  return principal === 'evm' || principal === 'near' ? principal : undefined
}

const capabilitySet = new Set<HardwareChainCapability>(HARDWARE_CHAIN_CAPABILITIES)

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function hasExactKeys(value: Record<string, unknown>, expected: readonly string[]): boolean {
  const actual = Object.keys(value)
  return (
    actual.length === expected.length &&
    expected.every(key => Object.prototype.hasOwnProperty.call(value, key))
  )
}

function parseMetadataString(value: unknown, label: string, maxLength = 64): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLength ||
    value.trim() !== value
  ) {
    throw new Error(`Invalid hardware ${label}`)
  }
  return value
}

export function parseHardwareCredentialMetadata(value: unknown): HardwareCredentialMetadata {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ['vendor', 'firmwareProfile', 'capabilities']) ||
    !Array.isArray(value.capabilities) ||
    value.capabilities.length === 0 ||
    value.capabilities.length > HARDWARE_CHAIN_CAPABILITIES.length
  ) {
    throw new Error('Invalid hardware credential metadata')
  }
  const capabilities = value.capabilities.map(capability => {
    if (
      typeof capability !== 'string' ||
      !capabilitySet.has(capability as HardwareChainCapability)
    ) {
      throw new Error('Invalid hardware chain capability')
    }
    return capability as HardwareChainCapability
  })
  if (
    new Set(capabilities).size !== capabilities.length ||
    capabilities.some(
      (capability, index) =>
        HARDWARE_CHAIN_CAPABILITIES.indexOf(capability) <=
        HARDWARE_CHAIN_CAPABILITIES.indexOf(capabilities[index - 1])
    )
  ) {
    throw new Error('Hardware chain capabilities must be unique and canonical')
  }

  const vendor = parseMetadataString(value.vendor, 'vendor')
  const firmwareProfile = parseMetadataString(value.firmwareProfile, 'firmware profile')
  if (
    vendor === 'keystone' &&
    !KEYSTONE_FIRMWARE_PROFILES.includes(firmwareProfile as KeystoneFirmwareProfile)
  ) {
    throw new Error('Invalid Keystone firmware profile')
  }
  if (
    vendor === 'ledger' &&
    ((firmwareProfile !== 'zcash' && firmwareProfile !== 'multi-app') ||
      (firmwareProfile === 'zcash' && (capabilities.length !== 1 || capabilities[0] !== 'zcash')) ||
      capabilities.includes('tron'))
  ) {
    throw new Error('Invalid Ledger firmware capability binding')
  }
  return Object.freeze({
    vendor,
    firmwareProfile,
    capabilities: Object.freeze(capabilities)
  })
}

export function hardwareCredentialMetadataEquals(
  left: HardwareCredentialMetadata,
  right: HardwareCredentialMetadata
): boolean {
  return (
    left.vendor === right.vendor &&
    left.firmwareProfile === right.firmwareProfile &&
    left.capabilities.length === right.capabilities.length &&
    left.capabilities.every((capability, index) => capability === right.capabilities[index])
  )
}

type LedgerConfidentialPrincipal = 'near' | 'evm'
function principalFromCapabilities(
  capabilities: readonly string[],
  preferNear: boolean
): LedgerConfidentialPrincipal | null {
  if (preferNear) {
    if (capabilities.includes('near')) return 'near'
    if (capabilities.includes('evm')) return 'evm'
    return null
  }
  if (capabilities.includes('evm')) return 'evm'
  if (capabilities.includes('near')) return 'near'
  return null
}

/**
 * Keep a Ledger Confidential principal across create and chain append.
 * `priorCapabilities === null` means create, not append. An already stored
 * principal wins. An append to a wallet that has no stored field freezes
 * today's capability rule before the new chains are written.
 */
export function retainLedgerConfidentialPrincipal(
  existing: LedgerConfidentialPrincipal | null | undefined,
  priorCapabilities: readonly string[] | null,
  incomingCapabilities: readonly string[]
): LedgerConfidentialPrincipal | null {
  if (existing === 'evm' || existing === 'near') return existing
  if (priorCapabilities !== null) {
    const legacy = principalFromCapabilities(priorCapabilities, true)
    if (legacy !== null) return legacy
  }
  return principalFromCapabilities(incomingCapabilities, false)
}

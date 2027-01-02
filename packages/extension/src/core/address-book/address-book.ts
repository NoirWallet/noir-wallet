import type { Network } from '@/types'
import { ZCASH_CHAIN_IDS } from '@/core/chains/registry/chain-ids'
import {
  ADDRESS_BOOK_MAX_CONTACTS,
  ADDRESS_BOOK_MAX_NAME_LENGTH,
  ContactValidationError
} from './validation'
import {
  getAddressBookCapability,
  getAddressBookFamily,
  isAddressBookFamily,
  type AddressBookFamily
} from './chain-capabilities'

export { parseZcashAddress } from '@/core/zcash/address'
export {
  ALL_EVM_NETWORKS_CHAIN_ID,
  ALL_EVM_NETWORKS_NAME,
  supportsPublicRecipient
} from './chain-capabilities'

export const ADDRESS_BOOK_SCHEMA_VERSION = 2 as const
export { ADDRESS_BOOK_MAX_CONTACTS, ADDRESS_BOOK_MAX_NAME_LENGTH, ContactValidationError }

export interface AddressBookContact {
  readonly id: string
  readonly schemaVersion: typeof ADDRESS_BOOK_SCHEMA_VERSION
  readonly chainId: string
  readonly chainFamily: AddressBookFamily
  readonly network: Network
  readonly networkName: string
  readonly address: string
  readonly normalizedAddress: string
  readonly addressScheme: string
  readonly name: string
  readonly addedAt: number
  readonly updatedAt: number
  readonly znsName?: string
}

export interface CreateAddressBookContactInput {
  readonly chainId: string
  readonly chainFamily: AddressBookContact['chainFamily']
  readonly network: Network
  readonly networkName: string
  readonly address: string
  readonly name: string
  readonly addedAt?: number
  readonly updatedAt?: number
  readonly znsName?: string
}

export interface LegacyContactMigrationResult {
  readonly contacts: readonly AddressBookContact[]
  readonly skippedCount: number
}

function parseContactName(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Contact name must be a string')
  const name = value.trim().replace(/\s+/g, ' ')
  if (
    name.length === 0 ||
    name.length > ADDRESS_BOOK_MAX_NAME_LENGTH ||
    /[\u0000-\u001f\u007f]/.test(name)
  ) {
    throw new ContactValidationError('name')
  }
  return name
}

function parseNetworkName(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Network name must be a string')
  const name = value.trim()
  if (name.length === 0 || name.length > 128) throw new Error('Invalid network name')
  return name
}

function parseTimestamp(value: unknown, label: string, fallback?: number): number {
  if (Number.isSafeInteger(value) && (value as number) >= 0) return value as number
  if (fallback !== undefined) return fallback
  throw new Error(`Invalid ${label}`)
}

function parseZnsName(value: unknown): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error('Invalid ZNS name')
  const name = value.trim()
  if (name.length === 0 || name.length > 255 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new Error('Invalid ZNS name')
  }
  return name
}

export function normalizeAddressBookAddress(chainId: string, address: string): string {
  const family = getAddressBookFamily(chainId)
  return (family && getAddressBookCapability(family).normalizeAddress?.(address)) ?? address
}

export function createAddressBookContact(
  input: CreateAddressBookContactInput,
  now = Date.now()
): AddressBookContact {
  if (!isAddressBookFamily(input.chainFamily)) throw new Error('Invalid address book contact')
  const capability = getAddressBookCapability(input.chainFamily)
  const chain = capability.getNetwork(input.chainId, input.network)
  if (!chain || getAddressBookFamily(input.chainId) !== input.chainFamily) {
    throw capability.invalidNetworkError()
  }
  const { address, scheme: addressScheme } = capability.parseAddress(
    input.address,
    input.chainId,
    input.network
  )
  const normalizedAddress = capability.normalizeAddress?.(address) ?? address
  const addedAt = parseTimestamp(input.addedAt, 'contact addedAt', now)
  const updatedAt = parseTimestamp(input.updatedAt, 'contact updatedAt', addedAt)
  const znsName = parseZnsName(input.znsName)
  const networkName = parseNetworkName(input.networkName)
  if (networkName !== chain.name) {
    throw new Error('Contact network name does not match its chain')
  }
  return Object.freeze({
    id: `${input.chainId}:${normalizedAddress}`,
    schemaVersion: ADDRESS_BOOK_SCHEMA_VERSION,
    chainId: input.chainId,
    chainFamily: input.chainFamily,
    network: input.network,
    networkName,
    address,
    normalizedAddress,
    addressScheme,
    name: parseContactName(input.name),
    addedAt,
    updatedAt,
    ...(znsName ? { znsName } : {})
  })
}

export function parseAddressBookContact(value: unknown): AddressBookContact {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Invalid address book contact')
  }
  const contact = value as Record<string, unknown>
  if (contact.schemaVersion !== ADDRESS_BOOK_SCHEMA_VERSION) {
    throw new Error('Unsupported address book contact version')
  }
  if (
    typeof contact.chainId !== 'string' ||
    !isAddressBookFamily(contact.chainFamily) ||
    (contact.network !== 'mainnet' && contact.network !== 'testnet') ||
    typeof contact.address !== 'string'
  ) {
    throw new Error('Invalid address book contact')
  }
  const parsed = createAddressBookContact({
    chainId: contact.chainId,
    chainFamily: contact.chainFamily,
    network: contact.network,
    networkName: contact.networkName as string,
    address: contact.address,
    name: contact.name as string,
    addedAt: contact.addedAt as number,
    updatedAt: contact.updatedAt as number,
    znsName: contact.znsName as string | undefined
  })
  if (
    contact.id !== parsed.id ||
    contact.normalizedAddress !== parsed.normalizedAddress ||
    contact.addressScheme !== parsed.addressScheme
  ) {
    throw new Error('Address book contact integrity check failed')
  }
  return parsed
}

export function parseAddressBookContacts(value: unknown): readonly AddressBookContact[] {
  if (!Array.isArray(value) || value.length > ADDRESS_BOOK_MAX_CONTACTS) {
    throw new Error('Invalid address book contact list')
  }
  const contacts = value.map(parseAddressBookContact)
  if (new Set(contacts.map(contact => contact.id)).size !== contacts.length) {
    throw new Error('Duplicate address book contact')
  }
  return Object.freeze(contacts)
}

export function selectAddressBookContactsForChain(
  contacts: readonly AddressBookContact[],
  chainId: string,
  network: Network
): readonly AddressBookContact[] {
  const scoped = contacts.filter(contact => contact.chainId === chainId)
  const family = getAddressBookFamily(chainId)
  const sharedScope = family && getAddressBookCapability(family).sharedScope
  if (!sharedScope || sharedScope.chainId === chainId) return scoped
  const scopedAddresses = new Set(scoped.map(contact => contact.normalizedAddress))
  return [
    ...scoped,
    ...contacts.filter(
      contact =>
        contact.chainId === sharedScope.chainId &&
        contact.network === network &&
        !scopedAddresses.has(contact.normalizedAddress)
    )
  ]
}

function inferLegacyZcashNetwork(address: string): Network | null {
  if (/^(utest1|ztestsapling|tm|t2)/.test(address)) return 'testnet'
  if (/^(u1|zs|t1|t3)/.test(address)) return 'mainnet'
  return null
}

export function migrateLegacyContacts(value: unknown): LegacyContactMigrationResult {
  if (!Array.isArray(value)) return Object.freeze({ contacts: Object.freeze([]), skippedCount: 0 })
  const migrated = new Map<string, AddressBookContact>()
  let skippedCount = 0
  for (const entry of value.slice(0, ADDRESS_BOOK_MAX_CONTACTS)) {
    try {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        throw new Error('Invalid legacy contact')
      }
      const legacy = entry as Record<string, unknown>
      if (typeof legacy.address !== 'string') throw new Error('Invalid legacy address')
      const network = inferLegacyZcashNetwork(legacy.address)
      if (!network) throw new Error('Ambiguous legacy address')
      const chainId = ZCASH_CHAIN_IDS[network]
      const chain = getAddressBookCapability('zcash').getNetwork(chainId, network)
      if (!chain) throw new Error('Invalid legacy contact network')
      const contact = createAddressBookContact({
        chainId,
        chainFamily: 'zcash',
        network,
        networkName: chain.name,
        address: legacy.address,
        name: legacy.name as string,
        addedAt: legacy.addedAt as number,
        znsName: legacy.znsName as string | undefined
      })
      migrated.set(contact.id, contact)
    } catch {
      skippedCount += 1
    }
  }
  skippedCount += Math.max(0, value.length - ADDRESS_BOOK_MAX_CONTACTS)
  return Object.freeze({ contacts: Object.freeze([...migrated.values()]), skippedCount })
}

export function readLegacyContactsStorage(value: unknown): unknown[] {
  if (typeof value !== 'string') return []
  try {
    const parsed = JSON.parse(value) as unknown
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return []
    const state = (parsed as Record<string, unknown>).state
    if (typeof state !== 'object' || state === null || Array.isArray(state)) return []
    const contacts = (state as Record<string, unknown>).contacts
    return Array.isArray(contacts) ? contacts : []
  } catch {
    return []
  }
}

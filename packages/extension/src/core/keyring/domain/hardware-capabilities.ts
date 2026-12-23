import { isDevelopmentBuild } from '@/config/build-channel'
import type { HardwareChainCapability } from './hardware-credential'
import type { StoredHardwareCredential } from '@/core/wallet/hardware-wallet-data'
import type { DeriveBitcoinAddressInput, DerivedBitcoinAddress } from '@/core/chains/bitcoin'
import type { ChainAccount } from '@/core/accounts/domain'

type HardwareOperations = Readonly<{
  transaction?: boolean
  message?: boolean
  typedData?: 'released' | 'development'
  contract?: 'released' | 'development'
  privateAccount?: boolean | 'development'
  transparent?: boolean
  legacyProfile?: string
  requiresRedactedPczt?: boolean
  pcztFormat?: 'ledger' | 'keystone'
  accountDiscovery?: boolean
  accessKey?: boolean
  delegateAction?: boolean
  transfer?: 'inline' | 'qr'
}>

export type HardwareProfile = Readonly<Partial<Record<HardwareChainCapability, HardwareOperations>>>

export function hardwarePrivateEnabled(operations: HardwareOperations): boolean {
  return (
    operations.privateAccount === true ||
    (operations.privateAccount === 'development' && isDevelopmentBuild())
  )
}

export const hardwareProfiles = {
  ledger: {
    evm: {
      transaction: true,
      message: true,
      typedData: 'released',
      contract: 'released',
      privateAccount: true,
      transfer: 'inline'
    },
    near: {
      transaction: true,
      message: true,
      accessKey: true,
      delegateAction: false,
      privateAccount: 'development'
    },
    solana: { transaction: true },
    bitcoin: { transaction: true, message: true, accountDiscovery: true, transfer: 'inline' },
    zcash: {
      transaction: true,
      transparent: true,
      legacyProfile: 'zcash',
      pcztFormat: 'ledger',
      requiresRedactedPczt: true
    }
  },
  keystone: {
    evm: {
      transaction: true,
      message: true,
      typedData: 'development',
      contract: 'development',
      privateAccount: true,
      transfer: 'qr'
    },
    near: {},
    solana: {},
    tron: {},
    bitcoin: { transaction: true, transfer: 'qr' },
    zcash: {
      transaction: true,
      transparent: false,
      legacyProfile: 'cypherpunk',
      pcztFormat: 'keystone'
    }
  }
} as const satisfies Record<string, HardwareProfile>

interface HardwareCredentialAdapter {
  readonly preservesPrincipal?: boolean
  parse(record: Record<string, unknown>): StoredHardwareCredential
  evmPublicKey?(credential: StoredHardwareCredential, path: string, address: string): string
  deriveBitcoinAddress?(
    credential: StoredHardwareCredential,
    account: ChainAccount,
    input: DeriveBitcoinAddressInput,
    network: 'mainnet' | 'testnet'
  ): DerivedBitcoinAddress
}
const adapters = new Map<
  string,
  { profile: HardwareProfile; credentials?: HardwareCredentialAdapter }
>()

export function registerHardwareProfile(
  vendor: string,
  profile: HardwareProfile,
  credentials?: HardwareCredentialAdapter
) {
  if (!/^[a-z][a-z0-9-]{0,63}$/i.test(vendor) || adapters.has(vendor))
    throw new Error('Invalid or duplicate hardware adapter')
  const entries = Object.entries(profile).map(([family, capabilities]) => [
    family,
    Object.freeze({ ...capabilities })
  ])
  adapters.set(vendor, {
    profile: Object.freeze(Object.fromEntries(entries)),
    credentials: credentials && Object.freeze({ ...credentials })
  })
}

export function registeredCredentials(vendor: string) {
  return adapters.get(vendor)?.credentials
}

for (const [vendor, profile] of Object.entries(hardwareProfiles))
  registerHardwareProfile(vendor, profile)

type DeviceFor<Family extends HardwareChainCapability> = {
  [Vendor in keyof typeof hardwareProfiles]: (typeof hardwareProfiles)[Vendor] extends Record<
    Family,
    HardwareOperations
  >
    ? Vendor
    : never
}[keyof typeof hardwareProfiles]
export type EvmDeviceVendor = DeviceFor<'evm'>
export type ZcashDeviceVendor = DeviceFor<'zcash'>
export function zcashDeviceOperations(vendor: ZcashDeviceVendor) {
  const operations = deviceOperations(vendor, 'zcash')
  if (!operations?.pcztFormat || !operations.legacyProfile)
    throw new Error('Unsupported Zcash signing device')
  return {
    ...operations,
    pcztFormat: operations.pcztFormat,
    legacyProfile: operations.legacyProfile
  }
}
export function isZcashHardwareKeySource(value: unknown): value is ZcashDeviceVendor {
  return !!deviceOperations(value, 'zcash')?.pcztFormat
}
export type DeviceFacts = Readonly<{ vendor: string; capabilities: readonly string[] }>

export function deviceOperations(vendor: unknown, family: string): HardwareOperations | undefined {
  const chains: Readonly<Record<string, HardwareOperations>> | undefined =
    typeof vendor === 'string' ? adapters.get(vendor)?.profile : undefined
  return chains && Object.prototype.hasOwnProperty.call(chains, family) ? chains[family] : undefined
}

export function hardwareOperations(device: DeviceFacts | undefined, family: string) {
  if (!Array.isArray(device?.capabilities) || !device.capabilities.includes(family))
    return undefined
  return deviceOperations(device.vendor, family)
}

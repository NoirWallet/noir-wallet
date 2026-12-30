import '@/lib/buffer-polyfill'
import { secp256k1 } from '@noble/curves/secp256k1'
import { HDKey } from '@scure/bip32'
import { Buffer } from 'buffer'
import { networks, payments } from 'bitcoinjs-lib'
import { publicKeyToAddress } from 'viem/accounts'
import {
  parseHardwareIncognitoBindings,
  type HardwareIncognitoBinding
} from './hardware-incognito-binding'
import { parseSolanaPublicKey } from '@/core/chains/solana/identifiers'
import {
  nearImplicitAccountIdFromPublicKey,
  parseNearAccountId,
  parseNearPublicKey
} from '@/core/chains/near/identifiers'
import {
  validateLedgerEvmDerivationPath,
  validateLedgerNearDerivationPath,
  validateLedgerSolanaDerivationPath
} from './ledger-derivation-path'

export const LEDGER_MULTICHAIN_HARDWARE_CREDENTIAL_SCHEMA_VERSION = 3 as const
export const LEDGER_CHAIN_FAMILIES = Object.freeze([
  'zcash',
  'bitcoin',
  'evm',
  'solana',
  'near'
] as const)
export type LedgerChainFamily = (typeof LEDGER_CHAIN_FAMILIES)[number]
interface LedgerAccountBase {
  readonly accountIndex: number
  readonly derivationPath: string
  readonly alignedIndex?: number
}
export type LedgerPublicAccount = LedgerAccountBase &
  (
    | { readonly family: 'evm'; readonly publicKey: string; readonly address: string }
    | {
        readonly family: 'bitcoin'
        readonly network: 'mainnet' | 'testnet'
        readonly xpub: string
        readonly masterFingerprintHex: string
        readonly publicKey: string
        readonly address: string
      }
    | { readonly family: 'solana'; readonly publicKey: string; readonly address: string }
    | {
        readonly family: 'near'
        readonly publicKey: string
        readonly address: string
        readonly nearAccountId?: string
      }
    | {
        readonly family: 'zcash'
        readonly network: 'mainnet' | 'testnet'
        readonly ufvk: string
        readonly accountHdIndex: number
        readonly birthdayHeight?: number
      }
  )

export function ledgerNearChainIdentity(account: {
  readonly address: string
  readonly nearAccountId?: string
}): string {
  return account.nearAccountId ?? account.address
}

export function ledgerNearImportedAccountIds(
  credential:
    | { readonly schemaVersion: 2 }
    | {
        readonly schemaVersion: 3
        readonly accountExport: { readonly accounts: readonly LedgerPublicAccount[] }
      }
    | undefined
): ReadonlySet<string> {
  if (!credential || credential.schemaVersion !== 3) return new Set()
  return new Set(
    credential.accountExport.accounts.flatMap(account =>
      account.family === 'near' ? [ledgerNearChainIdentity(account)] : []
    )
  )
}

const LEDGER_INCREMENT_NAME = /^Ledger Wallet [1-9][0-9]*$/

export interface LedgerNewAccountNameInput {
  readonly requestedName: string
  readonly importAccounts: readonly LedgerPublicAccount[]
}

function ledgerImportFamilies(
  accounts: readonly LedgerPublicAccount[]
): ReadonlySet<LedgerPublicAccount['family']> {
  return new Set(accounts.map(account => account.family))
}

function ledgerSingleChainAddress(accounts: readonly LedgerPublicAccount[]): string | null {
  const first = accounts[0]
  if (!first || first.family === 'zcash' || first.family === 'near') return null
  return first.address
}

export function ledgerNewAccountDisplayName(
  index: number,
  accounts: readonly LedgerPublicAccount[],
  input?: LedgerNewAccountNameInput
): string {
  const first = accounts[0]
  if (first?.family === 'near' && accounts.every(account => account.family === 'near')) {
    return ledgerNearChainIdentity(first)
  }
  const importAccounts = input?.importAccounts ?? accounts
  const families = ledgerImportFamilies(importAccounts)
  if (!input) return `Account ${index + 1}`
  if (families.size !== 1) return input.requestedName
  const address = ledgerSingleChainAddress(accounts)
  if (
    address &&
    (input.requestedName === address || LEDGER_INCREMENT_NAME.test(input.requestedName))
  ) {
    return address
  }
  return input.requestedName
}

export function ledgerPublicAccountIdentity(account: LedgerPublicAccount): string {
  return `${account.family}:${account.accountIndex}:${'network' in account ? account.network : ''}`
}

export function ledgerPublicAccountEquals(
  left: LedgerPublicAccount,
  right: LedgerPublicAccount
): boolean {
  return (
    ledgerPublicAccountIdentity(left) === ledgerPublicAccountIdentity(right) &&
    JSON.stringify(left) === JSON.stringify(right)
  )
}

/** Chain identity of one device account. alignedIndex is shared-account metadata, so a fresh export still matches a stored account. */
export function ledgerAccountIdentity(account: LedgerPublicAccount): string {
  return JSON.stringify(
    account.family === 'zcash'
      ? [account.family, account.derivationPath, account.network, account.ufvk]
      : account.family === 'bitcoin'
        ? [
            account.family,
            account.derivationPath,
            account.network,
            account.xpub,
            account.masterFingerprintHex,
            account.address,
            account.publicKey
          ]
        : [account.family, account.derivationPath, account.address, account.publicKey]
  )
}
export interface LedgerMultichainHardwareCredential {
  readonly incognitoBindings?: readonly HardwareIncognitoBinding[]
  readonly schemaVersion: typeof LEDGER_MULTICHAIN_HARDWARE_CREDENTIAL_SCHEMA_VERSION
  readonly vendor: 'ledger'
  readonly firmwareProfile: 'multi-app'
  readonly capabilities: readonly LedgerChainFamily[]
  readonly accountExport: {
    readonly protocol: 'ledger-accounts-v1'
    readonly accounts: readonly LedgerPublicAccount[]
  }
  readonly deviceModel: string
  readonly deviceName: string
  readonly ledgerSigningTransport?: 'usb' | 'bluetooth'
}

function record(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  )
}
function keys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = []
): void {
  if (
    required.some(key => !Object.prototype.hasOwnProperty.call(value, key)) ||
    Object.keys(value).some(key => ![...required, ...optional].includes(key))
  ) {
    throw new Error('Invalid Ledger credential fields')
  }
}
function text(value: unknown, label: string, max = 256): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > max ||
    value.trim() !== value
  )
    throw new Error(`Invalid Ledger ${label}`)
  return value
}
function index(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > 0x7fffffff)
    throw new Error('Invalid Ledger account index')
  return value
}
function optionalAlignedIndex(
  value: Record<string, unknown>
): { readonly alignedIndex: number } | Record<string, never> {
  if (value.alignedIndex === undefined) return {}
  return { alignedIndex: index(value.alignedIndex) }
}
function network(value: unknown): 'mainnet' | 'testnet' {
  if (value !== 'mainnet' && value !== 'testnet') throw new Error('Invalid Ledger account network')
  return value
}
function path(value: unknown, pattern: RegExp): string {
  const parsed = text(value, 'derivation path', 128)
  if (!pattern.test(parsed)) throw new Error('Unsupported Ledger account derivation path')
  for (const segment of parsed.slice(2).split('/')) {
    if (!/^(?:0|[1-9][0-9]*)'?$/.test(segment))
      throw new Error('Non-canonical Ledger derivation path')
    index(Number(segment.replace("'", '')))
  }
  return parsed
}
function secpKey(value: unknown): string {
  const key = text(value, 'public key')
  if (!/^0x(?:[0-9a-fA-F]{66}|[0-9a-fA-F]{130})$/.test(key))
    throw new Error('Invalid Ledger secp256k1 public key')
  return `0x${secp256k1.ProjectivePoint.fromHex(key.slice(2)).toHex(false)}`
}
function parseAccount(value: unknown): LedgerPublicAccount {
  if (!record(value)) throw new Error('Invalid Ledger public account')
  const accountIndex = index(value.accountIndex)
  const common = ['family', 'accountIndex', 'derivationPath']
  if (value.family === 'evm') {
    keys(value, [...common, 'publicKey', 'address'], ['alignedIndex'])
    const publicKey = secpKey(value.publicKey)
    const address = text(value.address, 'EVM address').toLowerCase()
    if (publicKeyToAddress(publicKey as `0x${string}`).toLowerCase() !== address)
      throw new Error('Ledger EVM address does not match public key')
    return Object.freeze({
      family: 'evm',
      accountIndex,
      derivationPath: validateLedgerEvmDerivationPath(
        path(value.derivationPath, /^m\/44'\/60'\/.+$/)
      ),
      publicKey,
      address,
      ...optionalAlignedIndex(value)
    })
  }
  if (value.family === 'bitcoin') {
    keys(
      value,
      [...common, 'network', 'xpub', 'masterFingerprintHex', 'publicKey', 'address'],
      ['alignedIndex']
    )
    const net = network(value.network)
    const derivationPath = path(
      value.derivationPath,
      new RegExp(`^m/84'/${net === 'mainnet' ? 0 : 1}'/[0-9]+'$`)
    )
    const xpub = text(value.xpub, 'Bitcoin xpub')
    const versions = net === 'mainnet' ? undefined : { public: 0x043587cf, private: 0x04358394 }
    const root = HDKey.fromExtendedKey(xpub, versions)
    if (
      root.privateKey ||
      root.depth !== 3 ||
      root.index !== Number(derivationPath.split('/')[3].slice(0, -1)) + 0x80000000
    )
      throw new Error('Ledger xpub does not match its account path')
    const child = root.deriveChild(0).deriveChild(0).publicKey
    if (!child) throw new Error('Invalid Ledger Bitcoin xpub')
    const publicKey = `0x${Buffer.from(child).toString('hex')}`
    const address = payments.p2wpkh({
      pubkey: Buffer.from(child),
      network: net === 'mainnet' ? networks.bitcoin : networks.testnet
    }).address
    if (
      !address ||
      value.address !== address ||
      typeof value.publicKey !== 'string' ||
      value.publicKey.toLowerCase() !== publicKey
    )
      throw new Error('Ledger Bitcoin receive address does not match xpub')
    const masterFingerprintHex = text(
      value.masterFingerprintHex,
      'Bitcoin fingerprint'
    ).toLowerCase()
    if (!/^[0-9a-f]{8}$/.test(masterFingerprintHex))
      throw new Error('Invalid Ledger Bitcoin fingerprint')
    return Object.freeze({
      family: 'bitcoin',
      accountIndex,
      derivationPath,
      network: net,
      xpub,
      masterFingerprintHex,
      publicKey,
      address,
      ...optionalAlignedIndex(value)
    })
  }
  if (value.family === 'solana') {
    keys(value, [...common, 'publicKey', 'address'], ['alignedIndex'])
    const derivationPath = validateLedgerSolanaDerivationPath(
      path(value.derivationPath, /^m\/44'\/501'(?:\/.+)?$/)
    )
    const publicKey = parseSolanaPublicKey(value.publicKey)
    if (value.address !== publicKey)
      throw new Error('Ledger solana address does not match public key')
    return Object.freeze({
      family: 'solana',
      accountIndex,
      derivationPath,
      publicKey,
      address: publicKey,
      ...optionalAlignedIndex(value)
    })
  }
  if (value.family === 'near') {
    keys(value, [...common, 'publicKey', 'address'], ['nearAccountId', 'alignedIndex'])
    const derivationPath = validateLedgerNearDerivationPath(
      path(value.derivationPath, /^m\/44'\/397'\/.+$/)
    )
    const publicKey = parseNearPublicKey(value.publicKey)
    const address = nearImplicitAccountIdFromPublicKey(publicKey)
    if (value.address !== address) throw new Error('Ledger near address does not match public key')
    const nearAccountId =
      value.nearAccountId === undefined
        ? undefined
        : parseNearAccountId(value.nearAccountId, 'NEAR account')
    return Object.freeze({
      family: 'near',
      accountIndex,
      derivationPath,
      publicKey,
      address,
      ...(nearAccountId === undefined || nearAccountId === address ? {} : { nearAccountId }),
      ...optionalAlignedIndex(value)
    })
  }
  if (value.family === 'zcash') {
    keys(
      value,
      [...common, 'network', 'ufvk', 'accountHdIndex'],
      ['birthdayHeight', 'alignedIndex']
    )
    const net = network(value.network)
    const accountHdIndex = index(value.accountHdIndex)
    const derivationPath = path(
      value.derivationPath,
      new RegExp(`^m/32'/${net === 'mainnet' ? 133 : 1}'/${accountHdIndex}'$`)
    )
    const ufvk = text(value.ufvk, 'UFVK', 4096)
    if (!ufvk.startsWith(net === 'mainnet' ? 'uview1' : 'uviewtest1'))
      throw new Error('Ledger UFVK network does not match account')
    const birthdayHeight =
      value.birthdayHeight === undefined ? undefined : index(value.birthdayHeight)
    return Object.freeze({
      family: 'zcash',
      accountIndex,
      derivationPath,
      network: net,
      ufvk,
      accountHdIndex,
      ...(birthdayHeight === undefined ? {} : { birthdayHeight }),
      ...optionalAlignedIndex(value)
    })
  }
  throw new Error('Unsupported Ledger chain family')
}

export function parseLedgerMultichainHardwareCredential(
  value: unknown
): LedgerMultichainHardwareCredential {
  if (!record(value)) throw new Error('Invalid Ledger multichain credential')
  keys(
    value,
    [
      'schemaVersion',
      'vendor',
      'firmwareProfile',
      'capabilities',
      'accountExport',
      'deviceModel',
      'deviceName'
    ],
    ['ledgerSigningTransport', 'incognitoBindings']
  )
  if (
    value.schemaVersion !== 3 ||
    value.vendor !== 'ledger' ||
    value.firmwareProfile !== 'multi-app' ||
    !record(value.accountExport) ||
    (value.ledgerSigningTransport !== undefined &&
      value.ledgerSigningTransport !== 'usb' &&
      value.ledgerSigningTransport !== 'bluetooth')
  )
    throw new Error('Invalid Ledger multichain credential')
  keys(value.accountExport, ['protocol', 'accounts'])
  if (
    value.accountExport.protocol !== 'ledger-accounts-v1' ||
    !Array.isArray(value.accountExport.accounts) ||
    value.accountExport.accounts.length === 0 ||
    value.accountExport.accounts.length > 512
  )
    throw new Error('Invalid Ledger public account export')
  const accounts = value.accountExport.accounts.map(parseAccount)
  const identities = accounts.map(
    account =>
      `${account.family}:${account.accountIndex}:${'network' in account ? account.network : ''}`
  )
  if (new Set(identities).size !== identities.length)
    throw new Error('Duplicate Ledger public account')
  const paths = accounts.map(account => {
    const scope = `${account.family}:${'network' in account ? account.network : ''}:${account.derivationPath}`
    return account.family === 'near' ? `${scope}:${ledgerNearChainIdentity(account)}` : scope
  })
  if (new Set(paths).size !== paths.length)
    throw new Error('Ledger derivation path is already registered')
  const nearIdentities = accounts.flatMap(account =>
    account.family === 'near' ? [ledgerNearChainIdentity(account)] : []
  )
  if (new Set(nearIdentities).size !== nearIdentities.length)
    throw new Error('Ledger NEAR account is already registered')
  const capabilities = LEDGER_CHAIN_FAMILIES.filter(family =>
    accounts.some(account => account.family === family)
  )
  if (
    !Array.isArray(value.capabilities) ||
    JSON.stringify(value.capabilities) !== JSON.stringify(capabilities)
  )
    throw new Error('Ledger capabilities do not match exported accounts')
  return Object.freeze({
    schemaVersion: 3,
    vendor: 'ledger',
    firmwareProfile: 'multi-app',
    capabilities: Object.freeze(capabilities),
    accountExport: Object.freeze({
      protocol: 'ledger-accounts-v1',
      accounts: Object.freeze(accounts)
    }),
    deviceModel: text(value.deviceModel, 'device model'),
    deviceName: text(value.deviceName, 'device name'),
    ...(value.incognitoBindings === undefined
      ? {}
      : {
          incognitoBindings: parseHardwareIncognitoBindings(
            value.incognitoBindings,
            accounts.filter(account => account.family === 'evm' || account.family === 'near')
          )
        }),
    ...(value.ledgerSigningTransport === undefined
      ? {}
      : { ledgerSigningTransport: value.ledgerSigningTransport as 'usb' | 'bluetooth' })
  })
}

export function createLedgerMultichainHardwareCredential(input: {
  readonly accounts: readonly LedgerPublicAccount[]
  readonly deviceModel: string
  readonly deviceName: string
  readonly ledgerSigningTransport?: 'usb' | 'bluetooth'
}): LedgerMultichainHardwareCredential {
  return parseLedgerMultichainHardwareCredential({
    schemaVersion: 3,
    vendor: 'ledger',
    firmwareProfile: 'multi-app',
    capabilities: LEDGER_CHAIN_FAMILIES.filter(family =>
      input.accounts.some(account => account.family === family)
    ),
    accountExport: { protocol: 'ledger-accounts-v1', accounts: input.accounts },
    deviceModel: input.deviceModel,
    deviceName: input.deviceName,
    ...(input.ledgerSigningTransport === undefined
      ? {}
      : { ledgerSigningTransport: input.ledgerSigningTransport })
  })
}

export function alignLedgerAccountsToRetainedZcashIndex(
  credential: LedgerMultichainHardwareCredential,
  zcash: Extract<LedgerPublicAccount, { family: 'zcash' }>
): Readonly<{
  credential: LedgerMultichainHardwareCredential
  anchor: Extract<LedgerPublicAccount, { family: 'zcash' }>
}> {
  const anchorOf = (
    source: LedgerMultichainHardwareCredential
  ): Extract<LedgerPublicAccount, { family: 'zcash' }> => {
    const anchor = source.accountExport.accounts.find(
      (account): account is Extract<LedgerPublicAccount, { family: 'zcash' }> =>
        account.family === 'zcash' &&
        account.network === zcash.network &&
        account.ufvk === zcash.ufvk &&
        account.accountHdIndex === zcash.accountHdIndex
    )
    if (!anchor) throw new Error('Ledger Zcash account is not in this export')
    return anchor
  }
  if (zcash.accountIndex === zcash.accountHdIndex) {
    return { credential, anchor: anchorOf(credential) }
  }
  if (
    credential.accountExport.accounts.some(account => account.accountIndex === zcash.accountHdIndex)
  ) {
    throw new Error('Ledger account index is already used')
  }
  const next = createLedgerMultichainHardwareCredential({
    deviceModel: credential.deviceModel,
    deviceName: credential.deviceName,
    ...(credential.ledgerSigningTransport === undefined
      ? {}
      : { ledgerSigningTransport: credential.ledgerSigningTransport }),
    accounts: credential.accountExport.accounts.map(account =>
      account.accountIndex === zcash.accountIndex
        ? { ...account, accountIndex: zcash.accountHdIndex }
        : account
    )
  })
  return { credential: next, anchor: anchorOf(next) }
}

export function findLedgerPublicAccount<F extends LedgerChainFamily>(
  credential: {
    readonly accountExport: {
      readonly protocol: string
      readonly accounts?: readonly LedgerPublicAccount[]
    }
  },
  query: {
    readonly family: F
    readonly accountIndex?: number
    readonly derivationPath?: string
    readonly network?: 'mainnet' | 'testnet'
  }
): Extract<LedgerPublicAccount, { readonly family: F }> | null {
  const matches =
    credential.accountExport.accounts?.filter(
      account =>
        account.family === query.family &&
        (query.accountIndex === undefined || account.accountIndex === query.accountIndex) &&
        (query.derivationPath === undefined || account.derivationPath === query.derivationPath) &&
        (query.network === undefined ||
          !('network' in account) ||
          account.network === query.network)
    ) ?? []
  if (matches.length > 1) throw new Error('Ambiguous Ledger public account')
  return (matches[0] ?? null) as Extract<LedgerPublicAccount, { readonly family: F }> | null
}

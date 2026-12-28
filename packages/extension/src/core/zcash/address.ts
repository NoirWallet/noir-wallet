import type { ValidationScope } from '@/core/chains/contracts/address'
import { bech32, bech32m } from '@scure/base'
import bs58check from 'bs58check'
import type { FundingSource, Network } from '../../types/wallet'

const BASE58_RECEIVER = /^[a-km-zA-HJ-NP-Z1-9]{33}$/
const UNIFIED_RECEIVER = /^[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{50,}$/
const TRANSPARENT_INCLUDING_UNIFIED_PREFIX = /^tu(?:test)?1/i
const ZNS_SUFFIX = /\.(?:zcash|zec)$/i
const BARE_ZNS_NAME = /^[a-z0-9]{1,62}$/i

type AddressFormat = Readonly<{
  prefix: string
  network: Network
  scheme: string
  requiredFundingSource?: 'transparent'
  receiver?: RegExp
  /** Bech32 payload length; the decoded HRP must equal `prefix` exactly. */
  bech32Bytes?: number
  supportsMemo?: boolean
}>

const ADDRESS_FORMATS: readonly AddressFormat[] = [
  {
    prefix: 't1',
    network: 'mainnet',
    scheme: 'zcash-transparent-p2pkh',
    receiver: BASE58_RECEIVER
  },
  { prefix: 't3', network: 'mainnet', scheme: 'zcash-transparent-p2sh', receiver: BASE58_RECEIVER },
  {
    prefix: 'tm',
    network: 'testnet',
    scheme: 'zcash-transparent-p2pkh',
    receiver: BASE58_RECEIVER
  },
  { prefix: 't2', network: 'testnet', scheme: 'zcash-transparent-p2sh', receiver: BASE58_RECEIVER },
  { prefix: 'tex1', network: 'mainnet', scheme: 'zcash-tex', requiredFundingSource: 'transparent' },
  {
    prefix: 'textest1',
    network: 'testnet',
    scheme: 'zcash-tex',
    requiredFundingSource: 'transparent'
  },
  {
    prefix: 'u1',
    network: 'mainnet',
    scheme: 'zcash-full-unified',
    receiver: UNIFIED_RECEIVER,
    supportsMemo: true
  },
  {
    prefix: 'utest1',
    network: 'testnet',
    scheme: 'zcash-full-unified',
    receiver: UNIFIED_RECEIVER,
    supportsMemo: true
  },
  // Sapling payment addresses are Bech32 (ZIP 173) over a 43-byte payload, so
  // their data part can contain `0` and `l`, which Base58 excludes.
  {
    prefix: 'zs',
    network: 'mainnet',
    scheme: 'zcash-sapling',
    bech32Bytes: 43,
    supportsMemo: true
  },
  {
    prefix: 'ztestsapling',
    network: 'testnet',
    scheme: 'zcash-sapling',
    bech32Bytes: 43,
    supportsMemo: true
  }
]

export function encodeZcashP2pkh(network: Network, hash: Uint8Array): string {
  const version = network === 'mainnet' ? [0x1c, 0xb8] : [0x1d, 0x25]
  return bs58check.encode(Uint8Array.from([...version, ...hash]))
}

function matchesAddressFormat(format: AddressFormat, value: string, receiver: string): boolean {
  if (!value.startsWith(format.prefix)) return false
  if (format.bech32Bytes === undefined) return Boolean(format.receiver?.test(receiver))
  try {
    const { prefix, bytes } = bech32.decodeToBytes(value)
    return prefix === format.prefix && bytes.length === format.bech32Bytes
  } catch {
    return false
  }
}

function getAddressFormat(value: string): AddressFormat | undefined {
  const lower = value.toLowerCase()
  return ADDRESS_FORMATS.find(format => lower.startsWith(format.prefix))
}

export function hasTransparentIncludingUnifiedEncoding(value: string, network?: Network): boolean {
  if (!TRANSPARENT_INCLUDING_UNIFIED_PREFIX.test(value) || value !== value.toLowerCase()) {
    return false
  }
  const decoded = bech32m.decodeUnsafe(value, false)
  if (!decoded || !bech32m.fromWordsUnsafe(decoded.words)?.length) return false
  return decoded.prefix === 'tu'
    ? network !== 'testnet'
    : decoded.prefix === 'tutest' && network !== 'mainnet'
}

export function isZcashPaymentAddress(value: unknown, network: Network): boolean {
  if (typeof value !== 'string') return false
  if (TRANSPARENT_INCLUDING_UNIFIED_PREFIX.test(value)) {
    return hasTransparentIncludingUnifiedEncoding(value, network)
  }
  try {
    const { scheme } = parseZcashRecipient(value, network)
    if (scheme.startsWith('zcash-transparent-')) return bs58check.decodeUnsafe(value)?.length === 22
    if (scheme === 'zcash-full-unified') return Boolean(bech32m.decodeUnsafe(value, false))
    return true
  } catch {
    return false
  }
}

export function getZcashAddressMemoSupport(value: string): boolean | undefined {
  const format = getAddressFormat(value)
  return format ? Boolean(format.supportsMemo) : undefined
}

export type ZcashRecipientAddress = Readonly<{
  kind: 'address'
  address: string
  scheme: string
  outputAddress: string
  supportsMemo: boolean
  requiredFundingSource?: AddressFormat['requiredFundingSource']
}>

export function parseZcashRecipient(value: unknown, network: Network): ZcashRecipientAddress
export function parseZcashRecipient(
  value: unknown,
  network: Network,
  allowZns: true
): ZcashRecipientAddress | Readonly<{ kind: 'zns'; name: string }>
export function parseZcashRecipient(
  value: unknown,
  network: Network,
  allowZns = false
): ZcashRecipientAddress | Readonly<{ kind: 'zns'; name: string }> {
  if (typeof value !== 'string' || !value || value.trim() !== value) {
    throw new Error('Invalid Zcash recipient.')
  }

  const format = getAddressFormat(value)
  const receiver = format ? value.slice(format.prefix.length) : ''
  if (format?.scheme === 'zcash-tex') {
    if (format.network !== network || receiver.length !== 38) {
      throw new Error('Invalid Zcash TEX address.')
    }
    const { bytes } = bech32m.decodeToBytes(value)
    if (bytes.length !== 20) throw new Error('Invalid Zcash TEX address.')
    return {
      kind: 'address',
      address: value,
      scheme: format.scheme,
      outputAddress: encodeZcashP2pkh(network, bytes),
      requiredFundingSource: format.requiredFundingSource,
      supportsMemo: false
    }
  }

  if (format && matchesAddressFormat(format, value, receiver)) {
    if (format.network !== network) throw new Error('Zcash address belongs to a different network.')
    return {
      kind: 'address',
      address: value,
      scheme: format.scheme,
      outputAddress: value,
      supportsMemo: Boolean(format.supportsMemo)
    }
  }

  if (allowZns && ZNS_SUFFIX.test(value) && value.replace(ZNS_SUFFIX, '')) {
    return { kind: 'zns', name: value.replace(ZNS_SUFFIX, '').toLowerCase() }
  }
  if (
    allowZns &&
    BARE_ZNS_NAME.test(value) &&
    !/^0x[0-9a-f]+$/i.test(value) &&
    !(format?.receiver === BASE58_RECEIVER && receiver.length === 33) &&
    format?.receiver !== UNIFIED_RECEIVER &&
    !TRANSPARENT_INCLUDING_UNIFIED_PREFIX.test(value) &&
    !(value.includes('1') && (bech32m.decodeUnsafe(value) || bech32.decodeUnsafe(value)))
  ) {
    return { kind: 'zns', name: value.toLowerCase() }
  }
  throw new Error('Invalid or unsupported Zcash recipient.')
}

export function normalizeZcashTransparentRecipient(value: string, network: Network): string | null {
  try {
    const recipient = parseZcashRecipient(value, network)
    if (recipient.scheme === 'zcash-tex') return recipient.address.toLowerCase()
    return recipient.scheme.startsWith('zcash-transparent-') ? recipient.address : null
  } catch {
    return null
  }
}

export function parseZcashAddress(
  value: unknown,
  network: Network
): Readonly<{ address: string; scheme: string }> {
  const { address, scheme } = parseZcashRecipient(value, network)
  if (scheme === 'zcash-tex') throw new Error('Unsupported Zcash address for this operation.')
  return { address, scheme }
}

export function isSupportedTransferFundingSource(source: unknown) {
  return source === 'shielded' || source === 'transparent'
}

export function isFundingSource(source: unknown): source is FundingSource {
  return source === 'bonsai' || isSupportedTransferFundingSource(source)
}

export function requireTransferFundingSource(source: unknown = 'shielded') {
  if (!isSupportedTransferFundingSource(source)) {
    throw new Error('Invalid Zcash transfer funding source.')
  }
  return source
}

export function getZcashTransferFundingError(address: string, source: FundingSource) {
  if (typeof address !== 'string' || !address || /\s/u.test(address)) {
    return 'Invalid Zcash recipient.'
  }
  const required = getAddressFormat(address)?.requiredFundingSource
  if (!required || source === required) return
  return 'Some exchanges only accept deposits from transparent (Legacy) addresses.'
}

export function assertZcashTransferFunding(address: string, source: FundingSource): void {
  const error = getZcashTransferFundingError(address, source)
  if (error) throw new Error(error)
}

export function resolveProviderPayment(
  address: string,
  network: Network,
  requested: unknown,
  memo: unknown
): { fundingSource: FundingSource; nu8: boolean } {
  const bonsaiRecipient = hasTransparentIncludingUnifiedEncoding(address, network)
  const recipient = bonsaiRecipient ? undefined : parseZcashRecipient(address, network)
  const nu8 = bonsaiRecipient || requested === 'bonsai'
  if (nu8 && memo) throw new Error('NU8 payments do not support a memo.')
  if (memo && !recipient?.supportsMemo) {
    throw new Error('Invalid params: memo is only supported for shielded recipients (zs/u1)')
  }
  if (requested !== undefined && !isFundingSource(requested)) {
    throw new Error('Invalid Zcash transfer funding source.')
  }
  const fundingSource = requested ?? recipient?.requiredFundingSource ?? 'shielded'
  assertZcashTransferFunding(address, fundingSource)
  return { fundingSource, nu8 }
}

export function zcashTransferOutputAddress(
  address: string,
  network: Network,
  fundingSource: FundingSource | undefined,
  memo?: string
): string {
  const recipient = parseZcashRecipient(address, network)
  assertZcashTransferFunding(address, requireTransferFundingSource(fundingSource))
  if (memo && !recipient.supportsMemo) throw new Error('This Zcash address cannot receive a memo.')
  return recipient.outputAddress
}

export function validateZcashAddress(value: string, chain: ValidationScope, scheme?: string) {
  const network = chain.network.kind
  if (network !== 'mainnet' && network !== 'testnet') throw new Error('Invalid Zcash network')
  if (scheme === undefined) return parseZcashAddress(value, network).address
  const shielded =
    scheme === 'zcash-shielded-unified' && value.startsWith(network === 'mainnet' ? 'u1' : 'utest1')
  const transparent =
    scheme === 'zcash-transparent-p2pkh' && value.startsWith(network === 'mainnet' ? 't1' : 'tm')
  if (!shielded && !transparent) throw new Error('Invalid Zcash Account network Address')
  return value
}

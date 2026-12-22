import { bytesToBase64, hexToBytes } from '@/lib/bytes'
import { deviceOperations } from '../domain/hardware-capabilities'
import {
  parseLedgerSigningRequest,
  type LedgerEvmSigningRequest,
  type LedgerBitcoinSigningRequest
} from './ledger-signing'

type TransferRequest = {
  evm: Extract<LedgerEvmSigningRequest, { kind: 'transaction' }>
  bitcoin: Extract<LedgerBitcoinSigningRequest, { kind: 'psbt' }>
}

export interface DeviceTransfer<Family extends keyof TransferRequest> {
  readonly vendor: string
  readonly ledgerRequest?: TransferRequest[Family]
}

export function transferDevice(request: { readonly vendor?: string } | null) {
  if (!request) throw new Error('Hardware signing unavailable')
  return request.vendor ?? 'keystone'
}

export async function bitcoinDeviceTransfer(
  vendor: string,
  psbtBase64: string,
  readIdentity: () => Promise<Omit<TransferRequest['bitcoin'], 'kind' | 'psbtBase64'>>
): Promise<DeviceTransfer<'bitcoin'>> {
  const transfer = deviceOperations(vendor, 'bitcoin')?.transfer
  if (transfer === 'qr') return { vendor }
  if (transfer !== 'inline') throw new Error('Unsupported Bitcoin signing device')
  return {
    vendor,
    ledgerRequest: Object.freeze({ ...(await readIdentity()), kind: 'psbt', psbtBase64 })
  }
}

export function parseDeviceTransfer<Family extends keyof TransferRequest>(
  family: Family,
  record: Record<string, unknown>,
  chainId: string,
  bytes: string
): DeviceTransfer<Family> {
  const keys = [
    'transactionId',
    'scope',
    'chainId',
    'summary',
    'request',
    'payloadFingerprint',
    'expiresAt'
  ]
  if ('vendor' in record) keys.push('vendor')
  const vendor = 'vendor' in record ? record.vendor : 'keystone'
  const transfer = deviceOperations(vendor, family)?.transfer
  if (typeof vendor !== 'string' || !transfer) throw new Error('Unknown signing device')
  if (transfer === 'inline') keys.push('ledgerRequest')
  if (
    keys.length !== Object.keys(record).length ||
    !keys.every(key => Object.prototype.hasOwnProperty.call(record, key))
  )
    throw new Error('Invalid external signing request')
  if (transfer === 'qr') return { vendor }
  const request = parseLedgerSigningRequest(record.ledgerRequest, chainId)
  if (family === 'evm') {
    if (
      request.kind !== 'transaction' ||
      !/^0x02(?:[0-9a-fA-F]{2})+$/.test(request.unsignedTransactionHex) ||
      bytesToBase64(hexToBytes(request.unsignedTransactionHex)) !== bytes
    )
      throw new Error('Ledger EVM signing request does not match its transaction')
  } else if (
    request.kind !== 'psbt' ||
    request.psbtBase64 !== bytes ||
    !new RegExp(
      '^' + (request.network === 'mainnet' ? 'bc' : 'tb') + '1q[ac-hj-np-z02-9]{38}$'
    ).test(request.expectedAddress)
  )
    throw new Error('Ledger Bitcoin signing request does not match its transaction')
  return { vendor, ledgerRequest: Object.freeze(request) as TransferRequest[Family] }
}

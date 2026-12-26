import { getResponseErrorMessage } from '@/lib/errors'
import {
  isValidPrivateKeyExport,
  type PrivateKeyExportFormat
} from '@/services/wallet/private-key-export'
import type { AccountNetworkView } from '@/services/account/account-networks-client'
import type { BitcoinAddressType } from './networks'

export type ExportPrivateKeyMessage = {
  readonly type: 'EXPORT_PRIVATE_KEY'
  readonly walletId: string
  readonly accountId: string
  readonly chainId: string
  readonly password: string
  readonly bitcoinAddressType?: BitcoinAddressType
}

export type ExportPrivateKeyReadResult =
  | {
      readonly ok: true
      readonly privateKey: string
      readonly format: PrivateKeyExportFormat
    }
  | {
      readonly ok: false
      readonly kind: 'response'
      readonly message: string | null
    }
  | {
      readonly ok: false
      readonly kind: 'invalid'
    }

export function buildExportPrivateKeyMessage(input: {
  readonly walletId: string
  readonly accountId: string
  readonly chainId: string
  readonly password: string
  readonly family: AccountNetworkView['chain']['family']
  readonly bitcoinAddressType: BitcoinAddressType
}): ExportPrivateKeyMessage {
  return {
    type: 'EXPORT_PRIVATE_KEY',
    walletId: input.walletId,
    accountId: input.accountId,
    chainId: input.chainId,
    password: input.password,
    ...(input.family === 'bitcoin' ? { bitcoinAddressType: input.bitcoinAddressType } : {})
  }
}

export function readExportPrivateKeyResult(
  response: unknown,
  family: AccountNetworkView['chain']['family']
): ExportPrivateKeyReadResult {
  if (
    typeof response !== 'object' ||
    response === null ||
    Array.isArray(response) ||
    (response as { success?: unknown }).success !== true
  ) {
    return {
      ok: false,
      kind: 'response',
      message: getResponseErrorMessage(response) ?? null
    }
  }
  const result = (response as { result?: unknown }).result
  if (typeof result !== 'object' || result === null || Array.isArray(result)) {
    return { ok: false, kind: 'invalid' }
  }
  const value = result as { privateKey?: unknown; format?: unknown }
  if (!isValidPrivateKeyExport(family, value)) {
    return { ok: false, kind: 'invalid' }
  }
  return {
    ok: true,
    privateKey: value.privateKey,
    format: value.format
  }
}

export function canManageNearKeys(input: {
  readonly family: AccountNetworkView['chain']['family'] | undefined
  readonly password: string
  readonly walletId: string
  readonly accountId: string
}): boolean {
  return (
    input.family === 'near' &&
    Boolean(input.password) &&
    input.walletId.length > 0 &&
    input.accountId.length > 0
  )
}

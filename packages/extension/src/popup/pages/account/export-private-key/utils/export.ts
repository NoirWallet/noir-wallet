import { getResponseErrorMessage } from '@/lib/errors'
import {
  isValidPrivateKeyExport,
  type PrivateKeyExportFormat
} from '@/services/wallet/private-key-export'
import type { AccountNetworkView } from '@/services/account/account-networks-client'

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

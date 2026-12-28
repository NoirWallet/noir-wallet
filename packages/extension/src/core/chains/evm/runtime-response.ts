import {
  EVM_WALLET_RUNTIME_ERROR_CODES,
  createEvmWalletRuntimeError,
  type EvmWalletRuntimeErrorCode
} from './runtime-contract'
import { hasExactKeys, isPlainRecord, isRecord } from '@/lib/record'

export type EvmWalletClientErrorCode = EvmWalletRuntimeErrorCode | 'invalid-response'

export class EvmWalletClientError extends Error {
  readonly code: EvmWalletClientErrorCode
  readonly shortfallRaw?: string

  constructor(code: EvmWalletClientErrorCode, message: string, shortfallRaw?: string) {
    super(message)
    this.name = 'EvmWalletClientError'
    this.code = code
    this.shortfallRaw = shortfallRaw
  }
}

const runtimeErrorCodes = new Set<EvmWalletRuntimeErrorCode>(EVM_WALLET_RUNTIME_ERROR_CODES)

export function parseRuntimeError(error: unknown): EvmWalletClientError {
  if (!isRecord(error)) {
    throw new EvmWalletClientError('invalid-response', 'EVM runtime error must be an object')
  }
  if (!isPlainRecord(error)) {
    throw new EvmWalletClientError('invalid-response', 'EVM runtime error must be a plain object')
  }
  const hasShortfall = Object.prototype.hasOwnProperty.call(error, 'shortfallRaw')
  const fields = hasShortfall ? ['code', 'message', 'shortfallRaw'] : ['code', 'message']
  if (!hasExactKeys(error, fields)) {
    throw new EvmWalletClientError('invalid-response', 'EVM runtime error has invalid fields')
  }
  if (
    typeof error.code !== 'string' ||
    !runtimeErrorCodes.has(error.code as EvmWalletRuntimeErrorCode) ||
    typeof error.message !== 'string' ||
    error.message.length === 0 ||
    error.message.length > 256
  ) {
    throw new EvmWalletClientError('invalid-response', 'Invalid EVM runtime error')
  }
  const canonical = createEvmWalletRuntimeError(error.code as EvmWalletRuntimeErrorCode)
  if (error.message !== canonical.message) {
    throw new EvmWalletClientError('invalid-response', 'Invalid EVM runtime error')
  }
  if (
    hasShortfall &&
    (canonical.code !== 'insufficient-funds' ||
      typeof error.shortfallRaw !== 'string' ||
      !/^[1-9][0-9]{0,77}$/.test(error.shortfallRaw))
  ) {
    throw new EvmWalletClientError('invalid-response', 'Invalid EVM runtime error')
  }
  return new EvmWalletClientError(
    canonical.code,
    canonical.message,
    hasShortfall ? (error.shortfallRaw as string) : undefined
  )
}

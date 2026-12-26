import { evmPathFields } from '@/core/chains/evm/derivation-path'

export type LedgerDerivationMode = 'ledger-live' | 'standard' | 'legacy' | 'root'
export type LedgerEvmDerivationMode = Extract<
  LedgerDerivationMode,
  'ledger-live' | 'standard' | 'legacy'
>
export type LedgerSolanaDerivationMode = Extract<
  LedgerDerivationMode,
  'standard' | 'legacy' | 'root'
>

const MAX_INDEX = 0x7fffffff

function index(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_INDEX) {
    throw new Error('Invalid Ledger derivation index')
  }
  return value
}

function components(path: string, family: string): string[] {
  if (typeof path !== 'string' || path.length > 128 || !path.startsWith('m/')) {
    throw new Error(`Invalid Ledger ${family} derivation path`)
  }
  const parts = path.slice(2).split('/')
  if (
    parts.some(part => {
      const match = /^(0|[1-9][0-9]*)('?)$/.exec(part)
      return !match || !Number.isSafeInteger(Number(match[1])) || Number(match[1]) > MAX_INDEX
    })
  ) {
    throw new Error(`Non-canonical Ledger ${family} derivation path`)
  }
  return parts
}

export function ledgerSolanaDerivationPath(
  mode: LedgerSolanaDerivationMode,
  accountIndex: number
): string {
  const i = index(accountIndex)
  switch (mode) {
    case 'standard':
      return `m/44'/501'/${i}'/0'`
    case 'legacy':
      return `m/44'/501'/${i}'`
    case 'root':
      if (i !== 0) throw new Error('Ledger Solana root path has no account index')
      return "m/44'/501'"
  }
}

export function validateLedgerEvmDerivationPath(path: string): string {
  if (!evmPathFields(path)) throw new Error('Non-canonical Ledger EVM derivation path')
  return path
}

export function validateLedgerSolanaDerivationPath(path: string): string {
  const parts = components(path, 'Solana')
  if (
    parts[0] !== "44'" ||
    parts[1] !== "501'" ||
    parts.length < 2 ||
    parts.length > 5 ||
    parts.some(part => !part.endsWith("'"))
  ) {
    throw new Error('Invalid Ledger Solana derivation path')
  }
  return path
}

export const DEFAULT_LEDGER_NEAR_PATH_PREFIX = "44'/397'/0'/0'"

/** Builds one hardened NEAR path from the prefix and index chosen on the Ledger tab. */
export function composeLedgerNearDerivationPath(
  prefix: string,
  accountIndex: number
): string | null {
  if (
    typeof prefix !== 'string' ||
    prefix !== prefix.trim() ||
    prefix.length === 0 ||
    prefix.length > 64
  ) {
    return null
  }
  if (!Number.isSafeInteger(accountIndex) || accountIndex < 0 || accountIndex > MAX_INDEX) {
    return null
  }
  try {
    return validateLedgerNearDerivationPath(`m/${prefix}/${accountIndex}'`)
  } catch {
    return null
  }
}

export function validateLedgerNearDerivationPath(path: string): string {
  const parts = components(path, 'NEAR')
  if (
    parts.length !== 5 ||
    parts[0] !== "44'" ||
    parts[1] !== "397'" ||
    parts.some(part => !part.endsWith("'"))
  ) {
    throw new Error('Invalid Ledger NEAR derivation path')
  }
  return path
}

export function ledgerNearIncognitoPath(publicPath: string): string {
  const parts = validateLedgerNearDerivationPath(publicPath).split('/')
  const account = Number(parts[3].slice(0, -1))
  const offset = 1_000_000
  if (account >= offset) throw new Error('NEAR account outside the Incognito preview range')
  parts[3] = `${account + offset}'`
  return parts.join('/')
}

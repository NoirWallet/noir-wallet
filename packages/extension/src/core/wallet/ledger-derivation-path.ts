import { isLedgerDerivationIndex, type LedgerDerivationIndex } from './ledger-account-page'
import {
  ledgerDefaultDraft,
  ledgerPathFixed,
  ledgerTemplatePath,
  type LedgerPathTemplateId
} from './ledger-path-template'

export type LedgerDerivationMode = 'ledger-live' | 'standard' | 'legacy' | 'root' | 'noir'
export type LedgerEvmDerivationMode = Extract<
  LedgerDerivationMode,
  'ledger-live' | 'standard' | 'legacy'
>
export type LedgerSolanaDerivationMode = Extract<
  LedgerDerivationMode,
  'standard' | 'legacy' | 'root'
>
export type LedgerNearDerivationMode = Extract<LedgerDerivationMode, 'standard' | 'noir'>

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

function pagedIndex(value: number): LedgerDerivationIndex {
  const checked = index(value)
  if (!isLedgerDerivationIndex(checked)) throw new Error('Invalid Ledger derivation index')
  return checked
}

const EVM_PATH_TEMPLATE: Record<LedgerEvmDerivationMode, LedgerPathTemplateId> = {
  'ledger-live': 'evm-ledger-live',
  standard: 'evm-standard',
  legacy: 'evm-legacy'
}

export function ledgerEvmDerivationPath(
  mode: LedgerEvmDerivationMode,
  accountIndex: number
): string {
  const paged = pagedIndex(accountIndex)
  return ledgerTemplatePath(
    ledgerPathFixed(ledgerDefaultDraft(EVM_PATH_TEMPLATE[mode], paged)),
    paged
  )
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

export function ledgerNearDerivationPath(
  mode: LedgerNearDerivationMode,
  accountIndex: number
): string {
  // Noir keeps its historical path. The account picker only offers the standard template.
  if (mode === 'noir') {
    const i = index(accountIndex)
    return `m/44'/397'/${i}'/0'/1'`
  }
  const paged = pagedIndex(accountIndex)
  return ledgerTemplatePath(ledgerPathFixed(ledgerDefaultDraft('near', paged)), paged)
}

export function validateLedgerEvmDerivationPath(path: string): string {
  const parts = components(path, 'EVM')
  if (
    parts[0] !== "44'" ||
    parts[1] !== "60'" ||
    !(
      (parts.length === 5 &&
        /^\d+'$/.test(parts[2]) &&
        parts[3] === '0' &&
        /^\d+$/.test(parts[4])) ||
      (parts.length === 4 && parts[2] === "0'" && /^\d+$/.test(parts[3]))
    )
  ) {
    throw new Error('Unsupported Ledger EVM derivation path')
  }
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

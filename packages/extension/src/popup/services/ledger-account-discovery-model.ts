import type {
  LedgerChainFamily,
  LedgerHardwareCredential,
  LedgerPublicAccount
} from '@/core/wallet/hardware-wallet-data'
import {
  isLedgerDerivationIndex,
  LEDGER_ACCOUNT_PAGE_SIZE,
  LEDGER_PAGED_INDEX_COUNT,
  LEDGER_PAGED_INDEX_LIMIT,
  type LedgerDerivationIndex
} from '@/core/wallet/ledger-account-page'
import {
  ledgerSolanaDerivationPath,
  type LedgerDerivationMode
} from '@/core/wallet/ledger-derivation-path'
import {
  ledgerDefaultDraft,
  ledgerPathFixed,
  ledgerTemplatePath,
  type LedgerPathFixed,
  type LedgerPathTemplateId
} from '@/core/wallet/ledger-path-template'
import type { Network } from '@/types'

export type LedgerSelectableFamily = LedgerChainFamily
export { LEDGER_ACCOUNT_PAGE_SIZE }
export const LEDGER_PATH_MODES: Record<
  LedgerSelectableFamily,
  readonly { readonly value: LedgerDerivationMode; readonly label: string }[]
> = {
  evm: [
    { value: 'ledger-live', label: 'Ledger Live' },
    { value: 'standard', label: 'Standard' },
    { value: 'legacy', label: 'Legacy' }
  ],
  bitcoin: [{ value: 'standard', label: 'Native SegWit' }],
  solana: [
    { value: 'standard', label: 'Standard' },
    { value: 'legacy', label: 'Legacy' },
    { value: 'root', label: 'Ledger root' }
  ],
  near: [{ value: 'standard', label: 'Standard' }],
  zcash: [{ value: 'standard', label: 'ZIP-32' }]
}

export interface LedgerZcashAccountPreview {
  readonly family: 'zcash'
  readonly derivationPath: string
  readonly displayAddress: string
  readonly accountHdIndex: number
  readonly network: Network
}

export type LedgerAccountCandidate =
  | {
      readonly kind: 'public'
      readonly account: LedgerPublicAccount
      readonly deviceIndex: number
      readonly registered: boolean
    }
  | {
      readonly kind: 'zcash'
      readonly preview: LedgerZcashAccountPreview
      readonly deviceIndex: number
      readonly registered: boolean
    }

function derivationIndex(value: number): LedgerDerivationIndex {
  if (!isLedgerDerivationIndex(value)) throw new Error('Invalid Ledger account index')
  return value
}

function templateFor(
  family: LedgerSelectableFamily,
  mode: LedgerDerivationMode,
  network: Network
): LedgerPathTemplateId | null {
  if (family === 'near' && mode === 'standard') return 'near'
  if (family === 'evm' && mode === 'ledger-live') return 'evm-ledger-live'
  if (family === 'evm' && mode === 'standard') return 'evm-standard'
  if (family === 'evm' && mode === 'legacy') return 'evm-legacy'
  if (family === 'zcash' && mode === 'standard') {
    return network === 'mainnet' ? 'zcash-mainnet' : 'zcash-testnet'
  }
  return null
}

function fixedFor(templateId: LedgerPathTemplateId, fixed?: LedgerPathFixed): LedgerPathFixed {
  if (!fixed) return ledgerPathFixed(ledgerDefaultDraft(templateId, derivationIndex(0)))
  if (fixed.templateId !== templateId) throw new Error('Unsupported Ledger derivation mode')
  if ('account' in fixed) derivationIndex(fixed.account)
  return fixed
}

export function ledgerCandidatePaths(
  family: LedgerSelectableFamily,
  mode: LedgerDerivationMode,
  start: number,
  network: Network,
  fixed?: LedgerPathFixed
): readonly string[] {
  if (!LEDGER_PATH_MODES[family].some(option => option.value === mode)) {
    throw new Error('Unsupported Ledger derivation mode')
  }
  if (!Number.isSafeInteger(start) || start < 0 || start > LEDGER_PAGED_INDEX_LIMIT) {
    throw new Error('Invalid Ledger account index')
  }
  if (mode === 'root' && start !== 0) throw new Error('Ledger root has no account index')
  const count =
    mode === 'root' ? 1 : Math.min(LEDGER_ACCOUNT_PAGE_SIZE, LEDGER_PAGED_INDEX_COUNT - start)
  const indexes = Array.from({ length: count }, (_, offset) => derivationIndex(start + offset))
  const templateId = templateFor(family, mode, network)
  if (templateId) {
    const path = fixedFor(templateId, fixed)
    return indexes.map(paged => ledgerTemplatePath(path, paged))
  }
  if (family === 'solana' && (mode === 'standard' || mode === 'legacy' || mode === 'root')) {
    return indexes.map(index => ledgerSolanaDerivationPath(mode, index))
  }
  if (family === 'bitcoin') {
    return indexes.map(index => `m/84'/${network === 'mainnet' ? 0 : 1}'/${index}'`)
  }
  throw new Error('Unsupported Ledger derivation mode')
}

export function ledgerCandidateIsRegistered(
  account: LedgerPublicAccount,
  existing?: LedgerHardwareCredential
): boolean {
  return (
    existing?.schemaVersion === 3 &&
    existing.accountExport.accounts.some(
      registered =>
        registered.family === account.family &&
        registered.derivationPath === account.derivationPath &&
        (!('network' in registered) ||
          ('network' in account && registered.network === account.network))
    )
  )
}

export function ledgerPickerRowRegistered(
  account: LedgerPublicAccount,
  existing?: LedgerHardwareCredential
): boolean {
  if (account.family === 'near') return false
  return ledgerCandidateIsRegistered(account, existing)
}

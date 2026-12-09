import { formatSortAddress } from '@/lib/format'
import { formatBaseUnitDecimalAmount, formatDecimalAmount } from '@/lib/number-format'

export type NearAccountKind = 'named' | 'implicit'
export type NearAccountFlow = 'create' | 'import'
export type NearNetworkMode = 'mainnet' | 'testnet'
export type NearKeyScheme = 'ed25519' | 'ml-dsa-65'
export type NearDiscoveryMode = 'single' | 'multi'
export type NearDiscoveryFlow = 'mnemonic' | 'private-key' | 'ledger'
export type NearAccountNameValidation = 'empty' | 'invalid' | 'valid'
export type NearNamedAccountAvailability = 'idle' | 'checking' | 'available' | 'taken'
export type NearNamedAccountPhase = 'idle' | 'creating' | 'confirming'
export type NearNamedAccountError = 'taken' | 'rejected' | 'unavailable' | 'timeout'
export type NearDiscoveryBalanceState = 'loading' | 'ready' | 'error'

export interface NearDiscoveryAccount {
  readonly accountId: string
  readonly kind: NearAccountKind
  readonly balanceYocto: string | null
  readonly keySchemes: readonly NearKeyScheme[]
  readonly fullAccess: boolean
  readonly alreadyImported: boolean
  readonly balanceState: NearDiscoveryBalanceState
}

export interface NearDiscoveryEmptyState {
  readonly flow: NearDiscoveryFlow
  readonly keyScheme: NearKeyScheme
  readonly networkMode: NearNetworkMode
  readonly truncated: boolean
}

export interface NearNamedAccountViewState {
  readonly namePrefix: string
  readonly validation: NearAccountNameValidation
  readonly availability: NearNamedAccountAvailability
  readonly phase: NearNamedAccountPhase
  readonly error: NearNamedAccountError | null
  readonly canAbandon: boolean
}

const NEAR_YOCTO_DECIMALS = 24
const NEAR_BALANCE_FRACTION_DIGITS = 6
const PREFIX_MIN_LENGTH = 2
const PREFIX_MAX_LENGTH = 32
const SCHEME_ORDER = ['ed25519', 'ml-dsa-65'] as const

const KEY_LABEL_KEY = {
  ed25519: 'nearKeyEd25519',
  'ml-dsa-65': 'nearKeyMlDsa65'
} as const

const ERROR_MESSAGE_KEY = {
  taken: 'nearNameTaken',
  rejected: 'nearNameRejected',
  unavailable: 'nearNameUnavailable',
  timeout: 'nearConfirmTimeout'
} as const

const RETRYABLE_ERRORS = new Set<NearNamedAccountError>(['unavailable', 'timeout'])

export type NearKeyLabelKey = (typeof KEY_LABEL_KEY)[NearKeyScheme]
export type NearNamedAccountErrorMessageKey = (typeof ERROR_MESSAGE_KEY)[NearNamedAccountError]
export type NearNamedAccountLabelKey =
  | 'nearCreateAccount'
  | 'nearCreatingAccount'
  | 'nearConfirmingAccount'
export type NearDiscoveryEmptyMessageKey = 'nearDiscoveryEmptyMlDsa' | 'nearDiscoveryEmptyEd25519'

export interface NearNamedAccountSubmitState {
  readonly disabled: boolean
  readonly loading: boolean
  readonly labelKey: NearNamedAccountLabelKey
}

export interface NearNamedAccountErrorView {
  readonly messageKey: NearNamedAccountErrorMessageKey
  readonly retry: boolean
}

export interface NearDiscoveryEmptyView {
  readonly messageKey: NearDiscoveryEmptyMessageKey
  readonly showCreateNamed: boolean
  readonly showUseImplicit: boolean
  readonly showTruncation: boolean
}

export type NearDiscoveryBalanceView =
  | { readonly status: 'loading' }
  | { readonly status: 'added' }
  | { readonly status: 'error' }
  | { readonly status: 'amount'; readonly text: string }

export interface NearDiscoveryRowView {
  readonly title: string
  readonly primaryText: string | null
  readonly primaryLabelKey: 'nearImplicitAccount' | null
  readonly secondaryText: string | null
  readonly disabled: boolean
  readonly keyLabelKeys: readonly NearKeyLabelKey[]
  readonly balance: NearDiscoveryBalanceView
}

/**
 * Temporary `<prefix>.near` check. T1 replaces this with
 * `core/chains/near/account-name.ts`. It stays next to the popup form model
 * so the two files do not collide.
 */
export function isNearAccountNamePrefix(prefix: string): boolean {
  if (prefix.length < PREFIX_MIN_LENGTH || prefix.length > PREFIX_MAX_LENGTH) return false
  let previousSeparator = false
  for (let index = 0; index < prefix.length; index += 1) {
    const character = prefix[index]
    const alphanumeric =
      (character >= 'a' && character <= 'z') || (character >= '0' && character <= '9')
    const separator = character === '-' || character === '_'
    if (!alphanumeric && !separator) return false
    if (separator && (previousSeparator || index === 0 || index === prefix.length - 1)) {
      return false
    }
    previousSeparator = separator
  }
  return true
}

export function nearAccountNamePrefixValidation(prefix: string): NearAccountNameValidation {
  if (prefix.length === 0) return 'empty'
  return isNearAccountNamePrefix(prefix) ? 'valid' : 'invalid'
}

/** Create offers the selector only on mainnet. Import offers it on both networks. */
export function shouldOfferNearAccountKind(input: {
  readonly nearChainSelected: boolean
  readonly flow: NearAccountFlow
  readonly networkMode: NearNetworkMode
}): boolean {
  if (!input.nearChainSelected) return false
  if (input.flow === 'import') return true
  return input.networkMode === 'mainnet'
}

export function nearNamedAccountSubmitState(input: {
  readonly validation: NearAccountNameValidation
  readonly availability: NearNamedAccountAvailability
  readonly phase: NearNamedAccountPhase
}): NearNamedAccountSubmitState {
  const labelKey: NearNamedAccountLabelKey =
    input.phase === 'creating'
      ? 'nearCreatingAccount'
      : input.phase === 'confirming'
        ? 'nearConfirmingAccount'
        : 'nearCreateAccount'
  const loading = input.phase !== 'idle'
  return {
    labelKey,
    loading,
    disabled:
      loading ||
      input.validation !== 'valid' ||
      input.availability === 'checking' ||
      input.availability === 'taken'
  }
}

export function nearNamedAccountErrorView(
  error: NearNamedAccountError | null,
  availability: NearNamedAccountAvailability
): NearNamedAccountErrorView | null {
  const resolved = error ?? (availability === 'taken' ? 'taken' : null)
  if (!resolved) return null
  return {
    messageKey: ERROR_MESSAGE_KEY[resolved],
    retry: RETRYABLE_ERRORS.has(resolved)
  }
}

export function nearDiscoveryEmptyView(input: NearDiscoveryEmptyState): NearDiscoveryEmptyView {
  const mlDsaOnly =
    input.keyScheme === 'ml-dsa-65' && (input.flow === 'private-key' || input.flow === 'ledger')
  return {
    messageKey: mlDsaOnly ? 'nearDiscoveryEmptyMlDsa' : 'nearDiscoveryEmptyEd25519',
    showCreateNamed: input.flow === 'mnemonic' && input.networkMode === 'mainnet',
    showUseImplicit: input.flow === 'mnemonic' || !mlDsaOnly,
    showTruncation: input.truncated
  }
}

export function nextNearDiscoverySelection(
  mode: NearDiscoveryMode,
  selectedAccountIds: readonly string[],
  account: { readonly accountId: string; readonly alreadyImported: boolean }
): readonly string[] {
  if (account.alreadyImported) return selectedAccountIds
  if (mode === 'single') {
    return selectedAccountIds.length === 1 && selectedAccountIds[0] === account.accountId
      ? selectedAccountIds
      : [account.accountId]
  }
  if (selectedAccountIds.includes(account.accountId)) {
    return selectedAccountIds.filter(id => id !== account.accountId)
  }
  return [...selectedAccountIds, account.accountId]
}

export function nearDiscoveryRowView(account: NearDiscoveryAccount): NearDiscoveryRowView {
  // fullAccess stays on the record for the parent. This row does not display it.
  const named = account.kind === 'named'
  return {
    title: account.accountId,
    primaryText: named ? account.accountId : null,
    primaryLabelKey: named ? null : 'nearImplicitAccount',
    secondaryText: named ? null : formatSortAddress(account.accountId),
    disabled: account.alreadyImported,
    keyLabelKeys: SCHEME_ORDER.filter(scheme => account.keySchemes.includes(scheme)).map(
      scheme => KEY_LABEL_KEY[scheme]
    ),
    balance: discoveryBalance(account)
  }
}

function discoveryBalance(account: NearDiscoveryAccount): NearDiscoveryBalanceView {
  if (account.alreadyImported) return { status: 'added' }
  if (account.balanceState === 'loading') return { status: 'loading' }
  if (account.balanceState === 'error') return { status: 'error' }
  return { status: 'amount', text: formatNearDiscoveryBalance(account.balanceYocto) }
}

function formatNearDiscoveryBalance(balanceYocto: string | null): string {
  if (balanceYocto === null || !/^(0|[1-9][0-9]*)$/.test(balanceYocto)) return '—'
  // Ledger account preview uses this same 24-decimal, 6-fraction NEAR display.
  const exact = formatBaseUnitDecimalAmount(balanceYocto, NEAR_YOCTO_DECIMALS)
  const display = formatDecimalAmount(exact, {
    maximumFractionDigits: NEAR_BALANCE_FRACTION_DIGITS
  })
  return `${display} NEAR`
}

import { isNearNamedAccountId } from '@/core/chains/near/account-name'
import { implicitNearImportBlocked } from '@/core/chains/near/mnemonic-import'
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
  readonly message: string | null
  readonly canAbandon: boolean
}

const NEAR_YOCTO_DECIMALS = 24
const NEAR_BALANCE_FRACTION_DIGITS = 6
const NEAR_DISCOVERY_ID_HEAD = 12
const NEAR_DISCOVERY_ID_TAIL = 10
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
export type NearDiscoveryEmptyTitleKey = 'nearDiscoveryEmptyPrivateKeyTitle'
export type NearDiscoveryEmptyMessageKey =
  | 'nearDiscoveryEmptyMlDsa'
  | 'nearDiscoveryEmptyEd25519'
  | 'nearDiscoveryEmptyPrivateKey'

export interface NearNamedAccountSubmitState {
  readonly disabled: boolean
  readonly loading: boolean
  readonly labelKey: NearNamedAccountLabelKey
}

export type NearNamedAccountErrorView =
  | {
      readonly kind: 'i18n'
      readonly messageKey: NearNamedAccountErrorMessageKey
      readonly retry: boolean
    }
  | { readonly kind: 'server'; readonly text: string; readonly retry: boolean }

export interface NearDiscoveryEmptyView {
  readonly titleKey: NearDiscoveryEmptyTitleKey | null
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
  readonly hintKey: 'nearPrivateKeyRemoved' | null
  readonly keyLabelKeys: readonly NearKeyLabelKey[]
  readonly balance: NearDiscoveryBalanceView
}

/** A private-key account cannot be imported when it is missing, unverified, or exists without full access. */
export function privateKeyNearAccountBlocked(input: {
  readonly fullAccess: boolean
  readonly balanceYocto: string | null
  readonly alreadyImported: boolean
}): boolean {
  return (
    input.alreadyImported === false && (input.balanceYocto === null || input.fullAccess === false)
  )
}

export function isNearAccountNamePrefix(prefix: string): boolean {
  return isNearNamedAccountId(`${prefix}.near`)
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
    disabled: loading || input.validation !== 'valid' || input.availability !== 'available'
  }
}

export function nearNamedAccountErrorView(
  error: NearNamedAccountError | null,
  availability: NearNamedAccountAvailability,
  message: string | null = null
): NearNamedAccountErrorView | null {
  const resolved = error ?? (availability === 'taken' ? 'taken' : null)
  if (!resolved) return null
  const retry = RETRYABLE_ERRORS.has(resolved)
  if (message && (resolved === 'rejected' || resolved === 'unavailable')) {
    return { kind: 'server', text: message, retry }
  }
  return {
    kind: 'i18n',
    messageKey: ERROR_MESSAGE_KEY[resolved],
    retry
  }
}

export function nearNamedAccountErrorText(
  view: NearNamedAccountErrorView,
  translate: (key: `onboarding.${NearNamedAccountErrorMessageKey}`) => string
): string {
  return view.kind === 'server' ? view.text : translate(`onboarding.${view.messageKey}`)
}

export function nearDiscoveryEmptyView(input: NearDiscoveryEmptyState): NearDiscoveryEmptyView {
  if (input.flow === 'private-key') {
    return {
      titleKey: 'nearDiscoveryEmptyPrivateKeyTitle',
      messageKey: 'nearDiscoveryEmptyPrivateKey',
      showCreateNamed: false,
      showUseImplicit: false,
      showTruncation: input.truncated
    }
  }
  const mlDsaOnly = input.keyScheme === 'ml-dsa-65' && input.flow === 'ledger'
  return {
    titleKey: null,
    messageKey: mlDsaOnly ? 'nearDiscoveryEmptyMlDsa' : 'nearDiscoveryEmptyEd25519',
    showCreateNamed: input.flow === 'mnemonic' && input.networkMode === 'mainnet',
    showUseImplicit: input.flow === 'mnemonic' || !mlDsaOnly,
    showTruncation: input.truncated
  }
}

export function defaultNearDiscoverySelection(
  accounts: readonly {
    readonly accountId: string
    readonly kind: NearAccountKind
    readonly alreadyImported: boolean
    readonly fullAccess?: boolean
    readonly balanceYocto?: string | null
  }[]
): readonly string[] {
  const named = accounts.find(
    account => account.kind === 'named' && discoverySelectionOpen(account)
  )
  if (named) return [named.accountId]
  const implicit = accounts.find(
    account => account.kind === 'implicit' && discoverySelectionOpen(account)
  )
  return implicit ? [implicit.accountId] : []
}

export function nextNearDiscoverySelection(
  mode: NearDiscoveryMode,
  selectedAccountIds: readonly string[],
  account: {
    readonly accountId: string
    readonly alreadyImported: boolean
    readonly fullAccess?: boolean
    readonly balanceYocto?: string | null
  }
): readonly string[] {
  if (!discoverySelectionOpen(account)) return selectedAccountIds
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

/** Account id shown under the discovery title. Short ids stay intact. */
export function nearDiscoveryAccountSubtitle(accountId: string): string {
  if (accountId.length <= NEAR_DISCOVERY_ID_HEAD + NEAR_DISCOVERY_ID_TAIL) return accountId
  return `${accountId.slice(0, NEAR_DISCOVERY_ID_HEAD)}…${accountId.slice(-NEAR_DISCOVERY_ID_TAIL)}`
}

export function nearDiscoveryRowView(account: NearDiscoveryAccount): NearDiscoveryRowView {
  const named = account.kind === 'named'
  const blocked = privateKeyNearAccountBlocked({
    fullAccess: account.fullAccess,
    balanceYocto: account.balanceYocto,
    alreadyImported: account.alreadyImported
  })
  const keyRemoved =
    account.alreadyImported === false &&
    account.balanceYocto !== null &&
    account.fullAccess === false
  return {
    title: account.accountId,
    primaryText: named ? account.accountId : null,
    primaryLabelKey: named ? null : 'nearImplicitAccount',
    secondaryText: named ? null : formatSortAddress(account.accountId),
    disabled: account.alreadyImported || blocked,
    hintKey: keyRemoved ? 'nearPrivateKeyRemoved' : null,
    keyLabelKeys: SCHEME_ORDER.filter(scheme => account.keySchemes.includes(scheme)).map(
      scheme => KEY_LABEL_KEY[scheme]
    ),
    balance: discoveryBalance(account)
  }
}

function discoverySelectionOpen(account: {
  readonly alreadyImported: boolean
  readonly fullAccess?: boolean
  readonly balanceYocto?: string | null
}): boolean {
  return (
    !account.alreadyImported &&
    !privateKeyNearAccountBlocked({
      fullAccess: account.fullAccess === true,
      balanceYocto: account.balanceYocto ?? null,
      alreadyImported: account.alreadyImported
    })
  )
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

export type NearImportPageSelection =
  | { readonly type: 'create-named' }
  | { readonly type: 'named'; readonly accountId: string }
  | { readonly type: 'bound-implicit'; readonly accountId: string }
  | { readonly type: 'implicit' }

export type NearImportPageAction = 'create-named' | 'start-implicit' | 'adopt'

export interface NearImportPageAccount {
  readonly accountId: string
  readonly balanceYocto: string | null
  readonly alreadyImported: boolean
  readonly balanceState: NearDiscoveryBalanceState
}

export interface NearImportPageInput {
  readonly network: 'mainnet' | 'testnet'
  readonly implicitAddress: string
  readonly implicitExists: boolean
  readonly implicitBalanceYocto: string | null
  readonly implicitBalanceState: NearDiscoveryBalanceState
  readonly implicitAlreadyImported: boolean
  readonly implicitEd25519FullAccess: boolean | null
  readonly namedAccounts: readonly NearImportPageAccount[]
  readonly boundImplicitAccounts: readonly NearImportPageAccount[]
  readonly truncated: boolean
  readonly namedLookup: 'ready' | 'unavailable'
  readonly matchingWalletName: string | null
  readonly matchingNearAccountId?: string | null
  readonly indexZeroKeyHeldByPrivateKey?: boolean
}

export interface NearImportPageRowView {
  readonly selection: NearImportPageSelection
  readonly labelKey: 'nearAccountKindNamed' | 'nearAccountKindImplicit' | null
  readonly accountId: string | null
  readonly balance: NearDiscoveryBalanceView | null
  readonly disabled: boolean
  readonly hintKey: 'nearPhraseKeyRemoved' | null
}

export interface NearImportPageView {
  readonly showCreateNamed: boolean
  readonly showPrivateKeyImportWarning: boolean
  readonly rows: readonly NearImportPageRowView[]
  readonly defaultSelection: NearImportPageSelection | null
  readonly truncated: boolean
  readonly blockedWalletName: string | null
}

export function nearImportPageView(input: NearImportPageInput): NearImportPageView {
  const matchedWalletName =
    typeof input.matchingWalletName === 'string' && input.matchingWalletName.length > 0
      ? input.matchingWalletName
      : null
  const named = input.namedAccounts.filter(account => account.accountId !== input.implicitAddress)
  const boundImplicit = input.boundImplicitAccounts.filter(
    account => account.accountId !== input.implicitAddress
  )
  const indexZeroKeyHeldByPrivateKey = input.indexZeroKeyHeldByPrivateKey === true
  const showCreateNamed =
    input.namedLookup !== 'unavailable' &&
    input.network === 'mainnet' &&
    (indexZeroKeyHeldByPrivateKey || (named.length === 0 && boundImplicit.length === 0))
  const rows: NearImportPageRowView[] = []
  for (const account of named) {
    rows.push(importAccountRow(account, { type: 'named', accountId: account.accountId }, null))
  }
  for (const account of boundImplicit) {
    rows.push(
      importAccountRow(
        account,
        { type: 'bound-implicit', accountId: account.accountId },
        'nearAccountKindImplicit'
      )
    )
  }
  if (showCreateNamed) {
    rows.push({
      selection: { type: 'create-named' },
      labelKey: 'nearAccountKindNamed',
      accountId: null,
      balance: null,
      disabled: false,
      hintKey: null
    })
  }
  const phraseKeyRemoved =
    !input.implicitAlreadyImported &&
    implicitNearImportBlocked({
      exists: input.implicitExists,
      ed25519FullAccess: input.implicitEd25519FullAccess === true
    })
  rows.push({
    selection: { type: 'implicit' },
    labelKey: 'nearAccountKindImplicit',
    accountId: input.implicitAddress,
    balance: discoveryBalance({
      accountId: input.implicitAddress,
      kind: 'implicit',
      balanceYocto: input.implicitBalanceYocto,
      keySchemes: [],
      fullAccess: false,
      alreadyImported: input.implicitAlreadyImported,
      balanceState: input.implicitBalanceState
    }),
    disabled: input.implicitAlreadyImported || phraseKeyRemoved,
    hintKey: phraseKeyRemoved ? 'nearPhraseKeyRemoved' : null
  })
  const visibleRows = matchedWalletName ? rows.map(row => ({ ...row, disabled: true })) : rows
  const listedAccountId =
    typeof input.matchingNearAccountId === 'string' &&
    visibleRows.some(row => row.accountId === input.matchingNearAccountId)
      ? input.matchingNearAccountId
      : null
  return {
    showCreateNamed,
    showPrivateKeyImportWarning:
      matchedWalletName === null && named.length + boundImplicit.length > 1,
    rows: visibleRows,
    defaultSelection: matchedWalletName === null ? defaultImportPageSelection(visibleRows) : null,
    truncated: input.truncated,
    blockedWalletName: listedAccountId ?? matchedWalletName
  }
}

function importAccountRow(
  account: NearImportPageAccount,
  selection: NearImportPageSelection,
  labelKey: NearImportPageRowView['labelKey']
): NearImportPageRowView {
  return {
    selection,
    labelKey,
    accountId: account.accountId,
    balance: discoveryBalance({
      accountId: account.accountId,
      kind: selection.type === 'bound-implicit' ? 'implicit' : 'named',
      balanceYocto: account.balanceYocto,
      keySchemes: [],
      fullAccess: false,
      alreadyImported: account.alreadyImported,
      balanceState: account.balanceState
    }),
    disabled: account.alreadyImported,
    hintKey: null
  }
}

export function nearImportPageAction(input: {
  readonly selection: NearImportPageSelection
  readonly implicitExists: boolean
  readonly implicitBalanceReady: boolean
  readonly allowImplicitCreate?: boolean
}): NearImportPageAction | null {
  if (input.selection.type === 'create-named') return 'create-named'
  if (input.selection.type === 'named' || input.selection.type === 'bound-implicit') return 'adopt'
  if (!input.implicitBalanceReady) return null
  if (!input.implicitExists && input.allowImplicitCreate === false) return null
  return input.implicitExists ? 'adopt' : 'start-implicit'
}

export interface PrivateKeyNearImportChoice {
  readonly accountId: string
  readonly kind: 'named' | 'implicit'
  readonly alreadyImported: boolean
  readonly existingWalletId?: string
  readonly existingAccountId?: string
}

export type PrivateKeyNearImportResolution =
  | { readonly type: 'import'; readonly accountIds: readonly string[] }
  | { readonly type: 'adopt'; readonly walletId: string; readonly accountId: string }
  | { readonly type: 'empty' }

export function resolvePrivateKeyNearImport(
  accounts: readonly PrivateKeyNearImportChoice[]
): PrivateKeyNearImportResolution {
  const fresh = accounts.filter(account => account.alreadyImported === false)
  if (fresh.length > 0) {
    return { type: 'import', accountIds: fresh.map(account => account.accountId) }
  }
  const adoptable = accounts.filter(
    (
      account
    ): account is PrivateKeyNearImportChoice & {
      readonly existingWalletId: string
      readonly existingAccountId: string
    } =>
      account.alreadyImported &&
      typeof account.existingWalletId === 'string' &&
      account.existingWalletId.length > 0 &&
      typeof account.existingAccountId === 'string' &&
      account.existingAccountId.length > 0
  )
  const chosen = adoptable.find(account => account.kind === 'named') ?? adoptable[0]
  if (!chosen) return { type: 'empty' }
  return {
    type: 'adopt',
    walletId: chosen.existingWalletId,
    accountId: chosen.existingAccountId
  }
}

export function nearPrivateKeyOpenTarget(accounts: readonly PrivateKeyNearImportChoice[]): {
  readonly walletId: string
  readonly accountId: string
  readonly label: string
} | null {
  if (accounts.length !== 1) return null
  const account = accounts[0]
  if (
    account === undefined ||
    account.alreadyImported !== true ||
    typeof account.existingWalletId !== 'string' ||
    account.existingWalletId.length === 0 ||
    typeof account.existingAccountId !== 'string' ||
    account.existingAccountId.length === 0
  ) {
    return null
  }
  return {
    walletId: account.existingWalletId,
    accountId: account.existingAccountId,
    label: account.accountId
  }
}

export function nearOpenImportedAccountText(accountId: string): string {
  return formatSortAddress(accountId)
}

export function importAccountsDuplicatePreview(input: {
  readonly matched: boolean
  readonly nearAccountId: string | null
  readonly nearAddress: string | null
}): {
  readonly showAccountTitle: boolean
  readonly nearAddress: string | null
  readonly continueBlocked: boolean
} {
  if (!input.matched) {
    return {
      showAccountTitle: true,
      nearAddress: input.nearAddress,
      continueBlocked: false
    }
  }
  return {
    showAccountTitle: false,
    nearAddress:
      input.nearAccountId !== null && input.nearAccountId.length > 0
        ? input.nearAccountId
        : input.nearAddress,
    continueBlocked: true
  }
}

export function nearImportPageButtonKey(
  action: NearImportPageAction
): 'nearCreateAccount' | 'continue' {
  return action === 'adopt' ? 'continue' : 'nearCreateAccount'
}

const IMPLICIT_ACCOUNT_ID = /^[0-9a-f]{64}$/

export function nearCalculatedImplicitAddress(
  candidates: readonly string[],
  excluded?: string | null
): string | null {
  for (const value of candidates) {
    if (!IMPLICIT_ACCOUNT_ID.test(value)) continue
    if (excluded && value === excluded) continue
    return value
  }
  return null
}

export function nearImportRequestsImplicitCreation(input: {
  readonly action: NearImportPageAction | null
  readonly network: 'mainnet' | 'testnet'
}): boolean {
  return input.action === 'start-implicit' && input.network === 'mainnet'
}

function defaultImportPageSelection(
  rows: readonly NearImportPageRowView[]
): NearImportPageSelection | null {
  const named = rows.find(row => row.selection.type === 'named' && !row.disabled)
  if (named) return named.selection
  const boundImplicit = rows.find(row => row.selection.type === 'bound-implicit' && !row.disabled)
  if (boundImplicit) return boundImplicit.selection
  const createNamed = rows.find(row => row.selection.type === 'create-named' && !row.disabled)
  if (createNamed) return createNamed.selection
  const implicit = rows.find(row => row.selection.type === 'implicit' && !row.disabled)
  return implicit?.selection ?? null
}

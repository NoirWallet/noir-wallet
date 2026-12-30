import { normalizeAccountName } from '@/core/wallet/account-name'
import type { AccountNetworkFamily } from '@/core/wallet/account-network-selection'
import {
  accountNetworkFamiliesIncludingNear,
  isAccountNetworkEnabled,
  parseSelectedNetworkFamilies
} from '@/core/wallet/account-network-selection'
import type { KeySource } from '@/types/wallet'
import { NEAR_NAMED_ACCOUNT_PATH } from './mnemonic-create'
import {
  implicitNearImportBlocked,
  planNearImportAccountCommit,
  type NearMnemonicImportPlan
} from './mnemonic-import'

export const NEAR_ADD_ACCOUNT_CHOICE_SESSION_KEY = 'nearAddAccountChoice'

export type NearChoiceEntry =
  | { readonly kind: 'onboarding' }
  | NearEnableEntry
  | NearAddAccountEntry

export interface NearEnableEntry {
  readonly kind: 'enable'
  readonly walletId: string
  readonly accountId: string
  /** The Networks save left every other family unchecked, so confirm must store NEAR alone. */
  readonly nearOnly?: true
}

export interface NearAddAccountEntry {
  readonly kind: 'add-account'
  readonly walletId: string
  readonly derivationIndex: number
  readonly birthdayHeight?: number
  readonly createdAccountId?: string
  readonly accountName?: string
  readonly selectedNetworkFamilies?: readonly AccountNetworkFamily[]
}

export type NearAccountChoiceSelection = 'implicit' | 'named' | 'bound-implicit' | 'create-named'

export type NearChoiceQuery =
  | { readonly status: 'onboarding' }
  | { readonly status: 'invalid' }
  | { readonly status: 'ready'; readonly entry: NearEnableEntry | NearAddAccountEntry }

export interface NearAccountChoiceCommitPlan {
  readonly accountIndex: number
  readonly allocateAccount: boolean
  readonly reuseAccountId: string | null
  readonly importPlan: NearMnemonicImportPlan
  readonly selectedAccountId: string | null
  readonly identity: string
  readonly implicitAddress: string
  readonly startOnChain: 'implicit' | 'named' | null
  readonly families: readonly AccountNetworkFamily[]
  readonly chainIds: readonly string[] | undefined
}

export interface NearAccountChoiceEffects {
  createAccount(input: {
    readonly walletId: string
    readonly derivationIndex: number
    readonly birthdayHeight?: number
    readonly accountName?: string
    readonly selectedNetworkFamilies?: readonly AccountNetworkFamily[]
  }): Promise<{ readonly accountId: string; readonly derivationIndex: number }>
  rememberCreatedAccount(entry: NearAddAccountEntry): Promise<void>
  saveNearIdentity(input: {
    readonly walletId: string
    readonly accountId: string
    readonly accountIndex: number
    readonly plan: NearMnemonicImportPlan
    readonly selectedAccountId: string | null
  }): Promise<void>
  writeChainAccount(input: {
    readonly walletId: string
    readonly accountId: string
    readonly identity: string
    readonly implicitAddress: string
  }): Promise<void>
  openChain(input: {
    readonly walletId: string
    readonly accountIndex: number
    readonly kind: 'implicit' | 'named'
    readonly nearAccountId: string
  }): Promise<boolean>
  startOnChainAccount(input: {
    readonly walletId: string
    readonly accountId: string
    readonly kind: 'implicit' | 'named'
    readonly nearAccountId: string
  }): Promise<boolean>
  setSelection(input: {
    readonly walletId: string
    readonly accountId: string
    readonly families: readonly AccountNetworkFamily[]
    readonly chainIds: readonly string[] | undefined
  }): Promise<void>
  sync(): Promise<void>
  clearAddAccountChoice(): Promise<void>
}

const ONBOARDING: NearChoiceQuery = Object.freeze({ status: 'onboarding' })
const INVALID_QUERY: NearChoiceQuery = Object.freeze({ status: 'invalid' })

export function nearAccountChoicePath(entry: NearEnableEntry | NearAddAccountEntry): string {
  const params = new URLSearchParams({ source: entry.kind, walletId: entry.walletId })
  if (entry.kind === 'enable') {
    params.set('accountId', entry.accountId)
    if (entry.nearOnly) params.set('nearOnly', '1')
  } else params.set('derivationIndex', String(entry.derivationIndex))
  return `${NEAR_NAMED_ACCOUNT_PATH}?${params.toString()}`
}

export function parseNearChoiceQuery(search: string): NearChoiceQuery {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  const source = params.get('source')
  if (source === null) return ONBOARDING
  const walletId = params.get('walletId')
  if (!isScopeId(walletId)) return INVALID_QUERY
  if (source === 'enable') {
    const accountId = params.get('accountId')
    if (!isScopeId(accountId)) return INVALID_QUERY
    const nearOnly = params.get('nearOnly')
    if (nearOnly !== null && nearOnly !== '1') return INVALID_QUERY
    return {
      status: 'ready',
      entry: {
        kind: 'enable',
        walletId,
        accountId,
        ...(nearOnly === '1' ? { nearOnly: true as const } : {})
      }
    }
  }
  if (source === 'add-account') {
    const derivationIndex = parseDerivationIndex(params.get('derivationIndex'))
    if (derivationIndex === null) return INVALID_QUERY
    return { status: 'ready', entry: { kind: 'add-account', walletId, derivationIndex } }
  }
  return INVALID_QUERY
}

export function parseNearAddAccountChoice(value: unknown): NearAddAccountEntry | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  const allowed = [
    'kind',
    'walletId',
    'derivationIndex',
    'birthdayHeight',
    'createdAccountId',
    'accountName',
    'selectedNetworkFamilies'
  ]
  if (
    keys.length < 3 ||
    keys.length > allowed.length ||
    keys.some(key => !allowed.includes(key)) ||
    !keys.includes('kind') ||
    !keys.includes('walletId') ||
    !keys.includes('derivationIndex')
  ) {
    return null
  }
  if (record.kind !== 'add-account' || !isScopeId(record.walletId)) return null
  if (!isDerivationIndex(record.derivationIndex)) return null
  let entry: NearAddAccountEntry = {
    kind: 'add-account',
    walletId: record.walletId,
    derivationIndex: record.derivationIndex
  }
  if (keys.includes('accountName')) {
    if (typeof record.accountName !== 'string') return null
    try {
      entry = { ...entry, accountName: normalizeAccountName(record.accountName) }
    } catch {
      return null
    }
  }
  if (keys.includes('selectedNetworkFamilies')) {
    try {
      entry = {
        ...entry,
        selectedNetworkFamilies: parseSelectedNetworkFamilies(record.selectedNetworkFamilies)
      }
    } catch {
      return null
    }
  }
  if (Object.prototype.hasOwnProperty.call(record, 'birthdayHeight')) {
    if (!isBirthdayHeight(record.birthdayHeight)) return null
    return withOptionalCreated(
      { ...entry, birthdayHeight: record.birthdayHeight },
      record,
      keys.includes('createdAccountId')
    )
  }
  return withOptionalCreated(entry, record, keys.includes('createdAccountId'))
}

export async function stageNearAddAccountChoice(entry: NearAddAccountEntry): Promise<void> {
  const parsed = parseNearAddAccountChoice(entry)
  if (!parsed) throw new Error('NEAR account choice is invalid')
  await chrome.storage.session.set({ [NEAR_ADD_ACCOUNT_CHOICE_SESSION_KEY]: parsed })
}

export async function readNearAddAccountChoice(): Promise<NearAddAccountEntry | null> {
  const stored = await chrome.storage.session.get(NEAR_ADD_ACCOUNT_CHOICE_SESSION_KEY)
  return parseNearAddAccountChoice(stored[NEAR_ADD_ACCOUNT_CHOICE_SESSION_KEY])
}

export async function clearNearAddAccountChoice(): Promise<void> {
  await chrome.storage.session.remove(NEAR_ADD_ACCOUNT_CHOICE_SESSION_KEY)
}

export function mergeNearAddAccountChoice(
  entry: NearAddAccountEntry,
  stored: NearAddAccountEntry | null
): NearAddAccountEntry | null {
  if (
    stored === null ||
    stored.walletId !== entry.walletId ||
    stored.derivationIndex !== entry.derivationIndex
  ) {
    return null
  }
  return stored
}

export function softwareMnemonicNearIsOn(input: {
  readonly nearChainEnabled: boolean
  readonly keySource: KeySource | undefined
  readonly accounts: readonly {
    readonly networkSelections?: Partial<Record<'mainnet' | 'testnet', readonly string[]>>
  }[]
  readonly network: 'mainnet' | 'testnet'
}): boolean {
  if (!input.nearChainEnabled) return false
  if (input.keySource !== undefined && input.keySource !== 'software') {
    return false
  }
  return input.accounts.some(account =>
    isAccountNetworkEnabled(
      { networkSelections: networkSelections(account.networkSelections) },
      input.network,
      'near'
    )
  )
}

export function decideSoftwareAddAccount(nearOn: boolean): 'choose-near-account' | 'create-now' {
  return nearOn ? 'choose-near-account' : 'create-now'
}

export function planAccountNetworkFamilySave(input: {
  readonly initial: readonly AccountNetworkFamily[]
  readonly selected: readonly AccountNetworkFamily[]
}):
  | { readonly action: 'choose-near'; readonly families: readonly AccountNetworkFamily[] }
  | { readonly action: 'save'; readonly families: readonly AccountNetworkFamily[] } {
  const enablingNear = input.selected.includes('near') && !input.initial.includes('near')
  if (!enablingNear) return { action: 'save', families: Object.freeze([...input.selected]) }
  return {
    action: 'choose-near',
    families: Object.freeze(input.selected.filter(family => family !== 'near'))
  }
}

export function chainSelectionIncludingNear(
  current: readonly string[] | undefined,
  nearChainId: string
): readonly string[] | undefined {
  if (current === undefined) return undefined
  if (current.includes(nearChainId)) return Object.freeze([...current])
  return Object.freeze([...current, nearChainId])
}

export function planNearAccountChoiceCommit(input: {
  readonly entry: NearEnableEntry | NearAddAccountEntry
  readonly accountIndex: number
  readonly network: 'mainnet' | 'testnet'
  readonly wordCount: 12 | 24
  readonly selection: NearAccountChoiceSelection
  readonly nearAccountId: string
  readonly mlDsaFullAccess: boolean
  readonly implicitAddress: string
  readonly implicitExists: boolean
  readonly ed25519FullAccess: boolean
  readonly blocked: boolean
  readonly currentFamilies: readonly AccountNetworkFamily[] | undefined
  readonly currentChainIds: readonly string[] | undefined
  readonly nearChainId: string
  readonly existingAccountId: string | null
}): NearAccountChoiceCommitPlan | null {
  if (input.blocked || !isDerivationIndex(input.accountIndex)) return null
  if (input.selection === 'create-named' && input.network !== 'mainnet') return null
  if (input.selection === 'implicit' && !input.implicitExists && input.network !== 'mainnet') {
    return null
  }
  if (
    input.selection === 'implicit' &&
    implicitNearImportBlocked({
      exists: input.implicitExists,
      ed25519FullAccess: input.ed25519FullAccess
    })
  ) {
    return null
  }
  const identity = input.selection === 'implicit' ? input.implicitAddress : input.nearAccountId
  const mlDsaFullAccess =
    input.selection === 'create-named' ? input.wordCount === 24 : input.mlDsaFullAccess
  const ed25519FullAccess = input.selection === 'create-named' ? true : input.ed25519FullAccess
  const importPlan = planNearImportAccountCommit({
    network: input.network,
    wordCount: input.wordCount,
    accountIndex: input.accountIndex,
    selection:
      input.selection === 'implicit'
        ? { type: 'implicit', mlDsaFullAccess }
        : {
            type: input.selection === 'bound-implicit' ? 'bound-implicit' : 'named',
            accountId: identity,
            mlDsaFullAccess,
            ...(ed25519FullAccess ? { ed25519FullAccess: true } : {})
          },
    ...(input.selection === 'implicit'
      ? {
          implicitAccount: {
            exists: input.implicitExists,
            ed25519FullAccess: input.ed25519FullAccess
          }
        }
      : { implicitAddress: input.implicitAddress })
  })
  if (importPlan.keys.length === 0 && importPlan.pin === null) return null
  if (
    input.entry.kind === 'add-account' &&
    input.entry.createdAccountId !== undefined &&
    input.existingAccountId !== input.entry.createdAccountId
  ) {
    return null
  }
  const reuseAccountId =
    input.entry.kind === 'enable'
      ? input.entry.accountId
      : (input.entry.createdAccountId ?? input.existingAccountId)
  // A missing selection means every family except NEAR is on. Writing only NEAR would turn those off.
  const nearOnly = input.entry.kind === 'enable' && input.entry.nearOnly === true
  const families = nearOnly
    ? Object.freeze(['near'] as const)
    : input.entry.kind === 'add-account'
      ? accountNetworkFamiliesIncludingNear(input.entry.selectedNetworkFamilies)
      : accountNetworkFamiliesIncludingNear(input.currentFamilies)
  return {
    accountIndex: input.accountIndex,
    allocateAccount: reuseAccountId === null,
    reuseAccountId,
    importPlan,
    selectedAccountId: input.selection === 'implicit' ? null : identity,
    identity,
    implicitAddress: input.implicitAddress,
    startOnChain:
      input.network !== 'mainnet'
        ? null
        : input.selection === 'create-named'
          ? 'named'
          : input.selection === 'implicit' && !input.implicitExists
            ? 'implicit'
            : null,
    families,
    chainIds:
      input.entry.kind === 'add-account'
        ? undefined
        : nearOnly
          ? Object.freeze([input.nearChainId])
          : chainSelectionIncludingNear(input.currentChainIds, input.nearChainId)
  }
}

export async function executeNearAccountChoiceCommit(
  input: {
    readonly entry: NearEnableEntry | NearAddAccountEntry
    readonly plan: NearAccountChoiceCommitPlan
  },
  effects: NearAccountChoiceEffects
): Promise<
  { readonly status: 'committed'; readonly accountId: string } | { readonly status: 'unavailable' }
> {
  if (input.plan.startOnChain !== null) {
    const opened = await effects.openChain({
      walletId: input.entry.walletId,
      accountIndex: input.plan.accountIndex,
      kind: input.plan.startOnChain,
      nearAccountId: input.plan.identity
    })
    if (!opened) return { status: 'unavailable' }
  }
  let accountId = input.plan.reuseAccountId
  if (input.plan.allocateAccount) {
    if (input.entry.kind !== 'add-account') return { status: 'unavailable' }
    const created = await effects.createAccount({
      walletId: input.entry.walletId,
      derivationIndex: input.plan.accountIndex,
      ...(input.entry.birthdayHeight === undefined
        ? {}
        : { birthdayHeight: input.entry.birthdayHeight }),
      ...(input.entry.accountName === undefined ? {} : { accountName: input.entry.accountName }),
      ...(input.entry.selectedNetworkFamilies === undefined
        ? {}
        : { selectedNetworkFamilies: input.entry.selectedNetworkFamilies })
    })
    if (created.derivationIndex !== input.plan.accountIndex) return { status: 'unavailable' }
    accountId = created.accountId
    await effects.rememberCreatedAccount({ ...input.entry, createdAccountId: accountId })
  }
  if (accountId === null) return { status: 'unavailable' }
  await effects.saveNearIdentity({
    walletId: input.entry.walletId,
    accountId,
    accountIndex: input.plan.accountIndex,
    plan: input.plan.importPlan,
    selectedAccountId: input.plan.selectedAccountId
  })
  await effects.writeChainAccount({
    walletId: input.entry.walletId,
    accountId,
    identity: input.plan.identity,
    implicitAddress: input.plan.implicitAddress
  })
  if (input.plan.startOnChain !== null) {
    const created = await effects.startOnChainAccount({
      walletId: input.entry.walletId,
      accountId,
      kind: input.plan.startOnChain,
      nearAccountId: input.plan.identity
    })
    if (!created) return { status: 'unavailable' }
  }
  await effects.setSelection({
    walletId: input.entry.walletId,
    accountId,
    families: input.plan.families,
    chainIds: input.plan.chainIds
  })
  await effects.sync()
  if (input.entry.kind === 'add-account') await effects.clearAddAccountChoice()
  return { status: 'committed', accountId }
}

function withOptionalCreated(
  entry: NearAddAccountEntry,
  record: Record<string, unknown>,
  hasCreated: boolean
): NearAddAccountEntry | null {
  if (!hasCreated) return entry
  if (!isScopeId(record.createdAccountId)) return null
  return { ...entry, createdAccountId: record.createdAccountId }
}

function networkSelections(
  value: Partial<Record<'mainnet' | 'testnet', readonly string[]>> | undefined
):
  | { mainnet?: readonly AccountNetworkFamily[]; testnet?: readonly AccountNetworkFamily[] }
  | undefined {
  if (value === undefined) return undefined
  return {
    ...(value.mainnet === undefined
      ? {}
      : { mainnet: value.mainnet as readonly AccountNetworkFamily[] }),
    ...(value.testnet === undefined
      ? {}
      : { testnet: value.testnet as readonly AccountNetworkFamily[] })
  }
}

function isScopeId(value: unknown): value is string {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= 128 && value.trim() === value
  )
}

function parseDerivationIndex(value: string | null): number | null {
  if (value === null || !/^(0|[1-9][0-9]*)$/.test(value)) return null
  const index = Number(value)
  return isDerivationIndex(index) ? index : null
}

function isDerivationIndex(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < 2 ** 31
}

function isBirthdayHeight(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 0xffffffff
  )
}

import { parseNearAccountId } from './identifiers'
import {
  createNearMnemonicCreateFinish,
  type NearMnemonicAccountKind,
  type NearMnemonicCreateRoute,
  type NearMnemonicCreateRouteName,
  type NearMnemonicCreateSource,
  type NearMnemonicKeyScheme
} from './mnemonic-create'

export const NEAR_MNEMONIC_IMPORT_CHOICE_SESSION_KEY = 'nearMnemonicImportChoice'
export const NEAR_IMPORT_ACCOUNT_PAGE_SESSION_KEY = 'nearImportAccountPage'

const IMPLICIT_ACCOUNT_ID = /^[0-9a-f]{64}$/

export type NearMnemonicImportChoice =
  | { readonly kind: 'skip' }
  | { readonly kind: 'implicit'; readonly mlDsaFullAccess?: boolean }
  | { readonly kind: 'create-named' }
  | { readonly kind: 'pending' }
  | {
      readonly kind: 'discovered'
      readonly accountId: string
      readonly mlDsaFullAccess: boolean
    }

export type NearImportIntent =
  | { readonly type: 'implicit'; readonly mlDsaFullAccess?: boolean }
  | { readonly type: 'create-named' }
  | { readonly type: 'pending' }
  | { readonly type: 'discovered'; readonly accountId: string; readonly mlDsaFullAccess: boolean }

export interface NearImportAccountPageMarker {
  readonly wordCount: 12 | 24
}

export interface NearMnemonicImportInput {
  readonly source: NearMnemonicCreateSource
  readonly mode: 'create' | 'import'
  readonly network: 'mainnet' | 'testnet'
  readonly nearSelected: boolean
  readonly wordCount: number
  readonly duplicate: boolean
  readonly accountIndex: number
  readonly choice: NearMnemonicImportChoice
}

export interface NearMnemonicImportKeyPlan {
  readonly scheme: NearMnemonicKeyScheme
  readonly addedAt: boolean
  readonly account: 'implicit' | 'selected'
}

export interface NearMnemonicImportPlan {
  readonly route: NearMnemonicCreateRoute
  readonly keys: readonly NearMnemonicImportKeyPlan[]
  readonly primary: NearMnemonicKeyScheme | null
  readonly pin: 'implicit' | 'selected' | null
  readonly startImplicit: boolean
}

export interface NearImportPreviewCandidate {
  readonly accountId: string
  readonly kind: 'named' | 'implicit'
  readonly balanceYocto: string | null
  readonly keySchemes: readonly NearMnemonicKeyScheme[]
  readonly fullAccess: boolean
  readonly alreadyImported: boolean
  readonly mlDsaFullAccess: boolean
}

export interface NearMnemonicImportSavedKey {
  readonly scheme: NearMnemonicKeyScheme
  readonly publicKey: string
  readonly nearAccountId: string
  readonly addedAt?: number
  readonly publicKeyHash?: string
  readonly signer:
    | { readonly kind: 'account' }
    | { readonly kind: 'wallet-seed'; readonly accountIndex: 0 }
}

export interface NearMnemonicImportDerivedKey {
  readonly publicKey: string
  readonly publicKeyHash?: string
  readonly implicitAddress: string
}

export interface NearMnemonicImportEffect {
  derive(scheme: NearMnemonicKeyScheme): Promise<NearMnemonicImportDerivedKey>
  save(record: NearMnemonicImportSavedKey): Promise<void>
  setPrimary(scheme: NearMnemonicKeyScheme, publicKey: string): Promise<void>
  pin(address: string, implicitAddress: string): Promise<void>
  startImplicit(): Promise<unknown>
  now(): number
}

const SKIPPED: NearMnemonicImportPlan = Object.freeze({
  route: 'congratulations',
  keys: Object.freeze([]),
  primary: null,
  pin: null,
  startImplicit: false
})

const LOCAL_ED25519 = Object.freeze({
  scheme: 'ed25519' as const,
  addedAt: false,
  account: 'implicit' as const
})
const CONFIRMED_ED25519 = Object.freeze({
  scheme: 'ed25519' as const,
  addedAt: true,
  account: 'selected' as const
})
const LOCAL_ML_DSA = Object.freeze({
  scheme: 'ml-dsa-65' as const,
  addedAt: false,
  account: 'implicit' as const
})
const CONFIRMED_ML_DSA = Object.freeze({
  scheme: 'ml-dsa-65' as const,
  addedAt: true,
  account: 'selected' as const
})
const CONFIRMED_IMPLICIT_ML_DSA = Object.freeze({
  scheme: 'ml-dsa-65' as const,
  addedAt: true,
  account: 'implicit' as const
})

export function shouldSyncImportedSoftwareWallet(duplicate: boolean): boolean {
  return duplicate === false
}

export function resolveNearMnemonicImportChoice(input: {
  readonly nearSelected: boolean
  readonly kind: NearMnemonicAccountKind
  readonly intent: NearImportIntent | null
}): NearMnemonicImportChoice {
  if (!input.nearSelected) return { kind: 'skip' }
  if (input.kind === 'implicit' || input.intent?.type === 'implicit') {
    return {
      kind: 'implicit',
      mlDsaFullAccess: input.intent?.type === 'implicit' && input.intent.mlDsaFullAccess === true
    }
  }
  if (input.intent?.type === 'create-named') return { kind: 'create-named' }
  if (input.intent?.type === 'pending') return { kind: 'pending' }
  if (input.intent?.type === 'discovered') {
    return {
      kind: 'discovered',
      accountId: input.intent.accountId,
      mlDsaFullAccess: input.intent.mlDsaFullAccess
    }
  }
  return { kind: 'skip' }
}

export function nearImportDisplayedAddress(input: {
  readonly candidates: readonly { readonly accountId: string }[]
  readonly implicitAddress: string
}): string | null {
  if (input.candidates.length > 1) return null
  if (input.candidates.length === 1) return input.candidates[0]?.accountId ?? input.implicitAddress
  return input.implicitAddress
}

export function nearImportNeedsAccountChoice(input: {
  readonly nearSelected: boolean
  readonly candidateCount: number
}): boolean {
  // A selected NEAR import still chooses an account. The discovery page opens
  // before the wallet exists when that choice is pending.
  void input.candidateCount
  return input.nearSelected
}

/** Testnet with no named account stays implicit. Every other NEAR import chooses on the discovery page. */
export function nearImportContinueIntent(input: {
  readonly network: 'mainnet' | 'testnet'
  readonly namedCandidateCount: number
  readonly mlDsaFullAccess: boolean
}): NearImportIntent {
  if (input.network !== 'mainnet' && input.namedCandidateCount <= 0) {
    return { type: 'implicit', mlDsaFullAccess: input.mlDsaFullAccess === true }
  }
  return { type: 'pending' }
}

/** The discovery page opens only for a selected import that still has to choose an account. */
export function nearMnemonicImportOpensAccountPage(input: {
  readonly nearSelected: boolean
  readonly intent: NearImportIntent | null
}): boolean {
  return input.nearSelected === true && input.intent?.type === 'pending'
}

/** An existing implicit account whose derived ed25519 key is no longer full access cannot be imported. */
export function implicitNearImportBlocked(input: {
  readonly exists: boolean
  readonly ed25519FullAccess: boolean
}): boolean {
  return input.exists === true && input.ed25519FullAccess === false
}

export function planNearImportAccountCommit(input: {
  readonly network: 'mainnet' | 'testnet'
  readonly wordCount: number
  readonly selection:
    | { readonly type: 'implicit'; readonly mlDsaFullAccess: boolean }
    | { readonly type: 'named'; readonly accountId: string; readonly mlDsaFullAccess: boolean }
  readonly implicitAccount?: {
    readonly exists: boolean
    readonly ed25519FullAccess: boolean
  }
}): NearMnemonicImportPlan {
  if (
    input.selection.type === 'implicit' &&
    input.implicitAccount !== undefined &&
    implicitNearImportBlocked(input.implicitAccount)
  ) {
    return SKIPPED
  }
  const choice: NearMnemonicImportChoice =
    input.selection.type === 'implicit'
      ? { kind: 'implicit', mlDsaFullAccess: input.selection.mlDsaFullAccess }
      : {
          kind: 'discovered',
          accountId: input.selection.accountId,
          mlDsaFullAccess: input.selection.mlDsaFullAccess
        }
  const plan = planNearMnemonicImport({
    source: 'mnemonic',
    mode: 'import',
    network: input.network,
    nearSelected: true,
    wordCount: input.wordCount,
    duplicate: false,
    accountIndex: 0,
    choice
  })
  if (!plan.startImplicit) return plan
  return Object.freeze({
    route: plan.route,
    keys: plan.keys,
    primary: plan.primary,
    pin: plan.pin,
    startImplicit: false
  })
}

export function nearImportInitialAccountKind(candidateCount: number): 'named' | 'implicit' {
  return candidateCount === 0 ? 'implicit' : 'named'
}

export function nearImportDirectIntent(
  candidates: readonly { readonly accountId: string; readonly mlDsaFullAccess: boolean }[]
): NearImportIntent | null {
  if (candidates.length > 1) return null
  const candidate = candidates[0]
  if (!candidate) return { type: 'implicit' }
  return {
    type: 'discovered',
    accountId: candidate.accountId,
    mlDsaFullAccess: candidate.mlDsaFullAccess
  }
}

export function planNearMnemonicImport(input: NearMnemonicImportInput): NearMnemonicImportPlan {
  if (!canImportNearAccount(input) || input.choice.kind === 'skip') return SKIPPED
  if (input.choice.kind === 'pending' || input.choice.kind === 'create-named') {
    if (input.choice.kind === 'create-named' && input.network !== 'mainnet') return SKIPPED
    return localNamedAccountPlan(input.wordCount)
  }
  if (input.choice.kind === 'implicit') {
    const mlDsa = input.wordCount === 24 && input.choice.mlDsaFullAccess === true
    return Object.freeze({
      route: 'congratulations',
      keys: Object.freeze(mlDsa ? [LOCAL_ED25519, CONFIRMED_IMPLICIT_ML_DSA] : [LOCAL_ED25519]),
      primary: mlDsa ? 'ml-dsa-65' : 'ed25519',
      pin: input.network === 'mainnet' ? 'implicit' : null,
      startImplicit: input.network === 'mainnet'
    })
  }
  if (!isSelectableNearAccountId(input.choice.accountId)) return SKIPPED
  const mlDsa = input.wordCount === 24 && input.choice.mlDsaFullAccess
  return Object.freeze({
    route: 'congratulations',
    keys: Object.freeze(mlDsa ? [LOCAL_ED25519, CONFIRMED_ML_DSA] : [CONFIRMED_ED25519]),
    primary: mlDsa ? 'ml-dsa-65' : 'ed25519',
    pin: input.network === 'mainnet' ? 'selected' : null,
    startImplicit: false
  })
}

export async function applyNearMnemonicImportPlan(
  plan: NearMnemonicImportPlan,
  effect: NearMnemonicImportEffect,
  selectedAccountId: string | null
): Promise<NearMnemonicCreateRouteName> {
  const finish = createNearMnemonicCreateFinish({
    plan: {
      route: plan.route,
      keys: plan.keys.map(key => ({ scheme: key.scheme })),
      primary: plan.primary,
      pinImplicit: false,
      startImplicit: plan.startImplicit
    },
    start: () => effect.startImplicit()
  })
  if (plan.keys.length === 0 && plan.pin === null && !plan.startImplicit) return finish()
  if (plan.keys.filter(key => key.scheme === 'ml-dsa-65').length > 1) {
    throw new Error('NEAR mnemonic import stores one ML-DSA key')
  }
  if (!plan.keys.some(key => key.scheme === 'ed25519')) {
    throw new Error('NEAR mnemonic import requires an ed25519 key')
  }
  const selected =
    plan.pin === 'selected' || plan.keys.some(key => key.account === 'selected')
      ? requireSelectedAccount(selectedAccountId)
      : null
  const ed25519 = await effect.derive('ed25519')
  const implicitAddress = ed25519.implicitAddress
  const mlDsa = plan.keys.some(key => key.scheme === 'ml-dsa-65')
    ? await effect.derive('ml-dsa-65')
    : null
  if (mlDsa && (typeof mlDsa.publicKeyHash !== 'string' || mlDsa.publicKeyHash.length === 0)) {
    throw new Error('NEAR ML-DSA public key hash is required')
  }
  for (const key of plan.keys) {
    const nearAccountId = key.account === 'selected' ? selected : implicitAddress
    if (nearAccountId === null) throw new Error('NEAR import account is missing')
    if (key.scheme === 'ed25519') {
      await effect.save({
        scheme: 'ed25519',
        publicKey: ed25519.publicKey,
        nearAccountId,
        signer: { kind: 'account' },
        ...(key.addedAt ? { addedAt: effect.now() } : {})
      })
    } else if (mlDsa?.publicKeyHash) {
      await effect.save({
        scheme: 'ml-dsa-65',
        publicKey: mlDsa.publicKey,
        publicKeyHash: mlDsa.publicKeyHash,
        nearAccountId,
        signer: { kind: 'wallet-seed', accountIndex: 0 },
        ...(key.addedAt ? { addedAt: effect.now() } : {})
      })
    }
  }
  if (plan.primary === 'ml-dsa-65' && mlDsa) await effect.setPrimary('ml-dsa-65', mlDsa.publicKey)
  else if (plan.primary === 'ed25519') await effect.setPrimary('ed25519', ed25519.publicKey)
  if (plan.pin === 'implicit') await effect.pin(implicitAddress, implicitAddress)
  else if (plan.pin === 'selected' && selected) await effect.pin(selected, implicitAddress)
  return finish()
}

export function nearImportPreviewCandidate(input: {
  readonly accountId: string
  readonly kind: 'named' | 'implicit'
  readonly balanceYocto: string | null
  readonly keySchemes: readonly NearMnemonicKeyScheme[]
  readonly fullAccess: boolean
  readonly alreadyImported: boolean
  readonly mlDsaFullAccess: boolean
}): NearImportPreviewCandidate | null {
  if (!isSelectableNearAccountId(input.accountId)) return null
  return Object.freeze({
    accountId: input.accountId,
    kind: input.kind === 'implicit' ? 'implicit' : 'named',
    balanceYocto: parseNearYoctoBalance(input.balanceYocto),
    keySchemes: Object.freeze(uniqueSchemes(input.keySchemes)),
    fullAccess: input.fullAccess === true,
    alreadyImported: input.alreadyImported === true,
    mlDsaFullAccess: input.mlDsaFullAccess === true
  })
}

export function parseNearImportPreviewCandidate(value: unknown): NearImportPreviewCandidate {
  const record = readRecord(value)
  assertExactKeys(record, [
    'accountId',
    'kind',
    'balanceYocto',
    'keySchemes',
    'fullAccess',
    'alreadyImported',
    'mlDsaFullAccess'
  ])
  if (record.kind !== 'named' && record.kind !== 'implicit') {
    throw new Error('NEAR import candidate is invalid')
  }
  if (typeof record.accountId !== 'string' || !Array.isArray(record.keySchemes)) {
    throw new Error('NEAR import candidate is invalid')
  }
  const candidate = nearImportPreviewCandidate({
    accountId: record.accountId,
    kind: record.kind,
    balanceYocto: parseNearYoctoBalance(record.balanceYocto),
    keySchemes: record.keySchemes.map(parseScheme),
    fullAccess: record.fullAccess === true,
    alreadyImported: record.alreadyImported === true,
    mlDsaFullAccess: record.mlDsaFullAccess === true
  })
  if (!candidate) throw new Error('NEAR import candidate is invalid')
  return candidate
}

export async function stageNearMnemonicImportChoice(
  choice: NearMnemonicImportChoice
): Promise<void> {
  await chrome.storage.session.set({
    [NEAR_MNEMONIC_IMPORT_CHOICE_SESSION_KEY]: serializeChoice(choice)
  })
}

export async function stageNearImportAccountPage(wordCount: 12 | 24): Promise<void> {
  const marker: NearImportAccountPageMarker = { wordCount }
  await chrome.storage.session.set({ [NEAR_IMPORT_ACCOUNT_PAGE_SESSION_KEY]: marker })
}

export async function readNearImportAccountPage(): Promise<NearImportAccountPageMarker | null> {
  const stored = await chrome.storage.session.get(NEAR_IMPORT_ACCOUNT_PAGE_SESSION_KEY)
  return parseNearImportAccountPage(stored[NEAR_IMPORT_ACCOUNT_PAGE_SESSION_KEY])
}

export async function clearNearImportAccountPage(): Promise<void> {
  await chrome.storage.session.remove(NEAR_IMPORT_ACCOUNT_PAGE_SESSION_KEY)
}

export function parseNearImportAccountPage(value: unknown): NearImportAccountPageMarker | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (Object.keys(record).length !== 1) return null
  if (record.wordCount !== 12 && record.wordCount !== 24) return null
  return { wordCount: record.wordCount }
}

export async function takeNearMnemonicImportChoice(): Promise<NearMnemonicImportChoice | null> {
  const stored = await chrome.storage.session.get(NEAR_MNEMONIC_IMPORT_CHOICE_SESSION_KEY)
  await chrome.storage.session.remove(NEAR_MNEMONIC_IMPORT_CHOICE_SESSION_KEY)
  if (!Object.prototype.hasOwnProperty.call(stored, NEAR_MNEMONIC_IMPORT_CHOICE_SESSION_KEY)) {
    return null
  }
  return parseNearMnemonicImportChoice(stored[NEAR_MNEMONIC_IMPORT_CHOICE_SESSION_KEY])
}

export function parseNearMnemonicImportChoice(value: unknown): NearMnemonicImportChoice {
  const record = readRecord(value)
  if (record.kind === 'skip' || record.kind === 'create-named' || record.kind === 'pending') {
    assertExactKeys(record, ['kind'])
    return { kind: record.kind }
  }
  if (record.kind === 'implicit') {
    if (Object.prototype.hasOwnProperty.call(record, 'mlDsaFullAccess')) {
      assertExactKeys(record, ['kind', 'mlDsaFullAccess'])
      if (typeof record.mlDsaFullAccess !== 'boolean') {
        throw new Error('NEAR import choice is invalid')
      }
      return { kind: 'implicit', mlDsaFullAccess: record.mlDsaFullAccess }
    }
    assertExactKeys(record, ['kind'])
    return { kind: 'implicit', mlDsaFullAccess: false }
  }
  if (record.kind !== 'discovered') throw new Error('NEAR import choice is invalid')
  assertExactKeys(record, ['kind', 'accountId', 'mlDsaFullAccess'])
  if (typeof record.accountId !== 'string' || typeof record.mlDsaFullAccess !== 'boolean') {
    throw new Error('NEAR import choice is invalid')
  }
  if (!isSelectableNearAccountId(record.accountId)) {
    throw new Error('NEAR import choice is invalid')
  }
  return {
    kind: 'discovered',
    accountId: record.accountId,
    mlDsaFullAccess: record.mlDsaFullAccess
  }
}

function serializeChoice(choice: NearMnemonicImportChoice): NearMnemonicImportChoice {
  return parseNearMnemonicImportChoice(choice)
}

function localNamedAccountPlan(wordCount: number): NearMnemonicImportPlan {
  return wordCount === 24
    ? Object.freeze({
        route: 'near-named-account',
        keys: Object.freeze([LOCAL_ED25519, LOCAL_ML_DSA]),
        primary: 'ml-dsa-65',
        pin: null,
        startImplicit: false
      })
    : Object.freeze({
        route: 'near-named-account',
        keys: Object.freeze([LOCAL_ED25519]),
        primary: 'ed25519',
        pin: null,
        startImplicit: false
      })
}

function canImportNearAccount(input: NearMnemonicImportInput): boolean {
  return (
    input.source === 'mnemonic' &&
    input.mode === 'import' &&
    input.nearSelected &&
    !input.duplicate &&
    input.accountIndex === 0 &&
    (input.wordCount === 12 || input.wordCount === 24)
  )
}

function requireSelectedAccount(accountId: string | null): string {
  if (accountId === null || !isSelectableNearAccountId(accountId)) {
    throw new Error('NEAR import account is missing')
  }
  return accountId
}

function isSelectableNearAccountId(value: string): boolean {
  if (
    IMPLICIT_ACCOUNT_ID.test(value) ||
    value.startsWith('ed25519:') ||
    value.startsWith('ml-dsa-65:')
  ) {
    return false
  }
  try {
    return parseNearAccountId(value) === value
  } catch {
    return false
  }
}

export function parseNearYoctoBalance(value: unknown): string | null {
  if (value === null) return null
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new Error('NEAR import candidate is invalid')
  }
  return value
}

function parseScheme(value: unknown): NearMnemonicKeyScheme {
  if (value === 'ed25519' || value === 'ml-dsa-65') return value
  throw new Error('NEAR import candidate is invalid')
}

function uniqueSchemes(
  schemes: readonly NearMnemonicKeyScheme[]
): readonly NearMnemonicKeyScheme[] {
  const ordered: NearMnemonicKeyScheme[] = []
  for (const scheme of ['ed25519', 'ml-dsa-65'] as const) {
    if (schemes.includes(scheme)) ordered.push(scheme)
  }
  return ordered
}

function readRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('NEAR import choice is invalid')
  }
  const prototype = Object.getPrototypeOf(value)
  if (prototype !== Object.prototype && prototype !== null) {
    throw new Error('NEAR import choice is invalid')
  }
  return value as Record<string, unknown>
}

function assertExactKeys(value: Record<string, unknown>, keys: readonly string[]): void {
  if (
    Object.keys(value).length !== keys.length ||
    keys.some(key => !Object.prototype.hasOwnProperty.call(value, key))
  ) {
    throw new Error('NEAR import choice is invalid')
  }
}

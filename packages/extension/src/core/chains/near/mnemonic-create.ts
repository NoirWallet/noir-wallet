import { isNearNamedAccountId } from './account-name'
import { nearImplicitAccountIdFromPublicKey } from './identifiers'
import { assertExactKeys, readPlainRecord } from './access-keys/model'

export const NEAR_MNEMONIC_CREATE_KIND_SESSION_KEY = 'nearMnemonicCreateKind'
export const NEAR_NAME_AVAILABILITY_DEBOUNCE_MS = 400
export const NEAR_NAMED_ACCOUNT_PATH = '/onboarding/near-named-account'
export const ONBOARDING_CONGRATULATIONS_PATH = '/onboarding/congratulations'
export const NEAR_SHORT_ACCOUNT_INDEX = 0

export type NearMnemonicAccountKind = 'named' | 'implicit'
export type NearMnemonicCreateSource = 'mnemonic' | 'private-key' | 'ledger'
export type NearMnemonicKeyScheme = 'ed25519' | 'ml-dsa-65'
export type NearMnemonicCreateRoute = 'near-named-account' | 'congratulations'
export type NearMnemonicCreateRouteName = 'named' | 'congratulations'

export interface NearMnemonicCreateInput {
  readonly source: NearMnemonicCreateSource
  readonly mode: 'create' | 'import'
  readonly network: 'mainnet' | 'testnet'
  readonly nearSelected: boolean
  readonly kind: NearMnemonicAccountKind
  readonly wordCount: number
  readonly duplicate: boolean
  readonly accountIndex: number
}

export interface NearMnemonicCreatePlan {
  readonly route: NearMnemonicCreateRoute
  readonly keys: readonly { readonly scheme: NearMnemonicKeyScheme }[]
  readonly primary: NearMnemonicKeyScheme | null
  readonly pinImplicit: boolean
  readonly startImplicit: boolean
}

export interface NearMnemonicDerivedKey {
  readonly publicKey: string
  readonly publicKeyHash?: string
  readonly implicitAddress: string
}

export type NearMnemonicSavedKey = {
  readonly nearAccountId: string
  readonly publicKey: string
  readonly addedAt?: number
} & (
  | { readonly scheme: 'ed25519'; readonly signer: { readonly kind: 'account' } }
  | {
      readonly scheme: 'ml-dsa-65'
      readonly publicKeyHash: string
      readonly signer: { readonly kind: 'wallet-seed'; readonly accountIndex: number }
    }
)

export interface NearAddedAccountPlan {
  readonly offerNamed: boolean
  readonly keys: readonly { readonly scheme: NearMnemonicKeyScheme }[]
  readonly primary: NearMnemonicKeyScheme | null
}

export interface NearMnemonicCreateEffect {
  derive(scheme: NearMnemonicKeyScheme): Promise<NearMnemonicDerivedKey>
  save(record: NearMnemonicSavedKey): Promise<void>
  setPrimary(scheme: NearMnemonicKeyScheme, publicKey: string): Promise<void>
  pinImplicit(implicitAddress: string): Promise<void>
  pinAccount?(address: string, implicitAddress: string): Promise<void>
}

export interface NearAddedAccountCandidate {
  readonly accountId: string
  readonly kind: 'named' | 'implicit'
  readonly fullAccess: boolean
}

export interface NearAddedAccountRecovery {
  readonly saves: readonly NearMnemonicSavedKey[]
  readonly primary: { readonly scheme: NearMnemonicKeyScheme; readonly publicKey: string }
  readonly pin: { readonly address: string; readonly implicitAddress: string }
}

export interface NamedAccountRecovery {
  readonly walletId: string
  readonly accountId: string
  readonly nearAccountId: string
}

const SKIPPED: NearMnemonicCreatePlan = Object.freeze({
  route: 'congratulations',
  keys: Object.freeze([]),
  primary: null,
  pinImplicit: false,
  startImplicit: false
})

const SKIPPED_ADDED: NearAddedAccountPlan = Object.freeze({
  offerNamed: false,
  keys: Object.freeze([]),
  primary: null
})

const ED25519_KEY = Object.freeze({ scheme: 'ed25519' as const })
const ML_DSA_KEY = Object.freeze({ scheme: 'ml-dsa-65' as const })

export function nearShortDerivationPath(accountIndex: number): string {
  return `m/44'/397'/${accountIndex}'`
}

export function parseNearMnemonicCreateKind(value: unknown): NearMnemonicAccountKind | null {
  return value === 'named' || value === 'implicit' ? value : null
}

export async function stageNearMnemonicCreateKind(kind: NearMnemonicAccountKind): Promise<void> {
  await chrome.storage.session.set({ [NEAR_MNEMONIC_CREATE_KIND_SESSION_KEY]: kind })
}

export async function takeNearMnemonicCreateKind(): Promise<NearMnemonicAccountKind | null> {
  const stored = await chrome.storage.session.get(NEAR_MNEMONIC_CREATE_KIND_SESSION_KEY)
  await chrome.storage.session.remove(NEAR_MNEMONIC_CREATE_KIND_SESSION_KEY)
  return parseNearMnemonicCreateKind(stored[NEAR_MNEMONIC_CREATE_KIND_SESSION_KEY])
}

/** The named-account page opens only for a new mainnet mnemonic account at index 0. */
export function nearMnemonicCreateOpensAccountPage(input: {
  readonly network: 'mainnet' | 'testnet'
  readonly nearSelected: boolean
  readonly wordCount: number
}): boolean {
  return canCreateNearAccount({
    source: 'mnemonic',
    mode: 'create',
    network: input.network,
    nearSelected: input.nearSelected,
    kind: 'named',
    wordCount: input.wordCount,
    duplicate: false,
    accountIndex: NEAR_SHORT_ACCOUNT_INDEX
  })
}

export function planNearMnemonicCreate(input: NearMnemonicCreateInput): NearMnemonicCreatePlan {
  if (!canCreateNearAccount(input)) return SKIPPED
  if (input.kind === 'implicit') {
    return Object.freeze({
      route: 'congratulations',
      keys: Object.freeze([ED25519_KEY]),
      primary: 'ed25519',
      pinImplicit: true,
      startImplicit: true
    })
  }
  if (input.wordCount === 24) {
    return Object.freeze({
      route: 'near-named-account',
      keys: Object.freeze([ED25519_KEY, ML_DSA_KEY]),
      primary: 'ml-dsa-65',
      pinImplicit: false,
      startImplicit: false
    })
  }
  return Object.freeze({
    route: 'near-named-account',
    keys: Object.freeze([ED25519_KEY]),
    primary: 'ed25519',
    pinImplicit: false,
    startImplicit: false
  })
}

export function nearMnemonicWordCount(mnemonic: string | null): number {
  if (typeof mnemonic !== 'string' || mnemonic.trim().length === 0) return 0
  return mnemonic.trim().split(/\s+/).length
}

export function planNearAddedAccount(input: {
  readonly source: NearMnemonicCreateSource
  readonly network: 'mainnet' | 'testnet'
  readonly nearEnabled: boolean
  readonly wordCount: number
  readonly accountIndex: number
}): NearAddedAccountPlan {
  if (!canAddNearNamedAccount(input)) return SKIPPED_ADDED
  if (input.wordCount === 24) {
    return Object.freeze({
      offerNamed: true,
      keys: Object.freeze([ED25519_KEY, ML_DSA_KEY]),
      primary: 'ml-dsa-65'
    })
  }
  return Object.freeze({
    offerNamed: true,
    keys: Object.freeze([ED25519_KEY]),
    primary: 'ed25519'
  })
}

export function planNearAddedAccountRecovery(input: {
  readonly accountIndex: number
  readonly ed25519: NearMnemonicDerivedKey
  readonly mlDsa: NearMnemonicDerivedKey
  readonly candidates: readonly NearAddedAccountCandidate[]
  readonly mlDsaFullAccessAccountIds: ReadonlySet<string>
  readonly ed25519FullAccessAccountIds: ReadonlySet<string>
  readonly now: number
}): NearAddedAccountRecovery | null {
  if (!Number.isSafeInteger(input.now) || input.now <= 0) {
    throw new Error('NEAR added account recovery time is invalid')
  }
  if (
    !Number.isSafeInteger(input.accountIndex) ||
    input.accountIndex < 0 ||
    input.accountIndex >= 2 ** 31
  ) {
    throw new Error('NEAR mnemonic account index is invalid')
  }
  if (typeof input.mlDsa.publicKeyHash !== 'string' || input.mlDsa.publicKeyHash.length === 0) {
    throw new Error('NEAR ML-DSA public key hash is required')
  }
  const implicitAddress = implicitHex(input.ed25519.implicitAddress)
  if (!implicitAddress) throw new Error('NEAR implicit account is invalid')

  const named = input.candidates.filter(
    candidate =>
      candidate.kind === 'named' &&
      candidate.fullAccess &&
      isNearNamedAccountId(candidate.accountId)
  )
  const mlDsaAccount = named.find(candidate =>
    input.mlDsaFullAccessAccountIds.has(candidate.accountId)
  )
  const ed25519Account = named.find(candidate =>
    input.ed25519FullAccessAccountIds.has(candidate.accountId)
  )
  const hit = mlDsaAccount ?? ed25519Account
  if (!hit) return null

  const mlDsaOnChain = input.mlDsaFullAccessAccountIds.has(hit.accountId)
  const edOnChain = input.ed25519FullAccessAccountIds.has(hit.accountId)
  const primary = Object.freeze(
    mlDsaOnChain
      ? { scheme: 'ml-dsa-65' as const, publicKey: input.mlDsa.publicKey }
      : { scheme: 'ed25519' as const, publicKey: input.ed25519.publicKey }
  )
  const ed25519Record: NearMnemonicSavedKey = edOnChain
    ? {
        scheme: 'ed25519',
        publicKey: input.ed25519.publicKey,
        nearAccountId: hit.accountId,
        signer: { kind: 'account' },
        addedAt: input.now
      }
    : {
        scheme: 'ed25519',
        publicKey: input.ed25519.publicKey,
        nearAccountId: implicitAddress,
        signer: { kind: 'account' }
      }
  const mlDsaRecord: NearMnemonicSavedKey = {
    scheme: 'ml-dsa-65',
    publicKey: input.mlDsa.publicKey,
    publicKeyHash: input.mlDsa.publicKeyHash,
    nearAccountId: hit.accountId,
    signer: { kind: 'wallet-seed', accountIndex: input.accountIndex },
    ...(mlDsaOnChain ? { addedAt: input.now } : {})
  }
  return Object.freeze({
    saves: Object.freeze([ed25519Record, mlDsaRecord]),
    primary,
    pin: Object.freeze({ address: hit.accountId, implicitAddress })
  })
}

export function nearNamedAccountFinishPath(accountIndex: number): string {
  return accountIndex > 0 ? '/' : ONBOARDING_CONGRATULATIONS_PATH
}

export function nearAddedAccountPath(walletId: string, accountId: string): string {
  return `${NEAR_NAMED_ACCOUNT_PATH}?${new URLSearchParams({ walletId, accountId }).toString()}`
}

export function readNearNamedAccountScope(
  search: string
): { readonly walletId: string; readonly accountId: string } | null {
  const params = new URLSearchParams(search)
  const walletId = params.get('walletId')
  const accountId = params.get('accountId')
  if (
    walletId === null ||
    accountId === null ||
    walletId.length === 0 ||
    accountId.length === 0 ||
    walletId.trim() !== walletId ||
    accountId.trim() !== accountId
  ) {
    return null
  }
  return { walletId, accountId }
}

export function nearMnemonicCreatePath(route: NearMnemonicCreateRoute): string {
  return route === 'near-named-account' ? NEAR_NAMED_ACCOUNT_PATH : ONBOARDING_CONGRATULATIONS_PATH
}

export function nearMnemonicCreateRouteName(
  route: NearMnemonicCreateRoute
): NearMnemonicCreateRouteName {
  return route === 'near-named-account' ? 'named' : 'congratulations'
}

export async function applyNearMnemonicCreatePlan(
  plan: NearMnemonicCreatePlan,
  effect: NearMnemonicCreateEffect
): Promise<void> {
  if (plan.keys.length === 0 && !plan.pinImplicit) return
  await storePlannedNearKeys({
    keys: plan.keys,
    primary: plan.primary,
    accountIndex: NEAR_SHORT_ACCOUNT_INDEX,
    pinImplicit: plan.pinImplicit,
    effect
  })
}

export async function applyNearAddedAccountPlan(
  plan: NearAddedAccountPlan,
  accountIndex: number,
  effect: NearMnemonicCreateEffect
): Promise<void> {
  if (!plan.offerNamed) return
  await storePlannedNearKeys({
    keys: plan.keys,
    primary: plan.primary,
    accountIndex,
    pinImplicit: false,
    effect
  })
}

export function scheduleImplicitNearAccountCreation(
  plan: NearMnemonicCreatePlan,
  start: () => Promise<unknown>
): void {
  if (!plan.startImplicit) return
  let started: Promise<unknown>
  try {
    started = start()
  } catch {
    return
  }
  void started.catch(() => undefined)
}

export function createNearMnemonicCreateFinish(input: {
  readonly plan: NearMnemonicCreatePlan
  readonly start: () => Promise<unknown>
}): () => NearMnemonicCreateRouteName {
  let started = false
  const routeName = nearMnemonicCreateRouteName(input.plan.route)
  return () => {
    if (!started) {
      started = true
      scheduleImplicitNearAccountCreation(input.plan, input.start)
    }
    return routeName
  }
}

export function shouldStartImplicitAfterNamedAbandon(
  status: string,
  network: string,
  accountIndex: number = NEAR_SHORT_ACCOUNT_INDEX
): boolean {
  return (
    status === 'abandoned' && network === 'mainnet' && accountIndex === NEAR_SHORT_ACCOUNT_INDEX
  )
}

export function startImplicitAfterNamedAbandon(
  status: string,
  network: string,
  start: () => Promise<unknown>,
  accountIndex: number = NEAR_SHORT_ACCOUNT_INDEX
): void {
  if (!shouldStartImplicitAfterNamedAbandon(status, network, accountIndex)) return
  let started: Promise<unknown>
  try {
    started = start()
  } catch {
    return
  }
  void started.catch(() => undefined)
}

export function recoverableNamedAccount(
  intents: readonly {
    readonly kind: string
    readonly phase: string
    readonly walletId: string
    readonly accountId: string
    readonly nearAccountId: string
  }[]
): NamedAccountRecovery | null {
  const intent = intents.find(item => item.kind === 'named' && item.phase !== 'rejected')
  if (!intent || intent.walletId.length === 0 || intent.accountId.length === 0) return null
  return {
    walletId: intent.walletId,
    accountId: intent.accountId,
    nearAccountId: intent.nearAccountId
  }
}

export function nearNamedAvailabilityAccountId(prefix: string): string | null {
  const accountId = `${prefix}.near`
  return isNearNamedAccountId(accountId) ? accountId : null
}

export async function revertNamedMnemonicKeys(input: {
  readonly records: readonly {
    readonly scheme: NearMnemonicKeyScheme
    readonly publicKey: string
    readonly nearAccountId: string
  }[]
  readonly implicitAddress: string | null
  readonly deleteRecord: (publicKey: string) => Promise<void>
  readonly setPrimary: (publicKey: string) => Promise<void>
  readonly pinImplicit: (implicitAddress: string) => Promise<void>
}): Promise<void> {
  const mlDsa = input.records.filter(record => record.scheme === 'ml-dsa-65')
  for (const record of mlDsa) await input.deleteRecord(record.publicKey)
  const ed25519 = input.records.find(record => record.scheme === 'ed25519')
  if (ed25519) await input.setPrimary(ed25519.publicKey)
  const implicit = implicitHex(ed25519?.nearAccountId) ?? implicitHex(input.implicitAddress)
  if (implicit) await input.pinImplicit(implicit)
}

export function readNearDerivedPublicAccount(
  value: unknown,
  accountIndex: number
): { readonly address: string; readonly publicKey: string; readonly derivationPath: string } {
  const account = readPlainRecord(value, 'NEAR derived account')
  assertExactKeys(
    account,
    ['chainId', 'derivation', 'identity', 'addresses', 'publicKey'],
    'NEAR derived account'
  )
  if (account.chainId !== 'near:mainnet' && account.chainId !== 'near:testnet') {
    throw new Error('NEAR derived account chain is invalid')
  }
  const derivation = readPlainRecord(account.derivation, 'NEAR derived account derivation')
  const identity = readPlainRecord(account.identity, 'NEAR derived account identity')
  assertExactKeys(derivation, ['scheme', 'path'], 'NEAR derived account derivation')
  assertExactKeys(identity, ['kind', 'value'], 'NEAR derived account identity')
  if (derivation.scheme !== 'slip10' || identity.kind !== 'account-identifier') {
    throw new Error('NEAR derived account derivation is invalid')
  }
  if (!Array.isArray(account.addresses) || account.addresses.length !== 1) {
    throw new Error('NEAR derived account address is invalid')
  }
  const address = readPlainRecord(account.addresses[0], 'NEAR derived account address')
  assertExactKeys(
    address,
    ['value', 'scheme', 'purpose', 'derivation'],
    'NEAR derived account address'
  )
  const addressDerivation = readPlainRecord(address.derivation, 'NEAR address derivation')
  assertExactKeys(addressDerivation, ['scheme', 'path'], 'NEAR address derivation')
  const path = nearShortDerivationPath(accountIndex)
  if (
    address.scheme !== 'near' ||
    address.purpose !== 'identity' ||
    addressDerivation.scheme !== 'slip10' ||
    derivation.path !== path ||
    addressDerivation.path !== path ||
    typeof address.value !== 'string' ||
    identity.value !== address.value ||
    typeof account.publicKey !== 'string'
  ) {
    throw new Error('NEAR derived account path is invalid')
  }
  if (nearImplicitAccountIdFromPublicKey(account.publicKey) !== address.value) {
    throw new Error('NEAR derived account identity is invalid')
  }
  return {
    address: address.value,
    publicKey: account.publicKey,
    derivationPath: path
  }
}

async function storePlannedNearKeys(input: {
  readonly keys: readonly { readonly scheme: NearMnemonicKeyScheme }[]
  readonly primary: NearMnemonicKeyScheme | null
  readonly accountIndex: number
  readonly pinImplicit: boolean
  readonly effect: NearMnemonicCreateEffect
}): Promise<void> {
  const mlDsaKeys = input.keys.filter(key => key.scheme === 'ml-dsa-65')
  if (mlDsaKeys.length > 1) throw new Error('NEAR mnemonic create stores one ML-DSA key')
  if (!input.keys.some(key => key.scheme === 'ed25519')) {
    throw new Error('NEAR mnemonic create requires an ed25519 key')
  }
  if (
    !Number.isSafeInteger(input.accountIndex) ||
    input.accountIndex < 0 ||
    input.accountIndex >= 2 ** 31
  ) {
    throw new Error('NEAR mnemonic account index is invalid')
  }

  const ed25519 = await input.effect.derive('ed25519')
  const implicitAddress = ed25519.implicitAddress
  if (mlDsaKeys.length === 1) {
    const mlDsa = await input.effect.derive('ml-dsa-65')
    if (typeof mlDsa.publicKeyHash !== 'string' || mlDsa.publicKeyHash.length === 0) {
      throw new Error('NEAR ML-DSA public key hash is required')
    }
    await input.effect.save({
      scheme: 'ed25519',
      publicKey: ed25519.publicKey,
      nearAccountId: implicitAddress,
      signer: { kind: 'account' }
    })
    await input.effect.save({
      scheme: 'ml-dsa-65',
      publicKey: mlDsa.publicKey,
      publicKeyHash: mlDsa.publicKeyHash,
      nearAccountId: implicitAddress,
      signer: { kind: 'wallet-seed', accountIndex: input.accountIndex }
    })
    if (input.primary === 'ml-dsa-65') await input.effect.setPrimary('ml-dsa-65', mlDsa.publicKey)
    else if (input.primary === 'ed25519')
      await input.effect.setPrimary('ed25519', ed25519.publicKey)
    if (input.pinImplicit) await input.effect.pinImplicit(implicitAddress)
    return
  }

  await input.effect.save({
    scheme: 'ed25519',
    publicKey: ed25519.publicKey,
    nearAccountId: implicitAddress,
    signer: { kind: 'account' }
  })
  if (input.primary === 'ed25519') await input.effect.setPrimary('ed25519', ed25519.publicKey)
  if (input.pinImplicit) await input.effect.pinImplicit(implicitAddress)
}

function canAddNearNamedAccount(input: {
  readonly source: NearMnemonicCreateSource
  readonly network: 'mainnet' | 'testnet'
  readonly nearEnabled: boolean
  readonly wordCount: number
  readonly accountIndex: number
}): boolean {
  return (
    input.source === 'mnemonic' &&
    input.network === 'mainnet' &&
    input.nearEnabled &&
    Number.isSafeInteger(input.accountIndex) &&
    input.accountIndex >= 0 &&
    input.accountIndex < 2 ** 31 &&
    (input.wordCount === 12 || input.wordCount === 24)
  )
}

function canCreateNearAccount(input: NearMnemonicCreateInput): boolean {
  return (
    input.source === 'mnemonic' &&
    input.mode === 'create' &&
    input.network === 'mainnet' &&
    input.nearSelected &&
    !input.duplicate &&
    input.accountIndex === NEAR_SHORT_ACCOUNT_INDEX &&
    (input.wordCount === 12 || input.wordCount === 24)
  )
}

function implicitHex(value: string | null | undefined): string | null {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : null
}

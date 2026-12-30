import {
  nearImplicitAccountIdFromPublicKey,
  parseNearAccountId,
  parseNearAnyPublicKey,
  type NearPublicKey
} from '@/core/chains/near'
import { shareInFlight, waitForSharedPromise } from '@/lib/async-utils'
import { FetchResponseTooLargeError, FetchTimeoutError, request } from '@/lib/fetch'
import { logger } from '@/lib/logger'
import type { Network } from '@/types'

import type { NearAccessKeySnapshot, NearAccountSnapshot, NearReadRpc } from '../near-rpc-types'

const MAXIMUM_DISCOVERY_RESPONSE_BYTES = 64 * 1024
const MAXIMUM_DISCOVERED_ACCOUNT_COUNT = 32
const DISCOVERY_TIMEOUT_MS = 8_000
const FASTNEAR_LOOKUP_TTL_MS = 15_000
const SCHEME_ORDER = ['ed25519', 'ml-dsa-65'] as const
const IMPLICIT_ACCOUNT_ID = /^[0-9a-f]{64}$/

export type NearDiscoveryFlow = 'mnemonic' | 'private-key' | 'ledger'
export type NearCandidateKeyScheme = (typeof SCHEME_ORDER)[number]

export interface NearAccountCandidate {
  readonly accountId: string
  readonly kind: 'named' | 'implicit'
  readonly balanceYocto: string | null
  readonly keySchemes: readonly NearCandidateKeyScheme[]
  readonly fullAccess: boolean
  readonly alreadyImported: boolean
}

export interface DiscoverNearAccountCandidatesInput {
  readonly network: Network
  readonly publicKeys: readonly string[]
  readonly flow: NearDiscoveryFlow
  readonly importedAccountIds: ReadonlySet<string>
  readonly rpc: Pick<NearReadRpc, 'getAccount' | 'getAccessKey'>
  readonly signal?: AbortSignal
  readonly fetchImpl?: typeof fetch
}

export type NearNamedLookup = 'ready' | 'unavailable'

export interface DiscoverNearAccountCandidatesResult {
  readonly candidates: readonly NearAccountCandidate[]
  readonly truncated: boolean
  readonly namedLookup: NearNamedLookup
}

interface FastNearLookup {
  readonly accountIds: readonly string[]
  readonly truncated: boolean
}

interface KeyHit {
  readonly key: NearPublicKey
  readonly accountId: string
}

interface ConfirmedKey {
  readonly scheme: NearCandidateKeyScheme
  readonly fullAccess: boolean
}

interface AccountView {
  readonly accountId: string
  readonly exists: boolean
  readonly balanceYocto: string | null
  readonly keys: readonly ConfirmedKey[]
  readonly readFailed: boolean
}

interface CachedFastNearLookup {
  readonly expiresAt: number
  readonly value: FastNearLookup
}

const fastNearCache = new Map<string, CachedFastNearLookup>()

export async function discoverNearAccountCandidates(
  input: DiscoverNearAccountCandidatesInput
): Promise<DiscoverNearAccountCandidatesResult> {
  const network = parseNetwork(input.network)
  const flow = parseFlow(input.flow)
  const importedAccountIds = parseImportedAccountIds(input.importedAccountIds)
  const keys = parseDiscoveryKeys(input.publicKeys)
  const lookups = await Promise.all(
    keys.map(key =>
      lookupFastNearAccounts({
        network,
        publicKey: key.publicKey,
        fetchImpl: input.fetchImpl,
        signal: input.signal
      }).then(
        lookup => ({ failed: false as const, lookup }),
        (error: unknown) => {
          if (input.signal?.aborted) throw error
          logger.warn(
            `NEAR FastNEAR lookup failed: ${key.scheme} ${fastNearLookupFailureCategory(error)}`
          )
          return { failed: true as const }
        }
      )
    )
  )
  const hits: KeyHit[] = []
  keys.forEach((key, index) => {
    const lookup = lookups[index]
    if (!lookup || lookup.failed) return
    for (const accountId of lookup.lookup.accountIds) hits.push({ key, accountId })
  })
  const implicitAccountIds = keys.flatMap(key =>
    key.scheme === 'ed25519' ? [nearImplicitAccountIdFromPublicKey(key.publicKey)] : []
  )
  const views = await readAccountViews({
    accountIds: accountIdsToVerify(hits, implicitAccountIds, flow),
    hits,
    keys,
    rpc: input.rpc,
    signal: input.signal
  })
  const indexerFailed = lookups.some(lookup => lookup.failed)
  const chainFailed = views.some(view => view.readFailed)
  return Object.freeze({
    candidates: Object.freeze(
      selectCandidates({ flow, views, implicitAccountIds, importedAccountIds })
    ),
    truncated: lookups.some(lookup => !lookup.failed && lookup.lookup.truncated),
    namedLookup: indexerFailed || chainFailed ? 'unavailable' : 'ready'
  })
}

function parseNetwork(network: string): Network {
  if (network === 'mainnet' || network === 'testnet') return network
  throw new Error('Invalid NEAR network')
}

function parseFlow(flow: string): NearDiscoveryFlow {
  if (flow === 'mnemonic' || flow === 'private-key' || flow === 'ledger') return flow
  throw new Error('Invalid NEAR account discovery flow')
}

function parseImportedAccountIds(value: ReadonlySet<string>): ReadonlySet<string> {
  if (!(value instanceof Set)) throw new Error('NEAR imported account IDs must be a set')
  return value
}

function parseDiscoveryKeys(publicKeys: readonly string[]): readonly NearPublicKey[] {
  if (!Array.isArray(publicKeys) || publicKeys.length === 0) {
    throw new Error('NEAR account discovery requires a public key')
  }
  return uniqueKeys(publicKeys.map(publicKey => parseNearAnyPublicKey(publicKey)))
}

function uniqueKeys(keys: readonly NearPublicKey[]): NearPublicKey[] {
  const seen = new Set<string>()
  const unique: NearPublicKey[] = []
  for (const key of keys) {
    if (seen.has(key.publicKey)) continue
    seen.add(key.publicKey)
    unique.push(key)
  }
  return unique
}

function accountIdsToVerify(
  hits: readonly KeyHit[],
  implicitAccountIds: readonly string[],
  flow: NearDiscoveryFlow
): string[] {
  const implicit = new Set(implicitAccountIds)
  const seen = new Set<string>()
  const accountIds: string[] = []
  const add = (accountId: string) => {
    if (seen.has(accountId)) return
    seen.add(accountId)
    accountIds.push(accountId)
  }
  for (const hit of hits) {
    if (isDiscoveredNamedAccountId(hit.accountId)) add(hit.accountId)
    else if (keepsIndexedImplicitAccount(flow, hit.key.scheme, hit.accountId, implicit)) {
      add(hit.accountId)
    } else if (flow !== 'mnemonic' && implicit.has(hit.accountId)) add(hit.accountId)
  }
  if (flow !== 'mnemonic') {
    for (const accountId of implicitAccountIds) add(accountId)
  }
  return accountIds
}

function isDiscoveredNamedAccountId(accountId: string): boolean {
  return accountId.endsWith('.near') || accountId.endsWith('.testnet')
}

function isOtherImplicitAccountId(
  accountId: string,
  derivedImplicitIds: ReadonlySet<string>
): boolean {
  return IMPLICIT_ACCOUNT_ID.test(accountId) && !derivedImplicitIds.has(accountId)
}

// ML-DSA has no implicit account of its own, so an indexed 64-hex account is the
// account that key controls. Ed25519 private-key import still ignores implicit
// accounts that are not its own. Ledger keeps other Full Access 64-hex accounts.
function keepsIndexedImplicitAccount(
  flow: NearDiscoveryFlow,
  scheme: NearCandidateKeyScheme,
  accountId: string,
  derivedImplicitIds: ReadonlySet<string>
): boolean {
  if (!isOtherImplicitAccountId(accountId, derivedImplicitIds)) return false
  return flow === 'mnemonic' || flow === 'ledger' || scheme === 'ml-dsa-65'
}

async function readAccountViews(input: {
  readonly accountIds: readonly string[]
  readonly hits: readonly KeyHit[]
  readonly keys: readonly NearPublicKey[]
  readonly rpc: Pick<NearReadRpc, 'getAccount' | 'getAccessKey'>
  readonly signal?: AbortSignal
}): Promise<readonly AccountView[]> {
  const accounts = new Map<string, Promise<NearAccountSnapshot | null>>()
  const accessKeys = new Map<string, Promise<NearAccessKeySnapshot | null>>()
  const accountOf = (accountId: string) => {
    let pending = accounts.get(accountId)
    if (!pending) {
      pending = input.rpc.getAccount(accountId, input.signal)
      accounts.set(accountId, pending)
    }
    return pending
  }
  const accessOf = (accountId: string, publicKey: string) => {
    const key = `${accountId}\0${publicKey}`
    let pending = accessKeys.get(key)
    if (!pending) {
      pending = input.rpc.getAccessKey(accountId, publicKey, input.signal)
      accessKeys.set(key, pending)
    }
    return pending
  }

  return Promise.all(
    input.accountIds.map(async accountId => {
      const accountKeys = keysForAccount(accountId, input.hits, input.keys)
      try {
        const [account, confirmed] = await Promise.all([
          accountOf(accountId),
          Promise.all(
            accountKeys.map(key =>
              confirmAccessKey(accessOf(accountId, key.publicKey), accountId, key)
            )
          )
        ])
        const exists = account !== null && account.accountId === accountId
        return Object.freeze({
          accountId,
          exists,
          balanceYocto: exists && account !== null ? account.amountRaw : null,
          keys: Object.freeze(confirmed.filter(key => key.present)),
          readFailed: false
        })
      } catch (error) {
        if (input.signal?.aborted) throw error
        return Object.freeze({
          accountId,
          exists: false,
          balanceYocto: null,
          keys: Object.freeze([]),
          readFailed: true
        })
      }
    })
  )
}

function keysForAccount(
  accountId: string,
  hits: readonly KeyHit[],
  keys: readonly NearPublicKey[]
): readonly NearPublicKey[] {
  const matched = hits.filter(hit => hit.accountId === accountId).map(hit => hit.key)
  for (const key of keys) {
    if (
      key.scheme === 'ed25519' &&
      nearImplicitAccountIdFromPublicKey(key.publicKey) === accountId
    ) {
      matched.push(key)
    }
  }
  return uniqueKeys(matched)
}

async function confirmAccessKey(
  pending: Promise<NearAccessKeySnapshot | null>,
  accountId: string,
  key: NearPublicKey
): Promise<ConfirmedKey & { readonly present: boolean }> {
  const snapshot = await pending
  if (
    snapshot === null ||
    snapshot.accountId !== accountId ||
    snapshot.publicKey !== key.publicKey
  ) {
    return { scheme: key.scheme, present: false, fullAccess: false }
  }
  return {
    scheme: key.scheme,
    present: true,
    fullAccess: snapshot.permission.kind === 'full-access'
  }
}

// The derived implicit account stays off the mnemonic list. The page reads it
// from the derived address. Other 64-hex accounts stay when they exist and a
// queried key is full access. Private-key keeps its own ed25519 implicit row,
// plus an implicit account an ML-DSA key fully controls. Ledger keeps its own
// ed25519 implicit row and other Full Access 64-hex accounts.
// A failed read of the ed25519 row stays listed with an unknown balance, even
// when a named account was confirmed. Private-key omits a confirmed-missing
// implicit account. Ledger still lists that missing row when no named account
// exists.
function selectCandidates(input: {
  readonly flow: NearDiscoveryFlow
  readonly views: readonly AccountView[]
  readonly implicitAccountIds: readonly string[]
  readonly importedAccountIds: ReadonlySet<string>
}): NearAccountCandidate[] {
  const implicit = new Set(input.implicitAccountIds)
  const readable = input.views.filter(view => !view.readFailed)
  const viewById = new Map(input.views.map(view => [view.accountId, view]))
  const named = readable
    .filter(
      view =>
        !implicit.has(view.accountId) &&
        isDiscoveredNamedAccountId(view.accountId) &&
        view.exists &&
        view.keys.some(key => key.fullAccess)
    )
    .map(view => toCandidate(view, 'named', input.importedAccountIds, implicit))
    .sort(compareByBalanceThenAccountId)
  if (input.flow === 'mnemonic') {
    return [
      ...named,
      ...confirmedIndexedImplicitCandidates(readable, implicit, input.importedAccountIds, null)
    ]
  }

  const controlledImplicit = confirmedIndexedImplicitCandidates(
    readable,
    implicit,
    input.importedAccountIds,
    input.flow === 'ledger' ? null : 'ml-dsa-65'
  )
  const implicitCandidates = input.implicitAccountIds.flatMap(accountId => {
    const view = viewById.get(accountId)
    if (!view) return []
    if (view.readFailed) {
      return [
        toCandidate(
          {
            accountId: view.accountId,
            exists: false,
            balanceYocto: null,
            keys: [],
            readFailed: true
          },
          'implicit',
          input.importedAccountIds,
          implicit
        )
      ]
    }
    if (!view.exists && (input.flow === 'private-key' || named.length > 0)) return []
    return [toCandidate(view, 'implicit', input.importedAccountIds, implicit)]
  })
  implicitCandidates.sort((left, right) => left.accountId.localeCompare(right.accountId))
  return [...named, ...controlledImplicit, ...implicitCandidates]
}

function confirmedIndexedImplicitCandidates(
  views: readonly AccountView[],
  derivedImplicitIds: ReadonlySet<string>,
  importedAccountIds: ReadonlySet<string>,
  scheme: NearCandidateKeyScheme | null
): NearAccountCandidate[] {
  return views
    .filter(
      view =>
        isOtherImplicitAccountId(view.accountId, derivedImplicitIds) &&
        view.exists &&
        view.keys.some(key => key.fullAccess && (scheme === null || key.scheme === scheme))
    )
    .map(view =>
      toCandidate(fullAccessKeys(view), 'implicit', importedAccountIds, derivedImplicitIds)
    )
    .sort(compareByBalanceThenAccountId)
}

function fullAccessKeys(view: AccountView): AccountView {
  return {
    accountId: view.accountId,
    exists: view.exists,
    balanceYocto: view.balanceYocto,
    keys: view.keys.filter(key => key.fullAccess),
    readFailed: view.readFailed
  }
}

function toCandidate(
  view: AccountView,
  kind: 'named' | 'implicit',
  importedAccountIds: ReadonlySet<string>,
  derivedImplicitIds: ReadonlySet<string>
): NearAccountCandidate {
  const present = new Set(view.keys.map(key => key.scheme))
  if (kind === 'implicit' && derivedImplicitIds.has(view.accountId)) present.add('ed25519')
  return Object.freeze({
    accountId: view.accountId,
    kind,
    balanceYocto: view.balanceYocto,
    keySchemes: Object.freeze(SCHEME_ORDER.filter(scheme => present.has(scheme))),
    fullAccess: view.keys.some(key => key.fullAccess),
    alreadyImported: importedAccountIds.has(view.accountId)
  })
}

function compareByBalanceThenAccountId(
  left: NearAccountCandidate,
  right: NearAccountCandidate
): number {
  const leftBalance = left.balanceYocto === null ? -1n : BigInt(left.balanceYocto)
  const rightBalance = right.balanceYocto === null ? -1n : BigInt(right.balanceYocto)
  if (leftBalance === rightBalance) return left.accountId.localeCompare(right.accountId)
  return leftBalance > rightBalance ? -1 : 1
}

function fastNearCacheKey(network: Network, publicKey: string): string {
  return `${network}\0${publicKey}`
}

function readFreshFastNear(key: string): FastNearLookup | null {
  const cached = fastNearCache.get(key)
  if (!cached) return null
  if (cached.expiresAt <= Date.now()) {
    fastNearCache.delete(key)
    return null
  }
  return cached.value
}

function writeFastNearCache(key: string, value: FastNearLookup): void {
  fastNearCache.set(key, Object.freeze({ expiresAt: Date.now() + FASTNEAR_LOOKUP_TTL_MS, value }))
}

export async function lookupFastNearAccounts(input: {
  readonly network: Network
  readonly publicKey: string
  readonly fetchImpl?: typeof fetch
  readonly signal?: AbortSignal
}): Promise<FastNearLookup> {
  const key = fastNearCacheKey(input.network, input.publicKey)
  const cached = readFreshFastNear(key)
  if (cached) {
    return input.signal ? waitForSharedPromise(Promise.resolve(cached), input.signal) : cached
  }
  // A caller's abort must not cancel the shared lookup other callers are still waiting on.
  // The retry stays in this shared lookup. A failure is not cached, so the next call hits the network.
  const pending = shareInFlight(`near-fastnear\0${key}`, async () => {
    const again = readFreshFastNear(key)
    if (again) return again
    const fresh = await fetchFastNearAccountsRetrying(
      input.network,
      input.publicKey,
      input.fetchImpl
    )
    writeFastNearCache(key, fresh)
    return fresh
  })
  return input.signal ? waitForSharedPromise(pending, input.signal) : pending
}

function discoveryOrigin(network: Network): string {
  return network === 'mainnet' ? 'https://api.fastnear.com' : 'https://test.api.fastnear.com'
}

class NearDiscoveryHttpError extends Error {
  readonly status: number

  constructor(status: number) {
    super(`NEAR account discovery failed with HTTP ${status}`)
    this.name = 'NearDiscoveryHttpError'
    this.status = status
  }
}

class NearDiscoveryBodyError extends Error {
  constructor(message = 'Invalid NEAR account discovery response') {
    super(message)
    this.name = 'NearDiscoveryBodyError'
  }
}

function isRetryableFastNearFailure(error: unknown): boolean {
  if (error instanceof FetchTimeoutError) return true
  if (error instanceof NearDiscoveryHttpError) return error.status >= 500
  if (error instanceof NearDiscoveryBodyError) return false
  if (error instanceof Error && error.message === 'NEAR account discovery response is too large') {
    return false
  }
  return true
}

async function fetchFastNearAccountsRetrying(
  network: Network,
  publicKey: string,
  fetchImpl?: typeof fetch
): Promise<FastNearLookup> {
  try {
    return await fetchFastNearAccounts(network, publicKey, fetchImpl)
  } catch (error) {
    if (!isRetryableFastNearFailure(error)) throw error
    return fetchFastNearAccounts(network, publicKey, fetchImpl)
  }
}

async function fetchFastNearAccounts(
  network: Network,
  publicKey: string,
  fetchImpl?: typeof fetch
): Promise<FastNearLookup> {
  const response = await request(
    `${discoveryOrigin(network)}/v0/public_key/${encodeURIComponent(fastNearEchoedPublicKey(publicKey))}`,
    {
      headers: { Accept: 'application/json' },
      responseType: 'response',
      timeoutMs: DISCOVERY_TIMEOUT_MS,
      maxBytes: MAXIMUM_DISCOVERY_RESPONSE_BYTES,
      fetcher: fetchImpl,
      acceptHttpErrors: 'status-only'
    }
  ).catch(error => {
    if (error instanceof FetchResponseTooLargeError) {
      throw new Error('NEAR account discovery response is too large')
    }
    throw error
  })
  if (!response.ok) throw new NearDiscoveryHttpError(response.status)
  let body: unknown
  try {
    body = await response.json()
  } catch (error) {
    if (error instanceof SyntaxError) throw new NearDiscoveryBodyError()
    throw error
  }
  return parseFastNearAccounts(body, publicKey)
}

function isDiscoveryRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function fastNearLookupFailureCategory(error: unknown): string {
  const seen = new Set<unknown>()
  let current: unknown = error
  while (current !== undefined && current !== null && !seen.has(current)) {
    seen.add(current)
    if (current instanceof FetchTimeoutError) return 'timeout'
    if (current instanceof FetchResponseTooLargeError) return 'too-large'
    if (current instanceof NearDiscoveryHttpError) return `http ${current.status}`
    if (current instanceof NearDiscoveryBodyError) return 'body'
    if (
      current instanceof Error &&
      current.message === 'NEAR account discovery response is too large'
    ) {
      return 'too-large'
    }
    current = current instanceof Error ? current.cause : undefined
  }
  return 'network'
}

function fastNearEchoedPublicKey(publicKey: string): string {
  const parsed = parseNearAnyPublicKey(publicKey)
  // FastNear echoes an ML-DSA query as the key hash, not the full public key.
  return parsed.scheme === 'ml-dsa-65' ? parsed.publicKeyHash : parsed.publicKey
}

function parseFastNearAccounts(value: unknown, expectedPublicKey: string): FastNearLookup {
  if (!isDiscoveryRecord(value)) throw new NearDiscoveryBodyError()
  if (
    Object.keys(value).length !== 2 ||
    value.public_key !== fastNearEchoedPublicKey(expectedPublicKey) ||
    !Array.isArray(value.account_ids)
  ) {
    throw new NearDiscoveryBodyError()
  }
  const truncated = value.account_ids.length > MAXIMUM_DISCOVERED_ACCOUNT_COUNT
  const limited = truncated
    ? value.account_ids.slice(0, MAXIMUM_DISCOVERED_ACCOUNT_COUNT)
    : value.account_ids
  const seen = new Set<string>()
  const accountIds = limited.map(item => {
    let accountId: string
    try {
      accountId = parseNearAccountId(item, 'Discovered NEAR account ID')
    } catch {
      throw new NearDiscoveryBodyError()
    }
    if (seen.has(accountId)) {
      throw new NearDiscoveryBodyError('Duplicate NEAR account discovery result')
    }
    seen.add(accountId)
    return accountId
  })
  return Object.freeze({
    accountIds: Object.freeze(accountIds),
    truncated
  })
}

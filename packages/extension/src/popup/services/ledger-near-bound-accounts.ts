import { parseNearAccountId, parseNearPublicKey } from '@/core/chains/near'
import type { NearReadRpc } from '@/infrastructure/chains/near/near-rpc-types'
import { FetchResponseTooLargeError, fetchWithTimeout, jsonRequestInit } from '@/lib/fetch-utils'
import type { Network } from '@/types'

export const LEDGER_NEAR_BOUND_DEBOUNCE_MS = 200
export const LEDGER_NEAR_BOUND_RPC_CONCURRENCY = 2
export const LEDGER_NEAR_BOUND_FAILURE_MESSAGE = 'Named NEAR accounts are unavailable.'

export interface LedgerNearBoundSelection {
  readonly derivationPath: string
  readonly network: Network
  readonly publicKey: string
  readonly implicitAccountId: string
}

export interface LedgerNearBoundRow {
  readonly accountId: string
  readonly kind: 'implicit' | 'named'
  readonly balanceYocto: string
  readonly imported: boolean
}

export type LedgerNearBoundLoad =
  | { readonly status: 'pending' }
  | { readonly status: 'ready'; readonly rows: readonly LedgerNearBoundRow[] }
  | {
      readonly status: 'failed'
      readonly implicit: LedgerNearBoundRow
      readonly message: typeof LEDGER_NEAR_BOUND_FAILURE_MESSAGE
    }

export type LedgerNearBoundState =
  | { readonly status: 'idle' }
  | {
      readonly status: 'open'
      readonly generation: number
      readonly selection: LedgerNearBoundSelection
      readonly load: LedgerNearBoundLoad
      readonly checkedAccountIds: ReadonlySet<string>
    }

export type LedgerNearBoundResult =
  | { readonly status: 'aborted'; readonly generation: number }
  | {
      readonly status: 'ready'
      readonly generation: number
      readonly rows: readonly LedgerNearBoundRow[]
    }
  | {
      readonly status: 'failed'
      readonly generation: number
      readonly implicit: LedgerNearBoundRow
      readonly message: typeof LEDGER_NEAR_BOUND_FAILURE_MESSAGE
    }

interface NamedNearBalance {
  readonly accountId: string
  readonly balanceYocto: string
}

function isNamedNearAccountId(accountId: string): boolean {
  return accountId.endsWith('.near') || accountId.endsWith('.testnet')
}

function compareNamedBalance(left: NamedNearBalance, right: NamedNearBalance): number {
  const leftBalance = BigInt(left.balanceYocto)
  const rightBalance = BigInt(right.balanceYocto)
  if (leftBalance === rightBalance) return left.accountId.localeCompare(right.accountId)
  return leftBalance > rightBalance ? -1 : 1
}

export function ledgerNearBoundRows(input: {
  readonly implicitAccountId: string
  readonly implicitBalanceYocto: string | null
  readonly named: readonly NamedNearBalance[]
  readonly importedAccountIds: ReadonlySet<string>
}): readonly LedgerNearBoundRow[] {
  const named = [...input.named].sort(compareNamedBalance).map(account => ({
    accountId: account.accountId,
    kind: 'named' as const,
    balanceYocto: account.balanceYocto,
    imported: input.importedAccountIds.has(account.accountId)
  }))
  return [
    {
      accountId: input.implicitAccountId,
      kind: 'implicit',
      balanceYocto: input.implicitBalanceYocto ?? '0',
      imported: input.importedAccountIds.has(input.implicitAccountId)
    },
    ...named
  ]
}

export function openLedgerNearBound(
  state: LedgerNearBoundState,
  selection: LedgerNearBoundSelection
): Extract<LedgerNearBoundState, { readonly status: 'open' }> {
  return {
    status: 'open',
    generation: state.status === 'open' ? state.generation + 1 : 1,
    selection,
    load: { status: 'pending' },
    checkedAccountIds: new Set()
  }
}

function prechecked(row: LedgerNearBoundRow | undefined): ReadonlySet<string> {
  if (!row || row.imported) return new Set()
  return new Set([row.accountId])
}

export function applyLedgerNearBoundResult(
  state: LedgerNearBoundState,
  result: LedgerNearBoundResult
): LedgerNearBoundState {
  if (
    state.status !== 'open' ||
    state.generation !== result.generation ||
    result.status === 'aborted'
  ) {
    return state
  }
  if (result.status === 'ready') {
    return {
      ...state,
      load: { status: 'ready', rows: result.rows },
      checkedAccountIds: prechecked(result.rows.find(row => row.kind === 'implicit'))
    }
  }
  return {
    ...state,
    load: {
      status: 'failed',
      implicit: result.implicit,
      message: LEDGER_NEAR_BOUND_FAILURE_MESSAGE
    },
    checkedAccountIds: prechecked(result.implicit)
  }
}

function visibleRows(state: Extract<LedgerNearBoundState, { readonly status: 'open' }>) {
  if (state.load.status === 'ready') return state.load.rows
  if (state.load.status === 'failed') return [state.load.implicit]
  return []
}

export function toggleLedgerNearBoundAccount(
  state: LedgerNearBoundState,
  accountId: string
): LedgerNearBoundState {
  if (state.status !== 'open') return state
  const row = visibleRows(state).find(item => item.accountId === accountId)
  if (!row || row.imported) return state
  const checkedAccountIds = new Set(state.checkedAccountIds)
  if (checkedAccountIds.has(accountId)) checkedAccountIds.delete(accountId)
  else checkedAccountIds.add(accountId)
  return { ...state, checkedAccountIds }
}

export function selectedLedgerNearBoundAccountIds(state: LedgerNearBoundState): readonly string[] {
  if (state.status !== 'open') return []
  return visibleRows(state)
    .filter(row => !row.imported && state.checkedAccountIds.has(row.accountId))
    .map(row => row.accountId)
}

function failureResult(
  generation: number,
  implicitAccountId: string,
  balanceYocto: string,
  importedAccountIds: ReadonlySet<string>
): Extract<LedgerNearBoundResult, { readonly status: 'failed' }> {
  const implicit = ledgerNearBoundRows({
    implicitAccountId,
    implicitBalanceYocto: balanceYocto,
    named: [],
    importedAccountIds
  })[0]
  if (!implicit) throw new Error('Ledger NEAR implicit account row is missing')
  return {
    status: 'failed',
    generation,
    implicit,
    message: LEDGER_NEAR_BOUND_FAILURE_MESSAGE
  }
}

function createRpcGate(limit: number) {
  let active = 0
  const waiting: Array<() => void> = []
  return function gate<T>(operation: () => Promise<T>): Promise<T> {
    if (active >= limit) {
      return new Promise<void>(resolve => waiting.push(resolve)).then(() => gate(operation))
    }
    active += 1
    return Promise.resolve()
      .then(operation)
      .finally(() => {
        active -= 1
        waiting.shift()?.()
      })
  }
}

type ImplicitBalanceRead =
  | { readonly status: 'aborted' }
  | { readonly status: 'absent' }
  | { readonly status: 'ready'; readonly balance: string }
  | { readonly status: 'error' }

async function readImplicitBalance(input: {
  readonly selection: LedgerNearBoundSelection
  readonly signal: AbortSignal
  readonly rpc: Pick<NearReadRpc, 'getAccount'>
}): Promise<ImplicitBalanceRead> {
  if (input.signal.aborted) return { status: 'aborted' }
  try {
    const snapshot = await input.rpc.getAccount(input.selection.implicitAccountId, input.signal)
    if (input.signal.aborted) return { status: 'aborted' }
    if (!snapshot || snapshot.accountId !== input.selection.implicitAccountId)
      return { status: 'absent' }
    return { status: 'ready', balance: snapshot.amountRaw }
  } catch {
    if (input.signal.aborted) return { status: 'aborted' }
    return { status: 'error' }
  }
}

function isFullAccessMatch(
  accountId: string,
  publicKey: string,
  account: Awaited<ReturnType<NearReadRpc['getAccount']>>,
  accessKey: Awaited<ReturnType<NearReadRpc['getAccessKey']>>
): account is NonNullable<Awaited<ReturnType<NearReadRpc['getAccount']>>> {
  return (
    account !== null &&
    account.accountId === accountId &&
    accessKey !== null &&
    accessKey.accountId === accountId &&
    accessKey.publicKey === publicKey &&
    accessKey.permission.kind === 'full-access'
  )
}

const MAXIMUM_FAST_NEAR_RESPONSE_BYTES = 64 * 1024
const MAXIMUM_FAST_NEAR_ACCOUNT_COUNT = 32
const FAST_NEAR_TIMEOUT_MS = 5_000

function fastNearOrigin(network: Network): string {
  return network === 'mainnet' ? 'https://api.fastnear.com' : 'https://test.api.fastnear.com'
}

function parseFastNearAccountIds(value: unknown, expectedPublicKey: string): readonly string[] {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('Invalid NEAR account discovery response')
  }
  const record = value as Record<string, unknown>
  if (
    Object.keys(record).length !== 2 ||
    record.public_key !== expectedPublicKey ||
    !Array.isArray(record.account_ids) ||
    record.account_ids.length > MAXIMUM_FAST_NEAR_ACCOUNT_COUNT
  ) {
    throw new Error('Invalid NEAR account discovery response')
  }
  const accountIds = record.account_ids.map(accountId =>
    parseNearAccountId(accountId, 'Discovered NEAR account ID')
  )
  if (new Set(accountIds).size !== accountIds.length) {
    throw new Error('Duplicate NEAR account discovery result')
  }
  return Object.freeze(accountIds)
}

// Merge note (reference only, not a required resolution): this branch cannot import
// lookupFastNearAccounts because discovery/index.ts is absent. A later merge may switch
// this call back to lookupFastNearAccounts if that module still exports it, and should
// keep a5b67fb9's later edits to discovery/index.ts instead of replacing that file with
// this lookup.
async function lookupLedgerFastNearAccountIds(input: {
  readonly network: Network
  readonly publicKey: string
  readonly fetchImpl?: typeof fetch
  readonly signal: AbortSignal
}): Promise<{ readonly accountIds: readonly string[] }> {
  const publicKey = parseNearPublicKey(input.publicKey)
  const response = await fetchWithTimeout(
    `${fastNearOrigin(input.network)}/v0/public_key/${encodeURIComponent(publicKey)}`,
    {
      ...jsonRequestInit({
        method: 'GET',
        cache: 'no-store',
        credentials: 'omit',
        signal: input.signal
      }),
      timeoutMs: FAST_NEAR_TIMEOUT_MS,
      maxBytes: MAXIMUM_FAST_NEAR_RESPONSE_BYTES,
      fetcher: input.fetchImpl,
      acceptHttpErrors: 'status-only'
    }
  ).catch(error => {
    if (error instanceof FetchResponseTooLargeError) {
      throw new Error('NEAR account discovery response is too large')
    }
    throw error
  })
  if (!response.ok) {
    throw new Error(`NEAR account discovery failed with HTTP ${response.status}`)
  }
  return { accountIds: parseFastNearAccountIds(await response.json(), publicKey) }
}

export async function loadLedgerNearBoundAccounts(input: {
  readonly selection: LedgerNearBoundSelection
  readonly generation: number
  readonly signal: AbortSignal
  readonly rpc: Pick<NearReadRpc, 'getAccount' | 'getAccessKey'>
  readonly fetch?: typeof fetch
  readonly importedAccountIds: ReadonlySet<string>
}): Promise<LedgerNearBoundResult> {
  if (input.signal.aborted) return { status: 'aborted', generation: input.generation }
  try {
    const lookup = await lookupLedgerFastNearAccountIds({
      network: input.selection.network,
      publicKey: input.selection.publicKey,
      fetchImpl: input.fetch,
      signal: input.signal
    })
    if (input.signal.aborted) return { status: 'aborted', generation: input.generation }
    const gate = createRpcGate(LEDGER_NEAR_BOUND_RPC_CONCURRENCY)
    const namedIds = lookup.accountIds.filter(
      accountId =>
        accountId !== input.selection.implicitAccountId && isNamedNearAccountId(accountId)
    )
    const verified = await Promise.all(
      namedIds.map(async accountId => {
        const [account, accessKey] = await Promise.all([
          gate(() => {
            if (input.signal.aborted) return Promise.reject(input.signal.reason)
            return input.rpc.getAccount(accountId, input.signal)
          }),
          gate(() => {
            if (input.signal.aborted) return Promise.reject(input.signal.reason)
            return input.rpc.getAccessKey(accountId, input.selection.publicKey, input.signal)
          })
        ])
        if (!isFullAccessMatch(accountId, input.selection.publicKey, account, accessKey))
          return null
        return { accountId, balanceYocto: account.amountRaw }
      })
    )
    if (input.signal.aborted) return { status: 'aborted', generation: input.generation }
    const implicit = await readImplicitBalance(input)
    if (implicit.status === 'aborted') return { status: 'aborted', generation: input.generation }
    if (implicit.status === 'error') {
      return failureResult(
        input.generation,
        input.selection.implicitAccountId,
        '0',
        input.importedAccountIds
      )
    }
    return {
      status: 'ready',
      generation: input.generation,
      rows: ledgerNearBoundRows({
        implicitAccountId: input.selection.implicitAccountId,
        implicitBalanceYocto: implicit.status === 'ready' ? implicit.balance : null,
        named: verified.flatMap(match => (match === null ? [] : [match])),
        importedAccountIds: input.importedAccountIds
      })
    }
  } catch {
    if (input.signal.aborted) return { status: 'aborted', generation: input.generation }
    const implicit = await readImplicitBalance(input)
    if (implicit.status === 'aborted') return { status: 'aborted', generation: input.generation }
    return failureResult(
      input.generation,
      input.selection.implicitAccountId,
      implicit.status === 'ready' ? implicit.balance : '0',
      input.importedAccountIds
    )
  }
}

import { parseNearPublicKey } from '@/core/chains/near'
import { isNearImplicitAccountId } from '@/core/chains/near/identifiers'
import { lookupFastNearAccounts } from '@/infrastructure/chains/near/discovery'
import type { NearReadRpc } from '@/infrastructure/chains/near/near-rpc-types'
import type { Network } from '@/types'

export const LEDGER_NEAR_BOUND_DEBOUNCE_MS = 200
export const LEDGER_NEAR_BOUND_RPC_CONCURRENCY = 2
export const LEDGER_NEAR_BOUND_FAILURE_MESSAGE = 'Named and bound NEAR accounts are unavailable.'

export interface LedgerNearBoundSelection {
  readonly derivationPath: string
  readonly network: Network
  readonly publicKey: string
  readonly implicitAccountId: string
}

export type LedgerNearBoundRowKind = 'implicit' | 'bound-implicit' | 'named'

export interface LedgerNearBoundRow {
  readonly accountId: string
  readonly kind: LedgerNearBoundRowKind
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

interface DelegatedNearBalance {
  readonly accountId: string
  readonly kind: Exclude<LedgerNearBoundRowKind, 'implicit'>
  readonly balanceYocto: string
}

function isNamedNearAccountId(accountId: string): boolean {
  return accountId.endsWith('.near') || accountId.endsWith('.testnet')
}

function delegatedKind(accountId: string): Exclude<LedgerNearBoundRowKind, 'implicit'> | null {
  if (isNamedNearAccountId(accountId)) return 'named'
  if (isNearImplicitAccountId(accountId)) return 'bound-implicit'
  return null
}

function compareDelegatedBalance(left: DelegatedNearBalance, right: DelegatedNearBalance): number {
  const leftBalance = BigInt(left.balanceYocto)
  const rightBalance = BigInt(right.balanceYocto)
  if (leftBalance === rightBalance) return left.accountId.localeCompare(right.accountId)
  return leftBalance > rightBalance ? -1 : 1
}

export function ledgerNearBoundRows(input: {
  readonly implicitAccountId: string
  readonly implicitBalanceYocto: string | null
  readonly delegated: readonly DelegatedNearBalance[]
  readonly importedAccountIds: ReadonlySet<string>
}): readonly LedgerNearBoundRow[] {
  const delegated = [...input.delegated].sort(compareDelegatedBalance).map(account => ({
    accountId: account.accountId,
    kind: account.kind,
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
    ...delegated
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
    delegated: [],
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

export async function assertLedgerNearDelegatedFullAccess(input: {
  readonly publicKey: string
  readonly implicitAccountId: string
  readonly accountIds: readonly string[]
  readonly rpc: Pick<NearReadRpc, 'getAccount' | 'getAccessKey'>
  readonly signal: AbortSignal
}): Promise<void> {
  const delegated = input.accountIds.filter(accountId => accountId !== input.implicitAccountId)
  for (const accountId of delegated) {
    input.signal.throwIfAborted()
    const [account, accessKey] = await Promise.all([
      input.rpc.getAccount(accountId, input.signal),
      input.rpc.getAccessKey(accountId, input.publicKey, input.signal)
    ])
    if (!isFullAccessMatch(accountId, input.publicKey, account, accessKey)) {
      throw new Error('Ledger account changed. Select the account again.')
    }
  }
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
    const lookup = await lookupFastNearAccounts({
      network: input.selection.network,
      publicKey: parseNearPublicKey(input.selection.publicKey),
      fetchImpl: input.fetch,
      signal: input.signal
    })
    if (input.signal.aborted) return { status: 'aborted', generation: input.generation }
    const gate = createRpcGate(LEDGER_NEAR_BOUND_RPC_CONCURRENCY)
    const delegatedIds = lookup.accountIds.flatMap(accountId => {
      if (accountId === input.selection.implicitAccountId) return []
      const kind = delegatedKind(accountId)
      return kind === null ? [] : [{ accountId, kind }]
    })
    const verified = await Promise.all(
      delegatedIds.map(async ({ accountId, kind }) => {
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
        return { accountId, kind, balanceYocto: account.amountRaw }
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
        delegated: verified.flatMap(match => (match === null ? [] : [match])),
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

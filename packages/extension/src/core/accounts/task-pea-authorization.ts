import { parseSolanaPublicKey } from '@/core/chains/solana/identifiers'
import { isDevelopmentWorkbenchOrigin } from '@/core/dapp/first-party-policy'
import type { SolanaTransactionSummary } from '@/core/keyring/domain/signing-summary'
import {
  assertExactKeys,
  MAX_UINT64,
  readArray,
  readLiteral,
  readRecord,
  readSafeInteger,
  readString,
  readUnsignedDecimal
} from '@/infrastructure/keyring/multichain/raw-wallet-engine'
import type { TaskPeaTask } from './task-pea'

// A task authorization lets one workbench origin get task PEA signatures without a prompt per
// transaction. It only ever covers operations the wallet can fully decode; anything else still
// needs the ordinary per-transaction approval.
export const MAX_TASK_PEA_AUTHORIZATION_MS = 60 * 60 * 1000
const LEGACY_MAX_TASK_PEA_AUTHORIZATION_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_TASK_PEA_DESTINATIONS = 8
export const MAX_TASK_PEA_TOKEN_CAPS = 16

export interface TaskPeaTokenAmount {
  readonly mint: string
  readonly amountRaw: string
}

export interface TaskPeaSolanaPolicy {
  readonly chainId: string
  // Owners outside the task that may receive SOL and tokens. Reclaimed rent stays with the legs.
  readonly destinations: readonly string[]
  // Caps count value leaving the task, including network fees; moves between legs are free.
  readonly lamportsCap: string
  readonly tokenCaps: readonly TaskPeaTokenAmount[]
  readonly maxPriorityFeeLamports: string
}

/**
 * BSC: the wallet itself builds every trade, so the grant only names the tokens the site may have
 * it buy and how much those buys may spend, in BNB or, for a task that trades in it, bnbZEC. Sales
 * only bring that back to the leg.
 */
export interface TaskPeaEvmPolicy {
  // CAIP-2, such as eip155:56.
  readonly chainId: string
  // In the smallest unit of what the buys spend; BNB and bnbZEC both have 18 decimals.
  readonly weiCap: string
  // Lowercase token contracts.
  readonly tokens: readonly string[]
  // The buys spend bnbZEC instead of BNB.
  readonly pay?: 'zec'
}

export interface TaskPeaSpend {
  // The native coin's smallest unit on the grant's chain: lamports, or wei under an EVM policy.
  readonly lamports: string
  readonly tokens: readonly TaskPeaTokenAmount[]
}

export interface TaskPeaAuthorization {
  readonly schemaVersion: 1
  readonly origin: string
  readonly authorizedAt: number
  readonly expiresAt: number
  // Exactly one of the two: a task authorization covers the legs of one chain.
  readonly solana?: TaskPeaSolanaPolicy
  readonly evm?: TaskPeaEvmPolicy
  readonly spent: TaskPeaSpend
}

export type TaskPeaGateDenial =
  | 'no-authorization'
  | 'expired'
  | 'wrong-origin'
  | 'wrong-chain'
  | 'leg-not-signable'
  | 'extra-signers'
  | 'simulation-not-succeeded'
  | 'fee-unknown'
  | 'priority-fee-too-high'
  | 'instruction-not-allowed'
  | 'destination-not-allowed'
  | 'cap-exceeded'

export type TaskPeaGateDecision =
  | Readonly<{ allowed: true; spend: TaskPeaSpend }>
  | Readonly<{ allowed: false; reason: TaskPeaGateDenial }>

// Derives the associated token account for (owner, mint, token program).
export type AssociatedTokenAccountResolver = (
  owner: string,
  mint: string,
  tokenProgram: string
) => string

const EMPTY_SPEND: TaskPeaSpend = Object.freeze({ lamports: '0', tokens: Object.freeze([]) })

// Rent for the largest associated token account the gate may pay for: a Token-2022 account with
// the immutable owner extension is 170 bytes, and rent exemption costs (170 + 128) * 6960.
const MAX_ASSOCIATED_TOKEN_ACCOUNT_RENT_LAMPORTS = 2_074_080n

function readTimestamp(value: unknown, label: string): number {
  return readSafeInteger(value, label, Number.MAX_SAFE_INTEGER)
}

function readSolanaAddress(value: unknown, label: string): string {
  try {
    return parseSolanaPublicKey(readString(value, label, 44))
  } catch {
    throw new Error(`${label} is invalid`)
  }
}

function readOrigin(value: unknown): string {
  const origin = readString(value, 'task PEA authorization origin', 2_048)
  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    throw new Error('task PEA authorization origin is invalid')
  }
  if (
    (parsed.protocol !== 'https:' && !isDevelopmentWorkbenchOrigin(origin)) ||
    parsed.origin !== origin
  ) {
    throw new Error('task PEA authorization origin is invalid')
  }
  return origin
}

function readTokenAmounts(value: unknown, label: string): readonly TaskPeaTokenAmount[] {
  const amounts = readArray(
    value,
    label,
    (item, index) => {
      const itemLabel = `${label}[${index}]`
      const record = readRecord(item, itemLabel)
      assertExactKeys(record, ['mint', 'amountRaw'], [], itemLabel)
      return Object.freeze({
        mint: readSolanaAddress(record.mint, `${itemLabel}.mint`),
        amountRaw: readUnsignedDecimal(record.amountRaw, `${itemLabel}.amountRaw`, MAX_UINT64)
      })
    },
    MAX_TASK_PEA_TOKEN_CAPS
  )
  if (new Set(amounts.map(amount => amount.mint)).size !== amounts.length) {
    throw new Error(`${label} repeats a mint`)
  }
  return amounts
}

export function parseTaskPeaSolanaPolicy(value: unknown): TaskPeaSolanaPolicy {
  const label = 'task PEA Solana policy'
  const record = readRecord(value, label)
  assertExactKeys(
    record,
    ['chainId', 'destinations', 'lamportsCap', 'tokenCaps', 'maxPriorityFeeLamports'],
    [],
    label
  )
  const chainId = readString(record.chainId, `${label}.chainId`, 64)
  if (!/^solana:[1-9A-HJ-NP-Za-km-z]{32}$/.test(chainId)) {
    throw new Error(`${label}.chainId is invalid`)
  }
  const destinations = readArray(
    record.destinations,
    `${label}.destinations`,
    (item, index) => readSolanaAddress(item, `${label}.destinations[${index}]`),
    MAX_TASK_PEA_DESTINATIONS
  )
  if (new Set(destinations).size !== destinations.length) {
    throw new Error(`${label}.destinations repeats an address`)
  }
  return Object.freeze({
    chainId,
    destinations,
    lamportsCap: readUnsignedDecimal(record.lamportsCap, `${label}.lamportsCap`, MAX_UINT64),
    tokenCaps: readTokenAmounts(record.tokenCaps, `${label}.tokenCaps`),
    maxPriorityFeeLamports: readUnsignedDecimal(
      record.maxPriorityFeeLamports,
      `${label}.maxPriorityFeeLamports`,
      MAX_UINT64
    )
  })
}

export function parseTaskPeaEvmPolicy(value: unknown): TaskPeaEvmPolicy {
  const label = 'task PEA EVM policy'
  const record = readRecord(value, label)
  assertExactKeys(record, ['chainId', 'weiCap', 'tokens'], ['pay'], label)
  const chainId = readString(record.chainId, `${label}.chainId`, 32)
  if (!/^eip155:[1-9][0-9]{0,9}$/.test(chainId)) throw new Error(`${label}.chainId is invalid`)
  const tokens = readArray(
    record.tokens,
    `${label}.tokens`,
    (item, index) => {
      const token = readString(item, `${label}.tokens[${index}]`, 42)
      if (!/^0x[0-9a-fA-F]{40}$/.test(token) || /^0x0{40}$/.test(token)) {
        throw new Error(`${label}.tokens[${index}] is invalid`)
      }
      return token.toLowerCase()
    },
    MAX_TASK_PEA_TOKEN_CAPS
  )
  if (tokens.length === 0) throw new Error(`${label}.tokens is empty`)
  if (new Set(tokens).size !== tokens.length) throw new Error(`${label}.tokens repeats a token`)
  return Object.freeze({
    chainId,
    weiCap: readUnsignedDecimal(record.weiCap, `${label}.weiCap`, MAX_UINT64),
    tokens: Object.freeze(tokens),
    ...(record.pay === undefined
      ? {}
      : { pay: readLiteral(record.pay, ['zec'] as const, `${label}.pay`) })
  })
}

type TaskPeaPolicy = Readonly<{ solana?: TaskPeaSolanaPolicy; evm?: TaskPeaEvmPolicy }>

function parseTaskPeaSpend(value: unknown, policy: TaskPeaPolicy): TaskPeaSpend {
  const label = 'task PEA authorization spent'
  const record = readRecord(value, label)
  assertExactKeys(record, ['lamports', 'tokens'], [], label)
  const spend = Object.freeze({
    lamports: readUnsignedDecimal(record.lamports, `${label}.lamports`, MAX_UINT64),
    tokens: readTokenAmounts(record.tokens, `${label}.tokens`)
  })
  if (!withinCaps(spend, policy)) throw new Error(`${label} exceeds its caps`)
  return spend
}

export function parseTaskPeaAuthorization(value: unknown): TaskPeaAuthorization {
  const label = 'task PEA authorization'
  const record = readRecord(value, label)
  assertExactKeys(
    record,
    ['schemaVersion', 'origin', 'authorizedAt', 'expiresAt', 'spent'],
    ['solana', 'evm'],
    label
  )
  if ((record.solana === undefined) === (record.evm === undefined)) {
    throw new Error(`${label} must cover exactly one chain`)
  }
  readLiteral(record.schemaVersion, [1], `${label}.schemaVersion`)
  const authorizedAt = readTimestamp(record.authorizedAt, `${label}.authorizedAt`)
  const expiresAt = readTimestamp(record.expiresAt, `${label}.expiresAt`)
  if (
    expiresAt <= authorizedAt ||
    expiresAt - authorizedAt > LEGACY_MAX_TASK_PEA_AUTHORIZATION_MS
  ) {
    throw new Error(`${label} lifetime is invalid`)
  }
  const policy: TaskPeaPolicy =
    record.solana !== undefined
      ? { solana: parseTaskPeaSolanaPolicy(record.solana) }
      : { evm: parseTaskPeaEvmPolicy(record.evm) }
  return Object.freeze({
    schemaVersion: 1,
    origin: readOrigin(record.origin),
    authorizedAt,
    expiresAt: Math.min(expiresAt, authorizedAt + MAX_TASK_PEA_AUTHORIZATION_MS),
    ...policy,
    spent: parseTaskPeaSpend(record.spent, policy)
  })
}

export function createTaskPeaAuthorization(
  input: Readonly<{
    origin: string
    now: number
    durationMs: number
  }> &
    (Readonly<{ solana: TaskPeaSolanaPolicy }> | Readonly<{ evm: TaskPeaEvmPolicy }>)
): TaskPeaAuthorization {
  const durationMs = readSafeInteger(input.durationMs, 'durationMs', MAX_TASK_PEA_AUTHORIZATION_MS)
  return parseTaskPeaAuthorization({
    schemaVersion: 1,
    origin: input.origin,
    authorizedAt: input.now,
    expiresAt: input.now + durationMs,
    ...('solana' in input ? { solana: input.solana } : { evm: input.evm }),
    spent: EMPTY_SPEND
  })
}

function tokenAmount(amounts: readonly TaskPeaTokenAmount[], mint: string): bigint {
  return BigInt(amounts.find(amount => amount.mint === mint)?.amountRaw ?? '0')
}

function withinCaps(spend: TaskPeaSpend, policy: TaskPeaPolicy): boolean {
  if (policy.evm)
    return BigInt(spend.lamports) <= BigInt(policy.evm.weiCap) && spend.tokens.length === 0
  const solana = policy.solana!
  return (
    BigInt(spend.lamports) <= BigInt(solana.lamportsCap) &&
    spend.tokens.every(
      amount => BigInt(amount.amountRaw) <= tokenAmount(solana.tokenCaps, amount.mint)
    )
  )
}

function combineSpend(left: TaskPeaSpend, right: TaskPeaSpend): TaskPeaSpend {
  const mints = [...new Set([...left.tokens, ...right.tokens].map(amount => amount.mint))].sort()
  const lamports = BigInt(left.lamports) + BigInt(right.lamports)
  const tokens = mints.map(mint => ({
    mint,
    amount: tokenAmount(left.tokens, mint) + tokenAmount(right.tokens, mint)
  }))
  return Object.freeze({
    lamports: lamports.toString(),
    tokens: Object.freeze(
      tokens
        .filter(token => token.amount > 0n)
        .map(token => Object.freeze({ mint: token.mint, amountRaw: token.amount.toString() }))
    )
  })
}

/** The native coin a grant lets its site spend, and how much of that it has spent. */
export function taskPeaNativeSpend(
  authorization: Pick<TaskPeaAuthorization, 'solana' | 'evm' | 'spent'>
): Readonly<{ limitRaw: string; spentRaw: string }> {
  return {
    limitRaw: authorization.evm?.weiCap ?? authorization.solana!.lamportsCap,
    spentRaw: authorization.spent.lamports
  }
}

export function reserveTaskPeaSpend(
  authorization: TaskPeaAuthorization,
  spend: TaskPeaSpend
): TaskPeaAuthorization {
  const spent = combineSpend(authorization.spent, spend)
  if (!withinCaps(spent, authorization)) throw new Error('Task PEA spend exceeds its caps')
  return Object.freeze({ ...authorization, spent })
}

export type TaskPeaTradeDenial =
  | 'no-authorization'
  | 'expired'
  | 'wrong-origin'
  | 'leg-not-signable'
  | 'mint-not-allowed'
  | 'cap-exceeded'

export class TaskPeaTradeDeniedError extends Error {
  constructor(readonly reason: TaskPeaTradeDenial) {
    super(
      {
        'no-authorization': 'Authorize the task before trading',
        expired: 'The task authorization expired; authorize the task again',
        'wrong-origin': 'Another site holds this task authorization',
        'leg-not-signable': 'This task address cannot trade',
        'mint-not-allowed': 'The task authorization does not list this token',
        'cap-exceeded': 'This trade would go over the authorized budget'
      }[reason]
    )
    this.name = 'TaskPeaTradeDeniedError'
  }
}

/**
 * Reserves a swap the wallet builds for a task leg. Trades may only touch mints the grant lists;
 * SOL spent buying them counts against the grant's SOL cap, while selling them back into the leg
 * is free. A reservation stays spent even if the swap then fails, which only ever lowers the
 * budget left.
 */
export function reserveTaskPeaTrade(
  task: TaskPeaTask,
  input: Readonly<{
    origin: string
    now: number
    legIndex: number
    mint: string
    // Native coin the buy spends: lamports, or wei under an EVM grant; 0 for a sale.
    nativeIn: string
  }>
): TaskPeaTask {
  const authorization = task.authorization
  if (!authorization) throw new TaskPeaTradeDeniedError('no-authorization')
  if (input.now >= authorization.expiresAt) throw new TaskPeaTradeDeniedError('expired')
  if (input.origin !== authorization.origin) throw new TaskPeaTradeDeniedError('wrong-origin')
  const leg = task.legs[input.legIndex]
  const family = authorization.evm ? 'evm' : 'solana'
  if (!leg || leg.family !== family || leg.state === 'retired') {
    throw new TaskPeaTradeDeniedError('leg-not-signable')
  }
  const listed = authorization.evm
    ? authorization.evm.tokens.includes(input.mint.toLowerCase())
    : authorization.solana!.tokenCaps.some(cap => cap.mint === input.mint)
  if (!listed) throw new TaskPeaTradeDeniedError('mint-not-allowed')
  let reserved: TaskPeaAuthorization
  try {
    reserved = reserveTaskPeaSpend(authorization, {
      lamports: input.nativeIn,
      tokens: Object.freeze([])
    })
  } catch {
    throw new TaskPeaTradeDeniedError('cap-exceeded')
  }
  return Object.freeze({
    ...task,
    updatedAt: Math.max(task.updatedAt, input.now),
    authorization: reserved
  })
}

function deny(reason: TaskPeaGateDenial): TaskPeaGateDecision {
  return Object.freeze({ allowed: false, reason })
}

/**
 * Decides whether a task PEA may sign a Solana transaction without a per-transaction prompt.
 * Every instruction must be one the wallet decodes, and value may leave the task only towards
 * approved destinations and within the remaining caps.
 */
export function evaluateSolanaTaskSigning(
  input: Readonly<{
    task: TaskPeaTask
    legIndex: number
    origin: string
    now: number
    summary: SolanaTransactionSummary
    associatedTokenAccount: AssociatedTokenAccountResolver
  }>
): TaskPeaGateDecision {
  const authorization = input.task.authorization
  if (!authorization) return deny('no-authorization')
  if (input.now >= authorization.expiresAt) return deny('expired')
  if (input.origin !== authorization.origin) return deny('wrong-origin')
  const policy = authorization.solana
  const fields = input.summary.fields
  if (!policy || input.summary.chainId !== policy.chainId) return deny('wrong-chain')

  const leg = input.task.legs[input.legIndex]
  if (!leg || leg.family !== 'solana' || leg.state === 'retired') return deny('leg-not-signable')
  const signer = leg.address
  if (fields.requiredSigners.length !== 1 || fields.requiredSigners[0] !== signer) {
    return deny('extra-signers')
  }
  if (fields.simulationStatus !== 'succeeded') return deny('simulation-not-succeeded')
  if (fields.feeLamports === null) return deny('fee-unknown')
  if (BigInt(fields.maximumPriorityFeeLamports ?? '0') > BigInt(policy.maxPriorityFeeLamports)) {
    return deny('priority-fee-too-high')
  }

  const taskOwners = new Set(
    input.task.legs
      .filter(candidate => candidate.family === 'solana' && candidate.state !== 'retired')
      .map(candidate => candidate.address)
  )
  const allowedOwners = [...taskOwners, ...policy.destinations]
  const ownerOfTokenAccount = (account: string, mint: string, tokenProgram: string) =>
    allowedOwners.find(owner => input.associatedTokenAccount(owner, mint, tokenProgram) === account)

  let lamports = BigInt(fields.feeLamports)
  const tokens = new Map<string, bigint>()
  for (const instruction of fields.instructions) {
    const interpretation = instruction.interpretation
    switch (interpretation.kind) {
      case 'compute-unit-limit':
      case 'compute-unit-price':
      case 'compute-request-heap-frame':
      case 'compute-loaded-accounts-data-size-limit':
      case 'compute-request-units-deprecated':
        break
      case 'system-transfer':
        if (interpretation.from !== signer) return deny('instruction-not-allowed')
        if (!allowedOwners.includes(interpretation.to)) return deny('destination-not-allowed')
        if (!taskOwners.has(interpretation.to)) lamports += BigInt(interpretation.lamports)
        break
      case 'spl-token-transfer': {
        const mint = interpretation.mint
        // Unchecked transfers name no mint, so neither the cap nor the destination owner holds.
        if (mint === null || interpretation.authority !== signer) {
          return deny('instruction-not-allowed')
        }
        if (
          interpretation.source !==
          input.associatedTokenAccount(signer, mint, instruction.programId)
        ) {
          return deny('instruction-not-allowed')
        }
        const owner = ownerOfTokenAccount(interpretation.destination, mint, instruction.programId)
        if (owner === undefined) return deny('destination-not-allowed')
        if (!taskOwners.has(owner)) {
          tokens.set(mint, (tokens.get(mint) ?? 0n) + BigInt(interpretation.amountRaw))
        }
        break
      }
      case 'associated-token-create-idempotent':
        if (interpretation.payer !== signer) return deny('instruction-not-allowed')
        if (!allowedOwners.includes(interpretation.owner)) return deny('destination-not-allowed')
        if (
          interpretation.associatedAccount !==
          input.associatedTokenAccount(
            interpretation.owner,
            interpretation.mint,
            interpretation.tokenProgram
          )
        ) {
          return deny('instruction-not-allowed')
        }
        // Rent paid into an account another owner controls leaves the task.
        if (!taskOwners.has(interpretation.owner)) {
          lamports += MAX_ASSOCIATED_TOKEN_ACCOUNT_RENT_LAMPORTS
        }
        break
      case 'spl-token-close-account':
        if (interpretation.owner !== signer) return deny('instruction-not-allowed')
        // Closing a wrapped SOL account releases its whole balance, which the summary cannot
        // size, so released lamports may only return to a task leg.
        if (!taskOwners.has(interpretation.destination)) return deny('destination-not-allowed')
        break
      default:
        // Unknown instructions, delegations and authority changes never sign without a prompt.
        return deny('instruction-not-allowed')
    }
  }

  const spend: TaskPeaSpend = Object.freeze({
    lamports: lamports.toString(),
    tokens: Object.freeze(
      [...tokens.entries()]
        .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
        .map(([mint, amount]) => Object.freeze({ mint, amountRaw: amount.toString() }))
    )
  })
  if (!withinCaps(combineSpend(authorization.spent, spend), { solana: policy })) {
    return deny('cap-exceeded')
  }
  return Object.freeze({ allowed: true, spend })
}

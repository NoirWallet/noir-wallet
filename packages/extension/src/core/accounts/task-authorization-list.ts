import { parseSolanaPublicKey } from '@/core/chains/solana/identifiers'
import { isDevelopmentWorkbenchOrigin } from '@/core/dapp/first-party-policy'
import {
  assertExactKeys,
  MAX_BIP32_INDEX,
  MAX_UINT64,
  readArray,
  readLiteral,
  readRecord,
  readSafeInteger,
  readString,
  readUnsignedDecimal
} from '@/infrastructure/keyring/multichain/raw-wallet-engine'
import { TASK_PEA_SCENES, type TaskPeaScene, type TaskPeaTask } from './task-pea'
import { MAX_TASK_PEA_TOKEN_CAPS } from './task-pea-authorization'

const MAX_LISTED_AUTHORIZATIONS = 10_000

export interface TaskAuthorizationTokenUsage {
  readonly mint: string
  readonly spentRaw: string
  readonly capRaw: string
}

export interface TaskAuthorizationSummary {
  readonly taskSequence: number
  readonly scene: TaskPeaScene
  readonly origin: string
  readonly expiresAt: number
  // Which chain the grant covers; spent and cap count that chain's native coin (lamports or wei),
  // or bnbZEC on a BSC task that trades in it.
  readonly chain: 'solana' | 'bsc'
  readonly pay?: 'zec'
  readonly lamportsSpent: string
  readonly lamportsCap: string
  readonly tokens: readonly TaskAuthorizationTokenUsage[]
}

export interface TaskAuthorizationList {
  // Names the account the list was read from, so a revoke cannot land on another account's
  // task that reuses the same sequence after an account switch. Null when the active account
  // cannot hold task addresses.
  readonly accountKey: string | null
  readonly authorizations: readonly TaskAuthorizationSummary[]
}

/** Authorizations that can still sign, newest task first. */
export function summarizeTaskAuthorizations(
  tasks: readonly TaskPeaTask[],
  now: number
): readonly TaskAuthorizationSummary[] {
  const summaries = tasks.flatMap((task): TaskAuthorizationSummary[] => {
    const authorization = task.authorization
    if (!authorization || authorization.expiresAt <= now) return []
    const { solana, evm, spent } = authorization
    const common = {
      taskSequence: task.taskSequence,
      scene: task.scene,
      origin: authorization.origin,
      expiresAt: authorization.expiresAt,
      lamportsSpent: spent.lamports
    }
    if (evm) {
      return [
        Object.freeze({
          ...common,
          chain: 'bsc' as const,
          ...(evm.pay ? { pay: evm.pay } : {}),
          lamportsCap: evm.weiCap,
          // The grant lists tokens the wallet may buy; none of them may leave the task.
          tokens: Object.freeze(
            evm.tokens.map(mint => Object.freeze({ mint, spentRaw: '0', capRaw: '0' }))
          )
        })
      ]
    }
    if (!solana) return []
    return [
      Object.freeze({
        ...common,
        chain: 'solana' as const,
        lamportsCap: solana.lamportsCap,
        tokens: Object.freeze(
          solana.tokenCaps.map(cap =>
            Object.freeze({
              mint: cap.mint,
              spentRaw: spent.tokens.find(token => token.mint === cap.mint)?.amountRaw ?? '0',
              capRaw: cap.amountRaw
            })
          )
        )
      })
    ]
  })
  return Object.freeze(summaries.sort((left, right) => right.taskSequence - left.taskSequence))
}

// A site that may hold an authorization: https, or a development build's own local workbench.
function readSiteOrigin(value: unknown, label: string): string {
  const origin = readString(value, label, 2_048)
  let parsed: URL
  try {
    parsed = new URL(origin)
  } catch {
    throw new Error(`${label} is invalid`)
  }
  if (
    (parsed.protocol !== 'https:' && !isDevelopmentWorkbenchOrigin(origin)) ||
    parsed.origin !== origin
  ) {
    throw new Error(`${label} is invalid`)
  }
  return origin
}

function readAmount(value: unknown, label: string): string {
  return readUnsignedDecimal(value, label, MAX_UINT64)
}

function parseTokenUsage(
  value: unknown,
  label: string,
  chain: TaskAuthorizationSummary['chain']
): TaskAuthorizationTokenUsage {
  const record = readRecord(value, label)
  assertExactKeys(record, ['mint', 'spentRaw', 'capRaw'], [], label)
  let mint: string
  try {
    if (chain === 'bsc') {
      mint = readString(record.mint, `${label}.mint`, 42)
      if (!/^0x[0-9a-f]{40}$/.test(mint)) throw new Error('invalid')
    } else {
      mint = parseSolanaPublicKey(readString(record.mint, `${label}.mint`, 44))
    }
  } catch {
    throw new Error(`${label}.mint is invalid`)
  }
  return Object.freeze({
    mint,
    spentRaw: readAmount(record.spentRaw, `${label}.spentRaw`),
    capRaw: readAmount(record.capRaw, `${label}.capRaw`)
  })
}

function parseSummary(value: unknown, label: string): TaskAuthorizationSummary {
  const record = readRecord(value, label)
  assertExactKeys(
    record,
    [
      'taskSequence',
      'scene',
      'origin',
      'expiresAt',
      'chain',
      'lamportsSpent',
      'lamportsCap',
      'tokens'
    ],
    ['pay'],
    label
  )
  const chain = readLiteral(record.chain, ['solana', 'bsc'] as const, `${label}.chain`)
  if (record.pay !== undefined && chain !== 'bsc') throw new Error(`${label}.pay is invalid`)
  return Object.freeze({
    taskSequence: readSafeInteger(record.taskSequence, `${label}.taskSequence`, MAX_BIP32_INDEX),
    scene: readLiteral(record.scene, TASK_PEA_SCENES, `${label}.scene`),
    origin: readSiteOrigin(record.origin, `${label}.origin`),
    expiresAt: readSafeInteger(record.expiresAt, `${label}.expiresAt`, Number.MAX_SAFE_INTEGER),
    chain,
    ...(record.pay === undefined
      ? {}
      : { pay: readLiteral(record.pay, ['zec'] as const, `${label}.pay`) }),
    lamportsSpent: readAmount(record.lamportsSpent, `${label}.lamportsSpent`),
    lamportsCap: readAmount(record.lamportsCap, `${label}.lamportsCap`),
    tokens: readArray(
      record.tokens,
      `${label}.tokens`,
      (item, index) => parseTokenUsage(item, `${label}.tokens[${index}]`, chain),
      MAX_TASK_PEA_TOKEN_CAPS
    )
  })
}

export function parseTaskAuthorizationList(value: unknown): TaskAuthorizationList {
  const label = 'task authorization list'
  const record = readRecord(value, label)
  assertExactKeys(record, ['accountKey', 'authorizations'], [], label)
  const accountKey =
    record.accountKey === null ? null : readString(record.accountKey, `${label}.accountKey`, 4_096)
  const authorizations = readArray(
    record.authorizations,
    `${label}.authorizations`,
    (item, index) => parseSummary(item, `${label}.authorizations[${index}]`),
    MAX_LISTED_AUTHORIZATIONS
  )
  if (accountKey === null && authorizations.length > 0) {
    throw new Error(`${label} has authorizations without an account`)
  }
  return Object.freeze({ accountKey, authorizations })
}

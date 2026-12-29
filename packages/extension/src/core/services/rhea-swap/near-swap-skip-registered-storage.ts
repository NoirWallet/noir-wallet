import { parseNearAccountId } from '@/core/chains/near'
import type { NearWrapTransaction } from './rhea-swap-near-wrap'

type NearSwapAction = NearWrapTransaction['actions'][number]
type NearSwapFunctionCall = Extract<NearSwapAction, { type: 'functionCall' }>

export interface NearSwapStorageLookup {
  readonly isFungibleTokenAccountRegistered: (
    contractId: string,
    accountId: string
  ) => Promise<boolean>
  readonly viewFunction?: (
    contractId: string,
    methodName: string,
    args: Readonly<Record<string, unknown>>
  ) => Promise<unknown>
}

function readAccountId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  try {
    return parseNearAccountId(value)
  } catch {
    return null
  }
}

function functionCall(action: NearSwapAction): NearSwapFunctionCall | null {
  return action.type === 'functionCall' ? action : null
}

function isFunctionArgs(
  args: NearSwapFunctionCall['args']
): args is Readonly<Record<string, unknown>> {
  return !Array.isArray(args)
}

function objectArgs(action: NearSwapFunctionCall): Readonly<Record<string, unknown>> | null {
  return isFunctionArgs(action.args) ? action.args : null
}

function storageDepositAccount(
  transaction: NearWrapTransaction,
  action: NearSwapFunctionCall,
  sender: string
): string | null {
  const args = objectArgs(action)
  if (!args || args.registration_only !== true) return null
  if (args.account_id === undefined) return transaction.signerId ?? sender
  return readAccountId(args.account_id)
}

function tokensStorageDeposit(
  action: NearSwapFunctionCall
): Readonly<{ user: string; tokens: readonly string[] }> | null {
  const args = objectArgs(action)
  if (!args) return null
  const user = readAccountId(args.user)
  if (!user || !Array.isArray(args.tokens) || args.tokens.length === 0) return null
  const tokens: string[] = []
  for (const token of args.tokens) {
    const tokenId = readAccountId(token)
    if (!tokenId) return null
    tokens.push(tokenId)
  }
  return Object.freeze({ user, tokens: Object.freeze(tokens) })
}

function tokensRegistered(value: unknown, count: number): boolean | null {
  if (!Array.isArray(value) || value.length !== count) return null
  if (!value.every(item => typeof item === 'boolean')) return null
  return value.every(Boolean)
}

/**
 * Drop provider registration actions whose accounts are already registered.
 * A failed or incomplete lookup keeps the original action so the swap can still register.
 */
export async function skipRegisteredNearSwapStorage(
  transactions: readonly NearWrapTransaction[],
  senderValue: string,
  lookup: NearSwapStorageLookup
): Promise<readonly NearWrapTransaction[]> {
  const sender = parseNearAccountId(senderValue, 'RHEA Swap NEAR sender')
  const storageQueries = new Map<string, Promise<boolean | null>>()
  const tokenQueries = new Map<string, Promise<boolean | null>>()

  const storageRegistered = (contractId: string, accountId: string) => {
    const key = `${contractId}\0${accountId}`
    const existing = storageQueries.get(key)
    if (existing) return existing
    const pending = lookup
      .isFungibleTokenAccountRegistered(contractId, accountId)
      .then(registered => (typeof registered === 'boolean' ? registered : null))
      .catch(() => null)
    storageQueries.set(key, pending)
    return pending
  }

  const userTokensRegistered = (contractId: string, user: string, tokens: readonly string[]) => {
    const key = `${contractId}\0${user}\0${tokens.join('\0')}`
    const existing = tokenQueries.get(key)
    if (existing) return existing
    const viewFunction = lookup.viewFunction
    const pending = viewFunction
      ? viewFunction(contractId, 'query_user_tokens_registered', { user, tokens })
          .then(result => tokensRegistered(result, tokens.length))
          .catch(() => null)
      : Promise.resolve(null)
    tokenQueries.set(key, pending)
    return pending
  }

  const pending = transactions.map(async transaction => {
    const kept: NearSwapAction[] = []
    for (const action of transaction.actions) {
      const call = functionCall(action)
      if (!call) {
        kept.push(action)
        continue
      }
      if (call.methodName === 'storage_deposit') {
        const accountId = storageDepositAccount(transaction, call, sender)
        if (accountId && (await storageRegistered(transaction.receiverId, accountId)) === true) {
          continue
        }
      } else if (call.methodName === 'tokens_storage_deposit') {
        const registration = tokensStorageDeposit(call)
        if (
          registration &&
          (await userTokensRegistered(
            transaction.receiverId,
            registration.user,
            registration.tokens
          )) === true
        ) {
          continue
        }
      }
      kept.push(action)
    }
    if (kept.length === 0) return null
    if (kept.length === transaction.actions.length) return transaction
    return Object.freeze({
      ...transaction,
      actions: Object.freeze(kept)
    })
  })

  const next = (await Promise.all(pending)).filter(
    (transaction): transaction is NearWrapTransaction => transaction !== null
  )
  if (next.length === 0) {
    throw new Error('RHEA Swap NEAR batch has no remaining transactions')
  }
  return Object.freeze(next)
}

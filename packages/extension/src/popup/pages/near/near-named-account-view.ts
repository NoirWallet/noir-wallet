import { parseNearAccountCreateServerMessage } from '@/core/chains/near/account-creation'
import {
  NEAR_NAMED_ACCOUNT_PATH,
  nearNamedAvailabilityAccountId,
  type NamedAccountRecovery
} from '@/core/chains/near/mnemonic-create'
import type { NearNamedAccountError } from '@/popup/components/near/near-account-ui-model'

export type NamedAccountPageView =
  | { readonly type: 'success' }
  | { readonly type: 'confirming' }
  | { readonly type: 'pending'; readonly nearAccountId: string }
  | { readonly type: 'failure'; readonly error: NearNamedAccountError; readonly message?: string }
  | { readonly type: 'ignore' }

export function namedAccountCreationView(result: {
  readonly status: string
  readonly message?: unknown
  readonly nearAccountId?: string
}): NamedAccountPageView {
  if (result.status === 'created') return { type: 'success' }
  if (result.status === 'confirming') return { type: 'confirming' }
  if (result.status === 'pending' && typeof result.nearAccountId === 'string') {
    return { type: 'pending', nearAccountId: result.nearAccountId }
  }
  if (result.status === 'rejected' || result.status === 'unavailable') {
    const message = parseNearAccountCreateServerMessage(result.message)
    return { type: 'failure', error: result.status, ...(message ? { message } : {}) }
  }
  if (result.status === 'taken' || result.status === 'timeout') {
    return { type: 'failure', error: result.status }
  }
  if (result.status === 'invalid' || result.status === 'unsupported') {
    return { type: 'failure', error: 'unavailable' }
  }
  return { type: 'ignore' }
}

export function nearAccountNamePrefix(accountId: string): string {
  const account = nearNamedAvailabilityAccountId(accountId.slice(0, -'.near'.length))
  if (!accountId.endsWith('.near') || account !== accountId) return ''
  return accountId.slice(0, -'.near'.length)
}

export function namedAccountRecoveryPath(
  recovery: NamedAccountRecovery | null,
  currentPath: string
): string | null {
  if (!recovery || currentPath === NEAR_NAMED_ACCOUNT_PATH) return null
  if (
    currentPath === '/' ||
    currentPath.startsWith('/?') ||
    currentPath.startsWith('/onboarding')
  ) {
    return NEAR_NAMED_ACCOUNT_PATH
  }
  return null
}

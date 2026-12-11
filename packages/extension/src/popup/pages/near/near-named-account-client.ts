import { request } from '@/lib/runtime-request'
import { isRuntimeReply } from '@/background/runtime/response'
import {
  NEAR_NAME_AVAILABILITY_DEBOUNCE_MS,
  NEAR_NAMED_ACCOUNT_PATH,
  nearNamedAvailabilityAccountId,
  recoverableNamedAccount,
  type NamedAccountRecovery
} from '@/core/chains/near/mnemonic-create'
import { initializeRuntimeNetwork } from '@/lib/runtime-network'
import {
  createNearAccountCreationIntentStore,
  type NearAccountCreationResult
} from '@/background/network/near/near-named-account'
import type { NearNamedAccountError } from '@/popup/components/near/near-account-ui-model'

export { NEAR_NAME_AVAILABILITY_DEBOUNCE_MS, NEAR_NAMED_ACCOUNT_PATH }

export interface NearNamedAccountMessageScope {
  readonly walletId: string
  readonly accountId: string
}

export interface NearNamedAccountCreateMessage extends NearNamedAccountMessageScope {
  readonly type: 'network/named-account'
  action: 'create'
  chain: 'near'
  readonly nearAccountId: string
}

export interface NearNamedAccountCheckMessage extends NearNamedAccountMessageScope {
  readonly type: 'network/named-account'
  action: 'check'
  chain: 'near'
  readonly nearAccountId: string
}

export type NearNamedAccountScopeMessage = NearNamedAccountMessageScope & {
  readonly type: 'network/named-account'
  readonly action: 'status' | 'abandon'
  readonly chain: 'near'
}

export type NamedAccountPageView =
  | { readonly type: 'success' }
  | { readonly type: 'confirming' }
  | { readonly type: 'pending'; readonly nearAccountId: string }
  | { readonly type: 'failure'; readonly error: NearNamedAccountError }
  | { readonly type: 'ignore' }

export function nearNamedAccountCreateMessage(input: {
  readonly walletId: string
  readonly accountId: string
  readonly nearAccountId: string
}): NearNamedAccountCreateMessage {
  return {
    type: 'network/named-account',
    action: 'create',
    chain: 'near',
    walletId: input.walletId,
    accountId: input.accountId,
    nearAccountId: input.nearAccountId
  }
}

export function nearNamedAccountCheckMessage(input: {
  readonly walletId: string
  readonly accountId: string
  readonly nearAccountId: string
}): NearNamedAccountCheckMessage {
  return {
    type: 'network/named-account',
    action: 'check',
    chain: 'near',
    walletId: input.walletId,
    accountId: input.accountId,
    nearAccountId: input.nearAccountId
  }
}

export function nearNamedAccountStatusMessage(
  scope: NearNamedAccountMessageScope
): NearNamedAccountScopeMessage {
  return {
    type: 'network/named-account',
    action: 'status',
    chain: 'near',
    walletId: scope.walletId,
    accountId: scope.accountId
  }
}

export function nearNamedAccountAbandonMessage(
  scope: NearNamedAccountMessageScope
): NearNamedAccountScopeMessage {
  return {
    type: 'network/named-account',
    action: 'abandon',
    chain: 'near',
    walletId: scope.walletId,
    accountId: scope.accountId
  }
}

export function namedAccountCreationView(result: {
  readonly status: string
  readonly nearAccountId?: string
}): NamedAccountPageView {
  if (result.status === 'created') return { type: 'success' }
  if (result.status === 'confirming') return { type: 'confirming' }
  if (result.status === 'pending' && typeof result.nearAccountId === 'string') {
    return { type: 'pending', nearAccountId: result.nearAccountId }
  }
  if (result.status === 'taken' || result.status === 'rejected' || result.status === 'timeout') {
    return { type: 'failure', error: result.status }
  }
  if (
    result.status === 'unavailable' ||
    result.status === 'invalid' ||
    result.status === 'unsupported'
  ) {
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

export async function readRecoverableNamedAccount(): Promise<NamedAccountRecovery | null> {
  try {
    const network = await initializeRuntimeNetwork()
    if (network !== 'mainnet') return null
    const intents = createNearAccountCreationIntentStore({
      async get(key) {
        const stored = await chrome.storage.local.get(key)
        return Object.prototype.hasOwnProperty.call(stored, key) ? stored[key] : undefined
      },
      async set() {
        throw new Error('NEAR named account recovery does not write intents')
      }
    })
    return recoverableNamedAccount(await intents.list())
  } catch {
    return null
  }
}

export async function requestNearNamedAccount(
  message:
    | NearNamedAccountCreateMessage
    | NearNamedAccountCheckMessage
    | NearNamedAccountScopeMessage
): Promise<NearAccountCreationResult> {
  return readNearNamedAccountResult(await request(message))
}

function readNearNamedAccountResult(value: unknown): NearAccountCreationResult {
  if (!isRuntimeReply(value) || !value.ok || !value.result || typeof value.result !== 'object') {
    return { status: 'unavailable' }
  }
  const result = value.result
  if (typeof result !== 'object' || result === null || !('status' in result)) {
    return { status: 'unavailable' }
  }
  const status = result.status
  if (status === 'created' && 'accountId' in result && typeof result.accountId === 'string') {
    return { status: 'created', accountId: result.accountId }
  }
  if (
    (status === 'confirming' || status === 'pending') &&
    'nearAccountId' in result &&
    typeof result.nearAccountId === 'string'
  ) {
    return { status, nearAccountId: result.nearAccountId }
  }
  if (status === 'invalid') return { status: 'unavailable' }
  if (
    status === 'available' ||
    status === 'taken' ||
    status === 'rejected' ||
    status === 'unavailable' ||
    status === 'timeout' ||
    status === 'unsupported' ||
    status === 'idle' ||
    status === 'abandoned'
  ) {
    return { status }
  }
  return { status: 'unavailable' }
}

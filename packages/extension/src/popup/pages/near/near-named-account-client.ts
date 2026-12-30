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
} from '@/background/near/near-named-account'
import { parseNearAccountCreateServerMessage } from '@/infrastructure/chains/near/account-creation'
import type { NearNamedAccountError } from '@/popup/components/near/near-account-ui-model'

export { NEAR_NAME_AVAILABILITY_DEBOUNCE_MS, NEAR_NAMED_ACCOUNT_PATH }

export interface NearNamedAccountMessageScope {
  readonly walletId: string
  readonly accountId: string
}

export interface NearNamedAccountCreateMessage extends NearNamedAccountMessageScope {
  readonly type: 'NEAR_NAMED_ACCOUNT_CREATE'
  readonly nearAccountId: string
}

export interface NearNamedAccountCheckMessage extends NearNamedAccountMessageScope {
  readonly type: 'NEAR_NAMED_ACCOUNT_CHECK'
  readonly nearAccountId: string
}

export interface NearNamedAccountScopeMessage extends NearNamedAccountMessageScope {
  readonly type: 'NEAR_NAMED_ACCOUNT_STATUS' | 'NEAR_NAMED_ACCOUNT_ABANDON'
}

export interface NearImplicitAccountCreateMessage extends NearNamedAccountMessageScope {
  readonly type: 'NEAR_IMPLICIT_ACCOUNT_CREATE'
}

export type NamedAccountPageView =
  | { readonly type: 'success' }
  | { readonly type: 'confirming' }
  | { readonly type: 'pending'; readonly nearAccountId: string }
  | {
      readonly type: 'failure'
      readonly error: NearNamedAccountError
      readonly message?: string
    }
  | { readonly type: 'ignore' }

export function nearNamedAccountCreateMessage(input: {
  readonly walletId: string
  readonly accountId: string
  readonly nearAccountId: string
}): NearNamedAccountCreateMessage {
  return {
    type: 'NEAR_NAMED_ACCOUNT_CREATE',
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
    type: 'NEAR_NAMED_ACCOUNT_CHECK',
    walletId: input.walletId,
    accountId: input.accountId,
    nearAccountId: input.nearAccountId
  }
}

export function nearNamedAccountStatusMessage(
  scope: NearNamedAccountMessageScope
): NearNamedAccountScopeMessage {
  return { type: 'NEAR_NAMED_ACCOUNT_STATUS', walletId: scope.walletId, accountId: scope.accountId }
}

export function nearNamedAccountAbandonMessage(
  scope: NearNamedAccountMessageScope
): NearNamedAccountScopeMessage {
  return {
    type: 'NEAR_NAMED_ACCOUNT_ABANDON',
    walletId: scope.walletId,
    accountId: scope.accountId
  }
}

export interface NearChainOpenPhraseMessage {
  readonly type: 'NEAR_CHAIN_OPEN_PHRASE'
  readonly mnemonic: string
  readonly kind: 'named' | 'implicit'
  readonly accountId: string
}

export interface NearChainOpenAbortMessage {
  readonly type: 'NEAR_CHAIN_OPEN_ABORT'
}

export interface NearNamedMlDsaDeleteMessage extends NearNamedAccountMessageScope {
  readonly type: 'NEAR_NAMED_ML_DSA_DELETE'
}

export function nearChainOpenPhraseMessage(input: {
  readonly mnemonic: string
  readonly kind: 'named' | 'implicit'
  readonly accountId: string
}): NearChainOpenPhraseMessage {
  return {
    type: 'NEAR_CHAIN_OPEN_PHRASE',
    mnemonic: input.mnemonic,
    kind: input.kind,
    accountId: input.accountId
  }
}

export function nearChainOpenAbortMessage(): NearChainOpenAbortMessage {
  return { type: 'NEAR_CHAIN_OPEN_ABORT' }
}

export interface NearChainOpenAccountMessage {
  readonly type: 'NEAR_CHAIN_OPEN_ACCOUNT'
  readonly walletId: string
  readonly derivationIndex: number
  readonly kind: 'named' | 'implicit'
  readonly nearAccountId: string
  readonly wordCount: 12 | 24
}

export function nearChainOpenAccountMessage(input: {
  readonly walletId: string
  readonly derivationIndex: number
  readonly kind: 'named' | 'implicit'
  readonly nearAccountId: string
  readonly wordCount: 12 | 24
}): NearChainOpenAccountMessage {
  return { type: 'NEAR_CHAIN_OPEN_ACCOUNT', ...input }
}

export function nearNamedMlDsaDeleteMessage(
  scope: NearNamedAccountMessageScope
): NearNamedMlDsaDeleteMessage {
  return { type: 'NEAR_NAMED_ML_DSA_DELETE', walletId: scope.walletId, accountId: scope.accountId }
}

export function nearImplicitAccountCreateMessage(
  scope: NearNamedAccountMessageScope
): NearImplicitAccountCreateMessage {
  return {
    type: 'NEAR_IMPLICIT_ACCOUNT_CREATE',
    walletId: scope.walletId,
    accountId: scope.accountId
  }
}

export function namedAccountCreationView(result: {
  readonly status: string
  readonly nearAccountId?: string
  readonly message?: unknown
}): NamedAccountPageView {
  if (result.status === 'created') return { type: 'success' }
  if (result.status === 'confirming') return { type: 'confirming' }
  if (result.status === 'pending' && typeof result.nearAccountId === 'string') {
    return { type: 'pending', nearAccountId: result.nearAccountId }
  }
  if (result.status === 'taken' || result.status === 'rejected' || result.status === 'timeout') {
    return namedAccountFailureView(result.status, result.message)
  }
  if (
    result.status === 'unavailable' ||
    result.status === 'invalid' ||
    result.status === 'unsupported'
  ) {
    return namedAccountFailureView('unavailable', result.message)
  }
  return { type: 'ignore' }
}

function namedAccountFailureView(
  error: NearNamedAccountError,
  message: unknown
): NamedAccountPageView {
  const parsed = parseNearAccountCreateServerMessage(message)
  return parsed ? { type: 'failure', error, message: parsed } : { type: 'failure', error }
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

export async function requestNearNamedAccountNameAvailable(
  nearAccountId: string
): Promise<NearAccountCreationResult> {
  const response = await chrome.runtime.sendMessage({
    type: 'NEAR_NAMED_ACCOUNT_NAME_AVAILABLE',
    nearAccountId
  })
  return readNearNamedAccountResult(response)
}

export function requestNearImplicitAccountCreate(
  scope: NearNamedAccountMessageScope
): Promise<NearAccountCreationResult> {
  return requestNearNamedAccount(nearImplicitAccountCreateMessage(scope))
}

export function requestNearChainOpenPhrase(
  input: Parameters<typeof nearChainOpenPhraseMessage>[0]
): Promise<NearAccountCreationResult> {
  return requestNearNamedAccount(nearChainOpenPhraseMessage(input))
}

export function requestNearChainOpenAbort(): Promise<NearAccountCreationResult> {
  return requestNearNamedAccount(nearChainOpenAbortMessage())
}

export function requestNearChainOpenAccount(
  input: Parameters<typeof nearChainOpenAccountMessage>[0]
): Promise<NearAccountCreationResult> {
  return requestNearNamedAccount(nearChainOpenAccountMessage(input))
}

export function requestNearNamedMlDsaDelete(
  scope: NearNamedAccountMessageScope
): Promise<NearAccountCreationResult> {
  return requestNearNamedAccount(nearNamedMlDsaDeleteMessage(scope))
}

export async function requestNearNamedAccount(
  message:
    | NearNamedAccountCreateMessage
    | NearNamedAccountCheckMessage
    | NearNamedAccountScopeMessage
    | NearImplicitAccountCreateMessage
    | NearChainOpenPhraseMessage
    | NearChainOpenAbortMessage
    | NearChainOpenAccountMessage
    | NearNamedMlDsaDeleteMessage
): Promise<NearAccountCreationResult> {
  const response = await chrome.runtime.sendMessage(message)
  return readNearNamedAccountResult(response)
}

export function readNearNamedAccountResult(value: unknown): NearAccountCreationResult {
  if (typeof value !== 'object' || value === null || !('result' in value)) {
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
  if (status === 'rejected' || status === 'unavailable') {
    const message = parseNearAccountCreateServerMessage('message' in result ? result.message : null)
    return message ? { status, message } : { status }
  }
  if (
    status === 'available' ||
    status === 'taken' ||
    status === 'timeout' ||
    status === 'unsupported' ||
    status === 'idle' ||
    status === 'abandoned'
  ) {
    return { status }
  }
  return { status: 'unavailable' }
}

import {
  parseNearAccountCreateServerMessage,
  type NearAccountCreationResult,
  type NearAccountScope,
  type NearNamedAccountRequest
} from '@/core/chains/near/account-creation'
import {
  recoverableNamedAccount,
  type NamedAccountRecovery
} from '@/core/chains/near/mnemonic-create'
import {
  matchesNearAccountCreationScope,
  readNearAccountCreationIntents
} from '@/infrastructure/persistence/near-account-creation-intent-reader'
import { initializeRuntimeNetwork } from '@/infrastructure/chains/runtime-network'

export interface NearNamedAccountCreateMessage extends NearAccountScope {
  readonly type: 'NEAR_NAMED_ACCOUNT_CREATE'
  readonly nearAccountId: string
}

export interface NearNamedAccountCheckMessage extends NearAccountScope {
  readonly type: 'NEAR_NAMED_ACCOUNT_CHECK'
  readonly nearAccountId: string
}

export interface NearNamedAccountScopeMessage extends NearAccountScope {
  readonly type: 'NEAR_NAMED_ACCOUNT_STATUS' | 'NEAR_NAMED_ACCOUNT_ABANDON'
}

export interface NearImplicitAccountCreateMessage extends NearAccountScope {
  readonly type: 'NEAR_IMPLICIT_ACCOUNT_CREATE'
}

export function nearNamedAccountCreateMessage(
  input: NearNamedAccountRequest
): NearNamedAccountCreateMessage {
  return {
    type: 'NEAR_NAMED_ACCOUNT_CREATE',
    walletId: input.walletId,
    accountId: input.accountId,
    nearAccountId: input.nearAccountId
  }
}

export function nearNamedAccountCheckMessage(
  input: NearNamedAccountRequest
): NearNamedAccountCheckMessage {
  return {
    type: 'NEAR_NAMED_ACCOUNT_CHECK',
    walletId: input.walletId,
    accountId: input.accountId,
    nearAccountId: input.nearAccountId
  }
}

export function nearNamedAccountStatusMessage(
  scope: NearAccountScope
): NearNamedAccountScopeMessage {
  return { type: 'NEAR_NAMED_ACCOUNT_STATUS', walletId: scope.walletId, accountId: scope.accountId }
}

export function nearNamedAccountAbandonMessage(
  scope: NearAccountScope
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

export interface NearNamedMlDsaDeleteMessage extends NearAccountScope {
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

export function nearNamedMlDsaDeleteMessage(scope: NearAccountScope): NearNamedMlDsaDeleteMessage {
  return { type: 'NEAR_NAMED_ML_DSA_DELETE', walletId: scope.walletId, accountId: scope.accountId }
}

export function nearImplicitAccountCreateMessage(
  scope: NearAccountScope
): NearImplicitAccountCreateMessage {
  return {
    type: 'NEAR_IMPLICIT_ACCOUNT_CREATE',
    walletId: scope.walletId,
    accountId: scope.accountId
  }
}

export async function readRecoverableNamedAccount(
  scope?: NearAccountScope
): Promise<NamedAccountRecovery | null> {
  try {
    const network = await initializeRuntimeNetwork()
    if (network !== 'mainnet') return null
    const intents = await readNearAccountCreationIntents({
      async get(key) {
        const stored = await chrome.storage.local.get(key)
        return Object.prototype.hasOwnProperty.call(stored, key) ? stored[key] : undefined
      }
    })
    return recoverableNamedAccount(
      scope ? intents.filter(intent => matchesNearAccountCreationScope(intent, scope)) : intents
    )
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
  scope: NearAccountScope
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
  scope: NearAccountScope
): Promise<NearAccountCreationResult> {
  return requestNearNamedAccount(nearNamedMlDsaDeleteMessage(scope))
}

export function requestNearNamedAccountCheck(
  input: NearNamedAccountRequest
): Promise<NearAccountCreationResult> {
  return requestNearNamedAccount(nearNamedAccountCheckMessage(input))
}

export function requestNearNamedAccountCreate(
  input: NearNamedAccountRequest
): Promise<NearAccountCreationResult> {
  return requestNearNamedAccount(nearNamedAccountCreateMessage(input))
}

export function requestNearNamedAccountStatus(
  input: NearAccountScope
): Promise<NearAccountCreationResult> {
  return requestNearNamedAccount(nearNamedAccountStatusMessage(input))
}

export function requestNearNamedAccountAbandon(
  input: NearAccountScope
): Promise<NearAccountCreationResult> {
  return requestNearNamedAccount(nearNamedAccountAbandonMessage(input))
}

async function requestNearNamedAccount(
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

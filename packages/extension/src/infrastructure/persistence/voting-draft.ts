import type {
  AccountContextInvalidation,
  WalletAccountContext
} from '@/core/accounts/account-context'
import { getZcashChainId } from '@/core/chains/registry/product-chain-definitions'
import { parseKeyringSessionDescriptor } from '@/core/keyring/protocol/session'
import { isAccountChainEnabled } from '@/core/wallet/account-network-selection'
import { CREDENTIAL_SESSION_DESCRIPTOR_KEY } from '@/core/wallet/credential-session-state'
import type { VotingProposal } from '@/core/worker/types'
import { isRuntimeRecord } from '@/lib/runtime-message-security'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network-mode'
import type { VotingChoices } from '@/core/zcash/voting'
import { readWalletMetadata } from '@/lib/wallet-metadata-storage'
import {
  resolvePersistedNetworkMode,
  SETTINGS_STORAGE_KEY
} from '@/infrastructure/persistence/wallet-settings-storage'

interface VotingDraftScope extends WalletAccountContext {
  roundId: string
}

const DRAFTS = 'zcash_voting_drafts'

export type VotingRecord = { kind: 'draft' | 'saved'; choices: VotingChoices } | { kind: 'used' }

function matchesAccount(value: Record<string, unknown>, scope: WalletAccountContext) {
  return value.walletId === scope.walletId && value.accountId === scope.accountId
}

function sessionEpoch(value: unknown, walletId: string) {
  try {
    const descriptor = parseKeyringSessionDescriptor(value)
    if (Date.now() >= (descriptor.expiresAt ?? Infinity)) return null
    return descriptor.unlockedCredentials.some(item => item.keyDomainId === walletId)
      ? descriptor.globalUnlockEpoch
      : null
  } catch {
    return null
  }
}

async function activeAccount() {
  const [metadata, settings] = await Promise.all([
    readWalletMetadata(),
    chrome.storage.local.get(SETTINGS_STORAGE_KEY)
  ])
  const state = metadata?.state
  if (
    !state?.currentWalletId ||
    !state.currentAccountId ||
    state.currentNetwork !== DEFAULT_NETWORK ||
    resolvePersistedNetworkMode(settings[SETTINGS_STORAGE_KEY], DEFAULT_NETWORK) !== DEFAULT_NETWORK
  )
    return null
  const wallet = state.wallets.find(item => item.id === state.currentWalletId)
  const account = wallet?.accounts.find(item => item.id === state.currentAccountId)
  if (
    !account ||
    !isAccountChainEnabled(account, DEFAULT_NETWORK, 'zcash', getZcashChainId(DEFAULT_NETWORK))
  )
    return null
  return { network: DEFAULT_NETWORK, walletId: state.currentWalletId, accountId: account.id }
}

function validChoices(
  proposals: readonly VotingProposal[],
  value: unknown,
  saved: boolean
): VotingChoices {
  if (!isRuntimeRecord(value)) return {}
  const choices: Record<number, number | 'skip'> = {}
  const seen = new Set<number>()
  for (const { proposalId, options } of proposals) {
    if (seen.has(proposalId)) return {}
    seen.add(proposalId)
    const choice = value[proposalId]
    if (
      (saved && choice === 'skip') ||
      (typeof choice === 'number' &&
        Number.isSafeInteger(choice) &&
        choice >= 0 &&
        choice < options.length)
    )
      choices[proposalId] = choice
  }
  return choices
}

function votingSessionEpoch(walletId: string) {
  return chrome.storage.session
    .get(CREDENTIAL_SESSION_DESCRIPTOR_KEY)
    .then(data => sessionEpoch(data[CREDENTIAL_SESSION_DESCRIPTOR_KEY], walletId))
    .catch(() => null)
}

export async function activeVotingEpoch(scope: VotingDraftScope) {
  const active = await activeAccount()
  if (!active || !matchesAccount(active, scope)) return null
  return votingSessionEpoch(scope.walletId)
}

async function accessDraft(
  { walletId, accountId, roundId }: VotingDraftScope,
  proposals: readonly VotingProposal[],
  update?: VotingRecord | null,
  expectedEpoch?: string
): Promise<VotingRecord | null> {
  const roster = JSON.stringify(proposals)
  const key = JSON.stringify(roundId)
  const initial = expectedEpoch ?? votingSessionEpoch(walletId)
  return navigator.locks.request(DRAFTS, async (): Promise<VotingRecord | null> => {
    const epoch = await initial
    if (!epoch) return null
    const active = await activeAccount()
    if (active?.walletId !== walletId || active.accountId !== accountId) return null
    const data = await chrome.storage.session.get([DRAFTS, CREDENTIAL_SESSION_DESCRIPTOR_KEY])
    if (sessionEpoch(data[CREDENTIAL_SESSION_DESCRIPTOR_KEY], walletId) !== epoch) return null
    const saved: unknown = data[DRAFTS]
    const rounds =
      isRuntimeRecord(saved) &&
      saved.epoch === epoch &&
      saved.network === active.network &&
      matchesAccount(saved, active) &&
      isRuntimeRecord(saved.rounds)
        ? saved.rounds
        : {}
    const draft = rounds[key]
    if (update === undefined) {
      if (!isRuntimeRecord(draft)) return null
      if (draft.kind === 'used') return { kind: 'used' }
      if (draft.roster !== roster || (draft.kind !== 'draft' && draft.kind !== 'saved')) return null
      const choices = validChoices(proposals, draft.choices, draft.kind === 'saved')
      if (draft.kind === 'saved' && Object.keys(choices).length !== proposals.length) return null
      return { kind: draft.kind, choices }
    }
    if (
      update?.kind === 'draft' &&
      isRuntimeRecord(draft) &&
      (draft.kind === 'saved' || draft.kind === 'used')
    )
      return null
    if (update) rounds[key] = update.kind === 'used' ? update : { roster, ...update }
    else if (draft === undefined) return null
    else delete rounds[key]
    if (Object.keys(rounds).length) {
      await chrome.storage.session.set({ [DRAFTS]: { ...active, epoch, rounds } })
    } else {
      await chrome.storage.session.remove(DRAFTS)
    }
    return null
  })
}

export async function readVotingRecord(
  scope: VotingDraftScope,
  proposals: readonly VotingProposal[] = [],
  epoch?: string
): Promise<VotingRecord | null> {
  return accessDraft(scope, proposals, undefined, epoch).catch(() => null)
}

export async function saveVotingRecord(
  scope: VotingDraftScope,
  proposals: readonly VotingProposal[],
  record: VotingRecord,
  epoch: string
): Promise<void> {
  if (!epoch) return
  const update =
    record.kind === 'used'
      ? record
      : { ...record, choices: validChoices(proposals, record.choices, record.kind === 'saved') }
  await accessDraft(scope, proposals, update, epoch)
}

export async function clearVotingDraft(scope: VotingDraftScope): Promise<void> {
  await accessDraft(scope, [], null)
}

export async function invalidateVotingDrafts(request?: AccountContextInvalidation): Promise<void> {
  await navigator.locks.request(DRAFTS, async () => {
    const data = await chrome.storage.session.get([DRAFTS, CREDENTIAL_SESSION_DESCRIPTOR_KEY])
    const saved: unknown = data[DRAFTS]
    if (saved === undefined) return
    if (!isRuntimeRecord(saved) || typeof saved.walletId !== 'string') {
      return chrome.storage.session.remove(DRAFTS)
    }
    if (request) {
      if (matchesAccount(saved, request.scope) !== (request.mode === 'scope')) return
    } else {
      const epoch = sessionEpoch(data[CREDENTIAL_SESSION_DESCRIPTOR_KEY], saved.walletId)
      const active = epoch && epoch === saved.epoch ? await activeAccount().catch(() => null) : null
      if (active && active.network === saved.network && matchesAccount(saved, active)) return
    }
    await chrome.storage.session.remove(DRAFTS)
  })
}

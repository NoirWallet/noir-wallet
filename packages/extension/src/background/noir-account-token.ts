import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import type { StorageV2ReadRepository } from '@/ports/repositories'
import type { Network } from '@/types'
import { AccountTokenClient } from '@/popup/pages/gas-station/api/account-token'
import { credentialSession } from './credential-session'
import { signGasStationIdentity, resolvePrimaryGasStationSigner } from './gas-station-signer'

const STORAGE_KEY = 'noir_account_token_session'
const TOKEN_LIFETIME_MS = 24 * 60 * 60_000
const REFRESH_MARGIN_MS = 60 * 60_000
const client = new AccountTokenClient()
interface TokenRecord {
  walletId: string
  accountId: string
  network: Network
  unlockEpoch: string
  value: string
  expiresAt: number
}
let pending: { scope: string; promise: Promise<string> } | null = null
let invalidation = 0

function validRecord(value: unknown): value is TokenRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Partial<TokenRecord>
  return (
    typeof record.walletId === 'string' &&
    typeof record.accountId === 'string' &&
    (record.network === 'mainnet' || record.network === 'testnet') &&
    typeof record.unlockEpoch === 'string' &&
    typeof record.value === 'string' &&
    /^[0-9a-fA-F]{64}$/.test(record.value) &&
    typeof record.expiresAt === 'number' &&
    Number.isSafeInteger(record.expiresAt)
  )
}

export async function getNoirAccountToken(_walletId: string, network: Network): Promise<string> {
  const primary = await resolvePrimaryGasStationSigner(network)
  const walletId = primary.keyDomainId
  const binding = await credentialSession.getCredentialBinding(walletId)
  const generation = invalidation
  const scope = JSON.stringify([walletId, primary.accountId, network, binding.globalUnlockEpoch])
  const stored = (await chrome.storage.session.get(STORAGE_KEY))[STORAGE_KEY]
  if (
    generation === invalidation &&
    validRecord(stored) &&
    stored.walletId === walletId &&
    stored.accountId === primary.accountId &&
    stored.network === network &&
    stored.unlockEpoch === binding.globalUnlockEpoch &&
    stored.expiresAt > Date.now() + REFRESH_MARGIN_MS
  ) {
    return stored.value
  }
  if (generation !== invalidation) throw new Error('Wallet session changed during account sign-in')
  if (pending?.scope === scope) return pending.promise
  const task = (async () => {
    const time = Date.now()
    const proof = await signGasStationIdentity({
      walletId,
      network,
      globalUnlockEpoch: binding.globalUnlockEpoch,
      intent: { kind: 'login', time }
    })
    const token = await client.login({ ...proof, time })
    const current = await credentialSession.getCredentialBinding(walletId)
    const latestPrimary = await resolvePrimaryGasStationSigner(network)
    if (
      current.globalUnlockEpoch !== binding.globalUnlockEpoch ||
      latestPrimary.keyDomainId !== walletId ||
      latestPrimary.accountId !== primary.accountId ||
      generation !== invalidation
    ) {
      throw new Error('Wallet session changed during account sign-in')
    }
    await chrome.storage.session.set({
      [STORAGE_KEY]: {
        walletId,
        accountId: primary.accountId,
        network,
        unlockEpoch: binding.globalUnlockEpoch,
        value: token,
        expiresAt: Date.now() + TOKEN_LIFETIME_MS
      } satisfies TokenRecord
    })
    if (generation !== invalidation) {
      await chrome.storage.session.remove(STORAGE_KEY)
      throw new Error('Wallet session changed during account sign-in')
    }
    return token
  })()
  pending = { scope, promise: task }
  try {
    return await task
  } finally {
    if (pending?.promise === task) pending = null
  }
}

export async function clearNoirAccountToken(): Promise<void> {
  invalidation++
  pending = null
  await chrome.storage.session.remove(STORAGE_KEY)
}

interface AccountTokenRequestDependencies {
  network: Network
  repository: Pick<StorageV2ReadRepository, 'getActivePointer' | 'getSnapshot'>
  readActiveScope: () => Promise<{
    network: Network
    keyDomainId: string
    accountId: string
  } | null>
  isUnavailable: () => boolean
}

export function handleNoirAccountTokenMessage(
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: { result: string } | { error: string }) => void,
  dependencies: AccountTokenRequestDependencies
): void {
  const { network, repository, readActiveScope, isUnavailable } = dependencies
  if (
    getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page' ||
    isUnavailable() ||
    typeof message.walletId !== 'string' ||
    !message.walletId
  ) {
    sendResponse({ error: 'Account sign-in unavailable' })
    return
  }
  void readActiveScope()
    .then(async active => {
      if (!active || active.network !== network || active.keyDomainId !== message.walletId) {
        throw new Error('Active wallet changed')
      }
      const snapshot = await readActiveStorageV2Snapshot(repository)
      if (
        !snapshot?.manifest.activeAccount ||
        snapshot.manifest.activeAccount.keyDomainId !== active.keyDomainId ||
        snapshot.manifest.activeAccount.accountId !== active.accountId
      ) {
        throw new Error('Active wallet changed')
      }
      await resolvePrimaryGasStationSigner(network, repository)
      const result = await getNoirAccountToken(active.keyDomainId, network)
      const latest = await readActiveScope()
      if (
        isUnavailable() ||
        latest?.network !== active.network ||
        latest?.keyDomainId !== active.keyDomainId ||
        latest?.accountId !== active.accountId
      ) {
        throw new Error('Active wallet changed during sign-in')
      }
      return result
    })
    .then(result => sendResponse({ result }))
    .catch(() => sendResponse({ error: 'Account sign-in unavailable' }))
}

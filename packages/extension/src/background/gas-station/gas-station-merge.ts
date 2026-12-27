import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import { shareInFlight } from '@/lib/async-utils'
import {
  hasMergeableGasStationBalance,
  isGasStationMergeSourceWallet
} from '@/lib/gas-station-merge-eligibility'
import type { StorageV2ReadRepository } from '@/ports/repositories'
import type { Network } from '@/types'
import type { GasStationBalance } from '@/core/gas-station/catalog-types'
import {
  GasStationApi,
  type MergePartyProof,
  type MergeRecord
} from '@/services/gas-station/api/endpoints'
import { NoirApiError } from '@/services/api/noir-api-client'
import { credentialSession } from '../wallet/credential-session'
import {
  resolveGasStationPrimaryAccountFromSnapshot,
  resolveGasStationWalletAddress,
  signGasStationIdentity,
  signGasStationWalletIdentity
} from './gas-station-signer'
import {
  clearNoirSourceAccountToken,
  getNoirAccountToken,
  getNoirSourceAccountToken
} from '../wallet/noir-account-token'

type Scope = { network: Network; keyDomainId: string; accountId: string }

interface Dependencies {
  network: Network
  repository: Pick<StorageV2ReadRepository, 'getActivePointer' | 'getSnapshot'>
  readActiveScope: () => Promise<Scope | null>
  isUnavailable: () => boolean
}

const MERGE_POLL_MS = 1_000
const MERGE_POLL_LIMIT = 20

function mainApi(network: Network): GasStationApi {
  return new GasStationApi({
    tokenProvider: () => getNoirAccountToken('', network)
  })
}

function sourceApi(scope: Scope): GasStationApi {
  return new GasStationApi({
    tokenProvider: () =>
      getNoirSourceAccountToken(scope.keyDomainId, scope.accountId, scope.network)
  })
}

function proofFields(proof: {
  family: 'zec' | 'evm' | 'near' | 'solana'
  address: string
  signature: string
  public_key?: string
  nonce?: string
}): MergePartyProof {
  return {
    family: proof.family,
    address:
      proof.family === 'solana'
        ? proof.address
        : proof.family === 'zec'
          ? proof.address.toLowerCase()
          : proof.address,
    signature: proof.signature,
    ...(proof.family === 'near' && proof.public_key && proof.nonce
      ? { public_key: proof.public_key, nonce: proof.nonce }
      : {})
  }
}

async function readMergeScope(
  message: Record<string, unknown>,
  dependencies: Dependencies
): Promise<{
  scope: Scope
  mainWalletId: string
  mainAccountId: string
  unlockEpoch: string
  mainUnlockEpoch: string
}> {
  if (typeof message.walletId !== 'string' || !message.walletId) {
    throw new Error('Gas Station merge unavailable')
  }
  if (typeof message.mainWalletId !== 'string' || !message.mainWalletId) {
    throw new Error('Gas Station merge unavailable')
  }
  const scope = await dependencies.readActiveScope()
  if (!scope || scope.network !== dependencies.network || scope.keyDomainId !== message.walletId) {
    throw new Error('Active wallet changed')
  }
  const snapshot = await readActiveStorageV2Snapshot(dependencies.repository)
  if (
    !snapshot?.manifest.activeAccount ||
    snapshot.manifest.activeAccount.keyDomainId !== scope.keyDomainId ||
    snapshot.manifest.activeAccount.accountId !== scope.accountId
  ) {
    throw new Error('Active wallet changed')
  }
  const primary = resolveGasStationPrimaryAccountFromSnapshot(snapshot, scope.network)
  const mainWalletId = primary.keyDomainId
  if (mainWalletId !== message.mainWalletId) {
    throw new Error('Gas Station merge unavailable')
  }
  const wallet = snapshot.keyDomains.find(item => item.id === scope.keyDomainId)
  if (
    !isGasStationMergeSourceWallet({
      mainWalletId,
      walletId: scope.keyDomainId,
      walletSource: wallet?.source
    })
  ) {
    throw new Error('Gas Station merge unavailable')
  }
  const unlockEpoch = (await credentialSession.getCredentialBinding(scope.keyDomainId))
    .globalUnlockEpoch
  const mainUnlockEpoch = (await credentialSession.getCredentialBinding(primary.keyDomainId))
    .globalUnlockEpoch
  return {
    scope,
    mainWalletId,
    mainAccountId: primary.accountId,
    unlockEpoch,
    mainUnlockEpoch
  }
}

async function assertMergeScope(
  expected: Awaited<ReturnType<typeof readMergeScope>>,
  dependencies: Dependencies
): Promise<void> {
  const latest = await readMergeScope(
    { walletId: expected.scope.keyDomainId, mainWalletId: expected.mainWalletId },
    dependencies
  )
  if (
    dependencies.isUnavailable() ||
    latest.scope.accountId !== expected.scope.accountId ||
    latest.mainAccountId !== expected.mainAccountId ||
    latest.unlockEpoch !== expected.unlockEpoch ||
    latest.mainUnlockEpoch !== expected.mainUnlockEpoch
  ) {
    throw new Error('Active account changed during Gas Station merge')
  }
}

async function sourceBoundToMain(
  family: string,
  address: string,
  network: Network
): Promise<boolean> {
  const bindings = await mainApi(network).bindings([`${family}:${address}`])
  return bindings.items.some(
    item =>
      item.bound &&
      item.chain_family === family &&
      (family === 'solana' ? item.address === address : item.address === address.toLowerCase())
  )
}

async function readSourceBalance(scope: Scope): Promise<GasStationBalance> {
  try {
    return await sourceApi(scope).balance()
  } catch (error) {
    if (!(error instanceof NoirApiError) || error.status !== 401) throw error
    await clearNoirSourceAccountToken(scope.keyDomainId, scope.accountId, scope.network)
    return sourceApi(scope).balance()
  }
}

async function inspectSourceBalance(
  message: Record<string, unknown>,
  dependencies: Dependencies
): Promise<{ mergeable: false } | { mergeable: true; balance: GasStationBalance }> {
  const expected = await readMergeScope(message, dependencies)
  const source = await resolveGasStationWalletAddress({
    walletId: expected.scope.keyDomainId,
    accountId: expected.scope.accountId,
    network: expected.scope.network
  })
  if (await sourceBoundToMain(source.family, source.address, expected.scope.network)) {
    return { mergeable: false }
  }
  await assertMergeScope(expected, dependencies)
  const balance = await readSourceBalance(expected.scope)
  await assertMergeScope(expected, dependencies)
  if (!hasMergeableGasStationBalance(balance.balance)) return { mergeable: false }
  return { mergeable: true, balance }
}

async function waitForMerge(api: GasStationApi, id: string): Promise<MergeRecord> {
  let latest = await api.merge(id)
  for (let attempt = 0; attempt < MERGE_POLL_LIMIT; attempt++) {
    if (latest.status === 'DONE' || latest.status === 'REJECTED') return latest
    await new Promise(resolve => setTimeout(resolve, MERGE_POLL_MS))
    latest = await api.merge(id)
  }
  return latest
}

async function submitMerge(
  message: Record<string, unknown>,
  dependencies: Dependencies
): Promise<MergeRecord> {
  const expected = await readMergeScope(message, dependencies)
  const source = await resolveGasStationWalletAddress({
    walletId: expected.scope.keyDomainId,
    accountId: expected.scope.accountId,
    network: expected.scope.network
  })
  const target = await resolveGasStationWalletAddress({
    walletId: expected.mainWalletId,
    accountId: expected.mainAccountId,
    network: expected.scope.network
  })
  if (await sourceBoundToMain(source.family, source.address, expected.scope.network)) {
    throw new Error('Gas Station merge unavailable')
  }
  const sourceBalance = await readSourceBalance(expected.scope)
  if (!hasMergeableGasStationBalance(sourceBalance.balance)) {
    throw new Error('Gas Station merge unavailable')
  }
  await assertMergeScope(expected, dependencies)
  const time = Date.now()
  const idempotency_key =
    typeof message.idempotency_key === 'string' &&
    /^[a-zA-Z0-9_-]{1,64}$/.test(message.idempotency_key)
      ? message.idempotency_key
      : crypto.randomUUID()
  const intent = {
    kind: 'merge' as const,
    time,
    idempotency_key,
    from: [{ family: source.family, address: source.address }],
    to: { family: target.family, address: target.address }
  }
  const targetProof = await signGasStationIdentity({
    walletId: expected.mainWalletId,
    network: expected.scope.network,
    globalUnlockEpoch: expected.mainUnlockEpoch,
    intent
  })
  const sourceProof = await signGasStationWalletIdentity({
    walletId: expected.scope.keyDomainId,
    accountId: expected.scope.accountId,
    network: expected.scope.network,
    globalUnlockEpoch: expected.unlockEpoch,
    intent
  })
  await assertMergeScope(expected, dependencies)
  const api = mainApi(expected.scope.network)
  const created = await api.createMerge({
    idempotency_key,
    time,
    target: proofFields(targetProof),
    sources: [proofFields(sourceProof)]
  })
  return waitForMerge(api, created.id)
}

function respondError(
  sendResponse: (response: { error: string; code?: string | number | null }) => void,
  error: unknown
): void {
  sendResponse({
    error: error instanceof Error ? error.message : 'Gas Station merge unavailable',
    ...(error instanceof NoirApiError ? { code: error.code } : {})
  })
}

export function handleGasStationSourceBalance(
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  sendResponse: (
    response:
      | { result: { mergeable: false } | { mergeable: true; balance: GasStationBalance } }
      | { error: string }
  ) => void,
  dependencies: Dependencies
): void {
  if (
    getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page' ||
    dependencies.isUnavailable()
  ) {
    sendResponse({ error: 'Gas Station merge unavailable' })
    return
  }
  const key = JSON.stringify([
    'source-balance',
    message.walletId,
    message.mainWalletId,
    dependencies.network
  ])
  void shareInFlight(key, () => inspectSourceBalance(message, dependencies))
    .then(result => sendResponse({ result }))
    .catch(() => sendResponse({ error: 'Gas Station merge unavailable' }))
}

export function handleGasStationMerge(
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  sendResponse: (
    response: { result: MergeRecord } | { error: string; code?: string | number | null }
  ) => void,
  dependencies: Dependencies
): void {
  if (
    getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page' ||
    (sender.frameId !== undefined && sender.frameId !== 0) ||
    dependencies.isUnavailable()
  ) {
    sendResponse({ error: 'Gas Station merge unavailable' })
    return
  }
  const key = JSON.stringify([
    'merge',
    message.walletId,
    message.mainWalletId,
    dependencies.network
  ])
  void shareInFlight(key, () => submitMerge(message, dependencies))
    .then(result => sendResponse({ result }))
    .catch(error => respondError(sendResponse, error))
}

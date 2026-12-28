import { sha256 } from '@noble/hashes/sha256'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { parseKeyDomainId } from '@/core/keyring/domain'
import {
  getEvmNetworkConfigs,
  getNearNetworkConfig,
  getSolanaNetworkConfig
} from '@/config/networks'
import { supportsEvmPrivateExecution } from '@/core/chains/evm'
import { supportsNearPrivateExecution } from '@/core/chains/near/execution-capability'
import { parseEvmAccountBinding } from '@/infrastructure/chains/evm/evm-account'
import { SolanaMultichainSigningClient } from '@/infrastructure/keyring/multichain/solana-signing-client'
import { IndexedDbStorageV2Repository } from '@/infrastructure/persistence/repositories'
import { bytesToHex } from '@/lib/bytes'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import { resolveGasStationPrimaryAccountFromSnapshot } from './gas-station-signer-model'
import type { StorageV2ReadRepository } from '@/ports/repositories'
import type { FundingSource, Network } from '@/types'
import { resolveZcashOneClickViewer } from './one-click-status-signing'
import {
  GasStationApi,
  type ChainFamily,
  type CreateWithdrawalRequest,
  type Submission
} from '@/popup/pages/gas-station/api/endpoints'
import { NoirApiError } from '@/services/noir-api-client'
import { getNoirAccountToken } from './noir-account-token'
import { credentialSession } from './credential-session'
import { backgroundSwapTokenCatalog } from './swap-token-catalog'
import {
  findGasStationWithdrawCatalogToken,
  resolveGasStationWithdrawFamily
} from '@/popup/pages/gas-station/withdraw-modal/assets'
import {
  isGasStationWithdrawRecipient,
  normalizeGasStationWithdrawRecipient
} from '@/lib/gas-station-withdrawal-recipient'
import {
  deriveEvmGasStationPrivateAddress,
  deriveNearGasStationPrivateAddress,
  gasStationSignerFields,
  signEvmGasStationMessage,
  resolveGasStationWalletAddress,
  resolvePrimaryGasStationSigner,
  signGasStationIdentity,
  signGasStationWalletIdentity,
  signNearGasStationMessage,
  supportsGasStationSigning
} from './gas-station-signer'

const scopedApis = new Map<string, GasStationApi>()

function scopedGasStationApi(scope: Scope): GasStationApi {
  const key = `${scope.network}:${scope.keyDomainId}`
  const existing = scopedApis.get(key)
  if (existing) return existing
  const api = new GasStationApi({
    tokenProvider: () => getNoirAccountToken(scope.keyDomainId, scope.network)
  })
  scopedApis.set(key, api)
  return api
}

type StablecoinIntent = {
  chain: string
  token: 'USDC' | 'USDT'
  recipient: string
  amount: string
}
type AssetIntent = {
  asset_id: string
  recipient: string
  amount: string
}
type Intent = StablecoinIntent | AssetIntent

function isAssetIntent(intent: Intent): intent is AssetIntent {
  return 'asset_id' in intent
}
type Scope = { network: Network; keyDomainId: string; accountId: string }
interface Dependencies {
  network: Network
  repository: Pick<StorageV2ReadRepository, 'getActivePointer' | 'getSnapshot'>
  readActiveScope: () => Promise<Scope | null>
  readLocalAddresses: (accountId: string, family: string) => Promise<string[]>
  isUnavailable: () => boolean
}
interface Pending {
  intent: Intent
  scope: Scope
  unlockEpoch: string
  documentId: string
  expiresAt: number
  signed?: CreateWithdrawalRequest
}
const pending = new Map<string, Pending>()
const completed = new Map<string, { documentId: string; result: Submission; expiresAt: number }>()
const inFlight = new Map<string, Promise<Submission>>()
let submittingId: string | null = null
const RECOVERY_KEY = 'gas_station_withdrawal_recovery_v1'
const RECOVERY_MS = 24 * 60 * 60_000
const ZEC_SIGNATURE = /^[a-zA-Z0-9+/]{86}==$/
const ZEC_SIGNER_ADDRESS = /^[0-9a-fA-F]{66}$/
const EVM_SIGNATURE = /^(?:0x)?[0-9a-fA-F]{130}$/
const NEAR_SIGNATURE = /^[A-Za-z0-9+/]{86}==$/
const NEAR_PUBLIC_KEY = /^ed25519:[1-9A-HJ-NP-Za-km-z]{43,44}$/
const NEAR_NONCE = /^[A-Za-z0-9+/]{43}=$/
const SOLANA_SIGNATURE = /^[1-9A-HJ-NP-Za-km-z]{64,88}$/
const SOLANA_SIGNER_ADDRESS = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/
interface Recovery {
  id: string
  scope: Scope
  unlockEpoch: string
  intent: Intent
  signed: CreateWithdrawalRequest
  expiresAt: number
  result?: Submission
}
function isSignedWithdrawal(
  signed: CreateWithdrawalRequest | undefined
): signed is CreateWithdrawalRequest {
  if (!signed || typeof signed.signature !== 'string') return false
  const hasFamily = signed.signer_family !== undefined
  const hasAddress = signed.signer_address !== undefined
  if (hasFamily !== hasAddress) return false
  // Older in-session ZEC withdrawals omitted signer fields and used the base wallet.
  if (!hasFamily) return ZEC_SIGNATURE.test(signed.signature)
  if (
    signed.signer_family === 'zec' &&
    typeof signed.signer_address === 'string' &&
    ZEC_SIGNER_ADDRESS.test(signed.signer_address) &&
    ZEC_SIGNATURE.test(signed.signature)
  ) {
    return true
  }
  if (
    signed.signer_family === 'evm' &&
    typeof signed.signer_address === 'string' &&
    /^0x[0-9a-f]{40}$/.test(signed.signer_address) &&
    EVM_SIGNATURE.test(signed.signature)
  ) {
    return true
  }
  if (
    signed.signer_family === 'near' &&
    typeof signed.signer_address === 'string' &&
    /^[a-z0-9_.-]{2,64}$/.test(signed.signer_address) &&
    NEAR_SIGNATURE.test(signed.signature) &&
    typeof signed.public_key === 'string' &&
    NEAR_PUBLIC_KEY.test(signed.public_key) &&
    typeof signed.nonce === 'string' &&
    NEAR_NONCE.test(signed.nonce)
  ) {
    return true
  }
  return (
    signed.signer_family === 'solana' &&
    typeof signed.signer_address === 'string' &&
    SOLANA_SIGNER_ADDRESS.test(signed.signer_address) &&
    SOLANA_SIGNATURE.test(signed.signature)
  )
}
function isRecovery(value: unknown): value is Recovery {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Partial<Recovery>
  try {
    if (
      typeof record.id !== 'string' ||
      !record.scope ||
      (record.scope.network !== 'mainnet' && record.scope.network !== 'testnet') ||
      typeof record.scope.keyDomainId !== 'string' ||
      typeof record.scope.accountId !== 'string' ||
      typeof record.unlockEpoch !== 'string' ||
      !record.signed ||
      typeof record.signed.idempotency_key !== 'string' ||
      !/^[a-zA-Z0-9_-]{1,64}$/.test(record.signed.idempotency_key) ||
      !Number.isSafeInteger(record.signed.time) ||
      !isSignedWithdrawal(record.signed) ||
      typeof record.expiresAt !== 'number' ||
      !Number.isSafeInteger(record.expiresAt) ||
      (record.result !== undefined &&
        (typeof record.result.id !== 'string' || typeof record.result.status !== 'string'))
    )
      return false
    const intent = parseIntent(record.intent)
    return Object.entries(intent).every(
      ([key, value]) => record.signed?.[key as keyof CreateWithdrawalRequest] === value
    )
  } catch {
    return false
  }
}
async function readRecovery(): Promise<Recovery | null> {
  const value: unknown = (await chrome.storage.session.get(RECOVERY_KEY))[RECOVERY_KEY]
  return isRecovery(value) ? value : null
}
const USD = /^-?(?:0|[1-9]\d*)(?:\.\d{1,6})?$/
function units(value: string): bigint {
  if (value.length > 80 || !USD.test(value)) throw new Error('Invalid withdrawal amount')
  const [whole, fraction = ''] = value.split('.')
  const negative = whole.startsWith('-')
  const magnitude =
    BigInt(negative ? whole.slice(1) : whole) * 1_000_000n +
    BigInt((fraction + '000000').slice(0, 6))
  return negative ? -magnitude : magnitude
}
function parseAmount(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^(?:0|[1-9]\d{0,72})(?:\.\d{1,6})?$/.test(value) ||
    units(value) <= 0n
  )
    throw new Error('Invalid withdrawal intent')
  return value
}

function parseIntent(input: unknown): Intent {
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw new Error('Invalid withdrawal intent')
  const fields = input as Record<string, unknown>
  if (typeof fields.asset_id === 'string') {
    if (fields.chain !== undefined || fields.token !== undefined)
      throw new Error('Invalid withdrawal intent')
    if (
      !fields.asset_id ||
      fields.asset_id.length > 512 ||
      /[\s,]/.test(fields.asset_id) ||
      typeof fields.recipient !== 'string' ||
      !fields.recipient ||
      fields.recipient.length > 128 ||
      /[\s,]/.test(fields.recipient)
    )
      throw new Error('Invalid withdrawal intent')
    return {
      asset_id: fields.asset_id,
      recipient: fields.recipient,
      amount: parseAmount(fields.amount)
    }
  }
  if (
    typeof fields.chain !== 'string' ||
    !/^(eth|bnb|base|arb|op|pol|sol|near)$/.test(fields.chain) ||
    (fields.token !== 'USDC' && fields.token !== 'USDT') ||
    typeof fields.recipient !== 'string'
  )
    throw new Error('Invalid withdrawal intent')
  const family = fields.chain === 'sol' ? 'solana' : fields.chain === 'near' ? 'near' : 'evm'
  if (!isGasStationWithdrawRecipient(family, fields.recipient))
    throw new Error('Invalid withdrawal recipient')
  return {
    chain: fields.chain,
    token: fields.token,
    recipient: normalizeGasStationWithdrawRecipient(family, fields.recipient),
    amount: parseAmount(fields.amount)
  }
}
async function readWithdrawalSnapshot(
  dependencies: Dependencies
): Promise<NonNullable<Awaited<ReturnType<typeof readActiveStorageV2Snapshot>>>> {
  const snapshot = await readActiveStorageV2Snapshot(dependencies.repository)
  if (!snapshot) throw new Error('Withdrawal unavailable')
  return snapshot
}
function isMainWalletWithdrawalScope(
  snapshot: NonNullable<Awaited<ReturnType<typeof readActiveStorageV2Snapshot>>>,
  scope: Scope
): boolean {
  return (
    resolveGasStationPrimaryAccountFromSnapshot(snapshot, scope.network).keyDomainId ===
    scope.keyDomainId
  )
}
function assertStablecoinWithdrawalAccount(
  snapshot: NonNullable<Awaited<ReturnType<typeof readActiveStorageV2Snapshot>>>,
  scope: Scope,
  intent: Intent | null
): void {
  if (intent && !isAssetIntent(intent) && !isMainWalletWithdrawalScope(snapshot, scope))
    throw new Error('USDC and USDT withdrawals are available only for the main wallet')
}
async function assertScope(entry: Pending, dependencies: Dependencies): Promise<void> {
  const current = await dependencies.readActiveScope()
  if (
    dependencies.isUnavailable() ||
    !current ||
    current.network !== entry.scope.network ||
    current.keyDomainId !== entry.scope.keyDomainId ||
    current.accountId !== entry.scope.accountId ||
    (await credentialSession.getCredentialBinding(current.keyDomainId)).globalUnlockEpoch !==
      entry.unlockEpoch
  )
    throw new Error('Active account changed during withdrawal')
  const snapshot = await readWithdrawalSnapshot(dependencies)
  assertStablecoinWithdrawalAccount(snapshot, current, entry.intent)
}
async function resolveAssetWithdrawal(
  intent: AssetIntent,
  network: Network
): Promise<{ family: 'evm' | 'solana' | 'near'; recipient: string; chain: string; token: string }> {
  const catalog = await backgroundSwapTokenCatalog.read()
  const token = findGasStationWithdrawCatalogToken(catalog, intent.asset_id, network)
  const family = token ? resolveGasStationWithdrawFamily(token.blockchain, network) : null
  if (!token || !family) throw new Error('Withdrawal destination or asset unavailable')
  if (!isGasStationWithdrawRecipient(family, intent.recipient))
    throw new Error('Invalid withdrawal recipient')
  const recipient = normalizeGasStationWithdrawRecipient(family, intent.recipient)
  return { family, recipient, chain: token.blockchain, token: token.symbol }
}

async function validate(
  entry: Pending,
  api: GasStationApi,
  dependencies: Dependencies
): Promise<void> {
  await assertScope(entry, dependencies)
  const { recipient: rawRecipient, amount } = entry.intent
  let family: string
  let recipient: string
  if (isAssetIntent(entry.intent)) {
    const resolved = await resolveAssetWithdrawal(entry.intent, entry.scope.network)
    family = resolved.family
    recipient = resolved.recipient
  } else {
    family =
      entry.intent.chain === 'sol' ? 'solana' : entry.intent.chain === 'near' ? 'near' : 'evm'
    recipient = rawRecipient
  }
  const [chains, bindings, balance] = await Promise.all([
    isAssetIntent(entry.intent) ? Promise.resolve([]) : api.chains(),
    isAssetIntent(entry.intent) ? Promise.resolve(null) : api.bindings([`${family}:${recipient}`]),
    api.balance()
  ])
  if (isAssetIntent(entry.intent)) {
    if (!isGasStationWithdrawRecipient(family, recipient))
      throw new Error('Invalid withdrawal recipient')
  } else {
    const local = await dependencies.readLocalAddresses(entry.scope.accountId, family)
    if (
      !local.some(address => (family === 'solana' ? address : address.toLowerCase()) === recipient)
    )
      throw new Error('Withdrawal address does not belong to the active account')
    const stablecoin = entry.intent
    const enabled = chains.find(item => item.chain === stablecoin.chain)
    if (
      !enabled?.withdraw_enabled ||
      enabled.chain_family !== family ||
      !enabled.tokens.some(item => item.symbol === stablecoin.token && item.withdraw_enabled) ||
      !bindings?.items.some(
        item => item.chain_family === family && item.address === recipient && item.bound
      )
    )
      throw new Error('Withdrawal destination or asset unavailable')
  }
  if (units(balance.debt) !== 0n || units(balance.available) < units(amount))
    throw new Error('Insufficient available Gas Station balance')
  await assertScope(entry, dependencies)
}

/** One scoped operation protocol; no signature is returned to an extension page. */
export function handleGasStationWithdrawal(
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  respond: (response: { result: unknown } | { error: string; retryable?: boolean }) => void,
  dependencies: Dependencies
): void {
  if (
    getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page' ||
    (sender.frameId !== undefined && sender.frameId !== 0) ||
    dependencies.isUnavailable()
  ) {
    respond({ error: 'Withdrawal unavailable' })
    return
  }
  // A page-generated nonce binds prepare/confirm when Chrome omits documentId.
  const documentId =
    typeof message.pageId === 'string' && /^[0-9a-f-]{36}$/.test(message.pageId)
      ? `${sender.tab?.id ?? 'popup'}:${message.pageId}`
      : typeof sender.documentId === 'string' && sender.documentId
        ? sender.documentId
        : null
  if (!documentId) {
    respond({ error: 'Withdrawal unavailable' })
    return
  }
  for (const [id, entry] of pending) {
    if (entry.expiresAt <= Date.now() && !inFlight.has(id)) pending.delete(id)
  }
  for (const [id, entry] of completed) {
    if (entry.expiresAt <= Date.now()) completed.delete(id)
  }
  void (async () => {
    if (message.action === 'dismiss' && typeof message.id === 'string') {
      const recovery = await readRecovery()
      if (recovery?.id === message.id && recovery.result) {
        const active = await dependencies.readActiveScope()
        if (
          active?.network === recovery.scope.network &&
          active.keyDomainId === recovery.scope.keyDomainId &&
          active.accountId === recovery.scope.accountId
        )
          await chrome.storage.session.remove(RECOVERY_KEY)
      }
      return { dismissed: true }
    }
    if (message.action === 'cancel') {
      if (
        typeof message.id === 'string' &&
        pending.get(message.id)?.documentId === documentId &&
        !inFlight.has(message.id) &&
        !pending.get(message.id)?.signed
      )
        pending.delete(message.id)
      return { cancelled: true }
    }
    if (message.action === 'prepare' || message.action === 'recover') {
      if (message.action === 'prepare' && pending.size >= 100)
        throw new Error('Too many pending withdrawals')
      let intent = message.action === 'prepare' ? parseIntent(message.intent) : null
      if (intent && isAssetIntent(intent)) {
        const resolved = await resolveAssetWithdrawal(intent, dependencies.network)
        intent = { ...intent, recipient: resolved.recipient }
      }
      const scope = await dependencies.readActiveScope()
      if (!scope || scope.network !== dependencies.network)
        throw new Error('Active account unavailable')
      const snapshot = await readWithdrawalSnapshot(dependencies)
      assertStablecoinWithdrawalAccount(snapshot, scope, intent)
      const keyDomain = snapshot.keyDomains.find(item => item.id === scope.keyDomainId)
      if (!supportsGasStationSigning(keyDomain?.source))
        throw new Error('Gas Station signing account required')
      const unlockEpoch = (await credentialSession.getCredentialBinding(scope.keyDomainId))
        .globalUnlockEpoch
      const entry: Pending | null = intent
        ? { intent, scope, unlockEpoch, documentId, expiresAt: Date.now() + 120_000 }
        : null
      const outstanding = [...pending].find(
        ([, candidate]) =>
          !!candidate.signed &&
          candidate.expiresAt > Date.now() &&
          candidate.scope.network === scope.network &&
          candidate.scope.keyDomainId === scope.keyDomainId &&
          candidate.scope.accountId === scope.accountId &&
          candidate.unlockEpoch === unlockEpoch
      )
      if (outstanding) {
        if (message.action === 'prepare') throw new Error('Finish the pending withdrawal first')
        outstanding[1].documentId = documentId
        return { id: outstanding[0], intent: outstanding[1].intent }
      }
      const recovery = await readRecovery()
      if (recovery) {
        if (
          recovery.scope.network === scope.network &&
          recovery.scope.keyDomainId === scope.keyDomainId &&
          recovery.scope.accountId === scope.accountId
        ) {
          if (recovery.result) {
            if (message.action === 'prepare')
              throw new Error('Review the previous withdrawal first')
            return { submission: recovery.result, recoveryId: recovery.id }
          }
          const restored: Pending = {
            intent: recovery.intent,
            scope: recovery.scope,
            unlockEpoch,
            documentId,
            expiresAt: recovery.expiresAt,
            signed: recovery.signed
          }
          await assertScope(restored, dependencies)
          pending.set(recovery.id, restored)
          if (message.action === 'prepare') throw new Error('Finish the pending withdrawal first')
          return { id: recovery.id, intent: recovery.intent }
        }
        throw new Error('Another withdrawal is awaiting confirmation')
      }
      if (message.action === 'recover') return null
      if (!entry || !intent) throw new Error('Invalid withdrawal intent')
      const api = scopedGasStationApi(scope)
      await validate(entry, api, dependencies)
      const id = crypto.randomUUID()
      pending.set(id, entry)
      return { id, intent }
    }
    if (message.action !== 'confirm' || typeof message.id !== 'string')
      throw new Error('Invalid withdrawal action')
    const id = message.id as string
    const finished = completed.get(id)
    if (finished?.documentId === documentId) return finished.result
    const entry = pending.get(id)
    if (
      !entry ||
      entry.documentId !== documentId ||
      (entry.expiresAt <= Date.now() && !entry.signed)
    )
      throw new Error('Withdrawal review expired')
    const existing = inFlight.get(id)
    if (existing) return existing
    if (submittingId) throw new Error('Finish the pending withdrawal first')
    submittingId = id
    const task = (async () => {
      await assertScope(entry, dependencies)
      const api = scopedGasStationApi(entry.scope)
      // A signed request is retained across transport failures and retried verbatim.
      if (!entry.signed) {
        const recovery = await readRecovery()
        if (recovery) throw new Error('Finish the pending withdrawal first')
        await validate(entry, api, dependencies)
        const time = Date.now()
        const idempotency_key = crypto.randomUUID()
        const assetIntent = isAssetIntent(entry.intent) ? entry.intent : null
        const signingIntent = assetIntent
          ? await resolveAssetWithdrawal(assetIntent, entry.scope.network).then(resolved => ({
              kind: 'withdrawal' as const,
              time,
              idempotency_key,
              chain: resolved.chain,
              token: resolved.token,
              asset_id: assetIntent.asset_id,
              amount: assetIntent.amount,
              recipient: resolved.recipient
            }))
          : {
              kind: 'withdrawal' as const,
              time,
              idempotency_key,
              chain: (entry.intent as StablecoinIntent).chain,
              token: (entry.intent as StablecoinIntent).token,
              amount: entry.intent.amount,
              recipient: entry.intent.recipient
            }
        const proof = await signGasStationIdentity({
          walletId: entry.scope.keyDomainId,
          network: entry.scope.network,
          globalUnlockEpoch: entry.unlockEpoch,
          intent: signingIntent
        })
        await assertScope(entry, dependencies)
        const signed = {
          ...(assetIntent
            ? {
                asset_id: assetIntent.asset_id,
                recipient: signingIntent.recipient,
                amount: assetIntent.amount
              }
            : (entry.intent as StablecoinIntent)),
          idempotency_key,
          time,
          signature: proof.signature,
          ...gasStationSignerFields(proof)
        }
        const expiresAt = Date.now() + RECOVERY_MS
        await chrome.storage.session.set({
          [RECOVERY_KEY]: {
            id,
            scope: entry.scope,
            unlockEpoch: entry.unlockEpoch,
            intent: entry.intent,
            signed,
            expiresAt
          } satisfies Recovery
        })
        entry.signed = signed
        entry.expiresAt = expiresAt
      }
      await assertScope(entry, dependencies)
      await getNoirAccountToken(entry.scope.keyDomainId, entry.scope.network)
      await assertScope(entry, dependencies)
      const result = await api.createWithdrawal(entry.signed)
      const recovery = await readRecovery()
      if (recovery?.id === id) {
        await chrome.storage.session.set({
          [RECOVERY_KEY]: { ...recovery, result } satisfies Recovery
        })
      }
      pending.delete(id)
      completed.set(id, { documentId, result, expiresAt: Date.now() + 5 * 60_000 })
      return result
    })()
    inFlight.set(id, task)
    try {
      return await task
    } finally {
      inFlight.delete(id)
      if (submittingId === id) submittingId = null
    }
  })()
    .then(result => respond({ result }))
    .catch(async error => {
      const id = typeof message.id === 'string' ? message.id : ''
      const entry = pending.get(id)
      const retryable =
        !!entry?.signed &&
        (!(error instanceof NoirApiError) ||
          error.status === null ||
          error.status >= 500 ||
          (error.status === 200 && error.code === 0))
      if (entry && !retryable && !inFlight.has(id)) {
        pending.delete(id)
        const recovery = await readRecovery().catch(() => null)
        if (recovery?.id === id) await chrome.storage.session.remove(RECOVERY_KEY).catch(() => {})
      }
      respond({
        error: error instanceof Error ? error.message : 'Withdrawal unavailable',
        retryable
      })
    })
}

const bindingRepository = new IndexedDbStorageV2Repository()
const solanaSigner = new SolanaMultichainSigningClient({ credentials: credentialSession })

async function signBindingBatch(
  scope: Scope,
  epoch: string,
  time: number,
  itemsHash: string
): Promise<{
  base: string
  base_signature: string
  signer_family: 'zec' | 'evm' | 'near' | 'solana'
  signer_address: string
  base_public_key?: string
  base_nonce?: string
}> {
  const proof = await signGasStationIdentity({
    walletId: scope.keyDomainId,
    network: scope.network,
    globalUnlockEpoch: epoch,
    intent: { kind: 'binding', time, itemsHash }
  })
  const fields = gasStationSignerFields(proof)
  return {
    base: proof.family === 'solana' ? proof.address : proof.address.toLowerCase(),
    base_signature: proof.signature,
    signer_family: fields.signer_family,
    signer_address: fields.signer_address,
    ...(proof.family === 'near'
      ? { base_public_key: proof.public_key, base_nonce: proof.nonce }
      : {})
  }
}

function bindRequestFields(batch: Awaited<ReturnType<typeof signBindingBatch>>) {
  return {
    signer_family: batch.signer_family,
    signer_address: batch.signer_address,
    ...(batch.base_public_key && batch.base_nonce
      ? { base_public_key: batch.base_public_key, base_nonce: batch.base_nonce }
      : {})
  }
}

function normalizeBindAddress(family: ChainFamily, address: string): string {
  return family === 'solana' ? address : address.toLowerCase()
}

function isZecBindAddress(address: string): boolean {
  return /^[0-9a-f]{66}$/.test(address)
}

async function signZecBindAddress(
  scope: Scope,
  epoch: string,
  time: number,
  base: string,
  address: string
): Promise<{ signature: string }> {
  if (!isZecBindAddress(address)) throw new Error('Invalid ZEC binding address')
  const identity = await resolveGasStationWalletAddress({
    walletId: scope.keyDomainId,
    accountId: scope.accountId,
    network: scope.network
  })
  if (identity.family !== 'zec' || identity.address !== address) {
    throw new Error('ZEC binding address does not match Gas Station identity')
  }
  const proof = await signGasStationWalletIdentity({
    walletId: scope.keyDomainId,
    accountId: scope.accountId,
    network: scope.network,
    globalUnlockEpoch: epoch,
    intent: { kind: 'bind-address', time, base, family: 'zec', address }
  })
  if (
    proof.family !== 'zec' ||
    proof.address.toLowerCase() !== address ||
    !ZEC_SIGNATURE.test(proof.signature)
  )
    throw new Error('Wrong ZEC binding signer')
  return { signature: proof.signature }
}

async function signBindItem(
  scope: Scope,
  epoch: string,
  family: ChainFamily,
  address: string,
  time: number,
  base: string
): Promise<{
  signature: string
  public_key?: string
  nonce?: string
}> {
  if (family === 'zec') return signZecBindAddress(scope, epoch, time, base, address)
  const ownMessage = `Noir Gas Station Bind\nVersion: 1\nBase: ${base}\nFamily: ${family}\nAddress: ${address}\nTime: ${time}`
  return signAddress(scope, family, address, ownMessage)
}

async function signAddress(
  scope: Scope,
  family: ChainFamily,
  address: string,
  message: string
): Promise<{
  signature: string
  public_key?: string
  nonce?: string
}> {
  const key = parseKeyDomainId(scope.keyDomainId)
  const snapshot = await readActiveStorageV2Snapshot(bindingRepository)
  const wallet = snapshot?.keyDomains.find(item => item.id === scope.keyDomainId)
  const account = snapshot?.accounts.find(
    item => item.id === scope.accountId && item.keyDomainId === scope.keyDomainId
  )
  if (!wallet || !account || !supportsGasStationSigning(wallet.source))
    throw new Error('Gas Station signing account required for address binding')
  if (
    wallet.source.kind === 'private-key' &&
    ((wallet.source.chainFamily === 'eip155' && family !== 'evm') ||
      (wallet.source.chainFamily === 'near' && family !== 'near') ||
      (wallet.source.chainFamily === 'solana' && family !== 'solana') ||
      (wallet.source.chainFamily !== 'eip155' &&
        wallet.source.chainFamily !== 'near' &&
        wallet.source.chainFamily !== 'solana'))
  )
    throw new Error('Imported account cannot bind this address family')
  if (family === 'evm') {
    const expected = address.toLowerCase()
    const eligible = new Set(getEvmNetworkConfigs(scope.network).map(item => item.chainId))
    const accounts =
      snapshot?.chainAccounts.filter(
        item =>
          item.scope.keyDomainId === scope.keyDomainId &&
          item.scope.accountId === scope.accountId &&
          eligible.has(item.scope.chainId as `eip155:${string}`) &&
          item.identity.kind === 'account-identifier'
      ) ?? []
    const publicChain = accounts.find(item => item.identity.value.toLowerCase() === expected)
    if (publicChain) {
      const binding = parseEvmAccountBinding(publicChain, publicChain.scope.chainId)
      return {
        signature: await signEvmGasStationMessage({
          keyDomainId: scope.keyDomainId,
          chainId: publicChain.scope.chainId,
          addressIndex: binding.addressIndex,
          address,
          message
        })
      }
    }
    // Incognito withdrawals and swaps pay Gas Station from the PEA, so binding must sign that address.
    if (supportsEvmPrivateExecution(wallet.source)) {
      const seen = new Set<number>()
      for (const chain of accounts) {
        const binding = parseEvmAccountBinding(chain, chain.scope.chainId)
        if (seen.has(binding.addressIndex)) continue
        seen.add(binding.addressIndex)
        const privateAddress = await deriveEvmGasStationPrivateAddress(
          scope.keyDomainId,
          binding.addressIndex
        )
        if (privateAddress.toLowerCase() !== expected) continue
        return {
          signature: await signEvmGasStationMessage({
            keyDomainId: scope.keyDomainId,
            chainId: chain.scope.chainId,
            addressIndex: binding.addressIndex,
            address,
            message,
            privateExecution: true
          })
        }
      }
    }
    throw new Error('Refund address does not belong to active EVM account')
  }
  if (family === 'solana') {
    const chainId = getSolanaNetworkConfig(
      scope.network === 'mainnet' ? 'mainnet' : 'devnet'
    ).chainId
    const chain = snapshot?.chainAccounts.find(
      item =>
        item.scope.keyDomainId === scope.keyDomainId &&
        item.scope.accountId === scope.accountId &&
        item.scope.chainId === chainId &&
        item.identity.kind === 'account-identifier' &&
        item.identity.value === address
    )
    if (!chain) throw new Error('Refund address does not belong to active Solana account')
    const prepared = await solanaSigner.prepare(key, {
      kind: 'solana-message',
      chainId: chain.scope.chainId,
      accountIndex: account.accountIndex,
      message: new TextEncoder().encode(message)
    })
    let consumed = false
    try {
      const fields = prepared.summary.fields as Readonly<Record<string, unknown>>
      if (
        prepared.execution.kind !== 'internal' ||
        prepared.summary.review.level === 'blocked' ||
        (fields.signerId ?? fields.signer ?? fields.address) !== address ||
        prepared.expiresAt <= Date.now()
      )
        throw new Error('Solana address binding signature unavailable')
      const signed = await solanaSigner.confirm(key, prepared.commandId)
      consumed = true
      if (
        signed.kind !== 'signature' ||
        signed.signature.encoding !== 'utf8' ||
        signed.address !== address
      )
        throw new Error('Wrong Solana binding signer')
      return { signature: signed.signature.value }
    } finally {
      if (!consumed) await solanaSigner.cancel(key, prepared.commandId).catch(() => {})
    }
  }
  if (family === 'near') {
    const expected = address.toLowerCase()
    const chainId = getNearNetworkConfig(scope.network).chainId
    const chain = snapshot?.chainAccounts.find(
      item =>
        item.scope.keyDomainId === scope.keyDomainId &&
        item.scope.accountId === scope.accountId &&
        item.scope.chainId === chainId &&
        item.identity.kind === 'account-identifier'
    )
    if (!chain) throw new Error('Refund address does not belong to active NEAR account')
    if (chain.identity.value.toLowerCase() === expected) {
      return signNearGasStationMessage({
        keyDomainId: scope.keyDomainId,
        chainId: chain.scope.chainId,
        accountIndex: account.accountIndex,
        address: expected,
        message
      })
    }
    // Incognito NEAR funding pays from the PEA, so binding must sign that FullAccess account.
    if (supportsNearPrivateExecution(wallet.source)) {
      const privateAddress = await deriveNearGasStationPrivateAddress(
        scope.keyDomainId,
        account.accountIndex
      )
      if (privateAddress === expected) {
        return signNearGasStationMessage({
          keyDomainId: scope.keyDomainId,
          chainId: chain.scope.chainId,
          accountIndex: account.accountIndex,
          address: expected,
          message,
          privateExecution: true
        })
      }
    }
    throw new Error('Refund address does not belong to active NEAR account')
  }
  throw new Error('Address binding unavailable')
}

export async function bindActiveGasStationAddress(input: {
  readonly network: Network
  readonly family: 'evm' | 'solana' | 'near' | 'zec'
  readonly address: string
  readonly readActiveScope: () => Promise<Scope | null>
  readonly isUnavailable: () => boolean
}): Promise<void> {
  if (input.isUnavailable()) throw new Error('Address binding unavailable')
  const scope = await input.readActiveScope()
  if (!scope || scope.network !== input.network) throw new Error('Active account changed')
  const epoch = (await credentialSession.getCredentialBinding(scope.keyDomainId)).globalUnlockEpoch
  const assertActive = async () => {
    const latest = await input.readActiveScope()
    if (
      input.isUnavailable() ||
      latest?.network !== scope.network ||
      latest.keyDomainId !== scope.keyDomainId ||
      latest.accountId !== scope.accountId ||
      (await credentialSession.getCredentialBinding(scope.keyDomainId)).globalUnlockEpoch !== epoch
    )
      throw new Error('Active account changed during binding')
  }
  const api = scopedGasStationApi(scope)
  const address = normalizeBindAddress(input.family, input.address)
  if (input.family === 'zec' && !isZecBindAddress(address)) {
    throw new Error('Invalid ZEC binding address')
  }
  const existing = await api.bindings([`${input.family}:${address}`])
  if (
    existing.items.some(
      item => item.chain_family === input.family && item.address === address && item.bound
    )
  ) {
    await assertActive()
    return
  }
  await assertActive()
  const time = Date.now()
  const itemsHash = bytesToHex(sha256(new TextEncoder().encode(`${input.family}:${address}`)))
  const batch = await signBindingBatch(scope, epoch, time, itemsHash)
  const signed = await signBindItem(scope, epoch, input.family, address, time, batch.base)
  await assertActive()
  await api.bind({
    time,
    base_signature: batch.base_signature,
    ...bindRequestFields(batch),
    items: [
      {
        chain_family: input.family,
        address,
        time,
        signature: signed.signature,
        ...(signed.public_key && signed.nonce
          ? { public_key: signed.public_key, nonce: signed.nonce }
          : {})
      }
    ]
  })
  await assertActive()
  const verified = await api.bindings([`${input.family}:${address}`])
  if (
    !verified.items.some(
      item => item.chain_family === input.family && item.address === address && item.bound
    )
  )
    throw new Error('Address binding could not be verified')
}

export function scopedGasStationApiFor(scope: Scope): GasStationApi {
  return scopedGasStationApi(scope)
}

export function handleGasStationBinding(
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: { result: { bound: true } } | { error: string }) => void,
  dependencies: {
    network: Network
    readActiveScope: () => Promise<Scope | null>
    isUnavailable: () => boolean
  }
): void {
  const family = message.family
  const address =
    typeof message.address === 'string' &&
    (family === 'evm' || family === 'near' || family === 'zec')
      ? message.address.toLowerCase()
      : message.address
  if (
    getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page' ||
    dependencies.isUnavailable() ||
    (family !== 'evm' && family !== 'solana' && family !== 'near' && family !== 'zec') ||
    typeof address !== 'string' ||
    address.length > 128 ||
    (family === 'evm'
      ? !/^0x[0-9a-f]{40}$/.test(address)
      : family === 'solana'
        ? !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address)
        : family === 'zec'
          ? !isZecBindAddress(address)
          : !/^[a-z0-9_.-]{2,64}$/.test(address))
  ) {
    sendResponse({ error: 'Address binding unavailable' })
    return
  }
  void (async () => {
    const scope = await dependencies.readActiveScope()
    if (!scope || scope.network !== dependencies.network) throw new Error('Active account changed')
    const epoch = (await credentialSession.getCredentialBinding(scope.keyDomainId))
      .globalUnlockEpoch
    const assertActive = async () => {
      const latest = await dependencies.readActiveScope()
      if (
        dependencies.isUnavailable() ||
        latest?.network !== scope.network ||
        latest.keyDomainId !== scope.keyDomainId ||
        latest.accountId !== scope.accountId ||
        (await credentialSession.getCredentialBinding(scope.keyDomainId)).globalUnlockEpoch !==
          epoch
      )
        throw new Error('Active account changed during binding')
    }
    const api = scopedGasStationApi(scope)
    const normalized = normalizeBindAddress(family, address)
    const existing = await api.bindings([`${family}:${normalized}`])
    if (
      existing.items.some(
        item => item.chain_family === family && item.address === normalized && item.bound
      )
    ) {
      await assertActive()
      return { bound: true as const }
    }
    await assertActive()
    const time = Date.now()
    const itemsHash = bytesToHex(sha256(new TextEncoder().encode(`${family}:${normalized}`)))
    const batch = await signBindingBatch(scope, epoch, time, itemsHash)
    const signed = await signBindItem(scope, epoch, family, normalized, time, batch.base)
    await assertActive()
    await api.bind({
      time,
      base_signature: batch.base_signature,
      ...bindRequestFields(batch),
      items: [
        {
          chain_family: family,
          address: normalized,
          time,
          signature: signed.signature,
          ...(signed.public_key && signed.nonce
            ? { public_key: signed.public_key, nonce: signed.nonce }
            : {})
        }
      ]
    })
    await assertActive()
    const verified = await api.bindings([`${family}:${normalized}`])
    if (
      !verified.items.some(
        item => item.chain_family === family && item.address === normalized && item.bound
      )
    )
      throw new Error('Address binding could not be verified')
    return { bound: true as const }
  })()
    .then(result => sendResponse({ result }))
    .catch(() => sendResponse({ error: 'Address binding unavailable' }))
}

export function handleGasStationZecAddress(
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  sendResponse: (
    response: { result: { family: 'zec'; address: string } } | { error: string }
  ) => void,
  dependencies: {
    network: Network
    readActiveScope: () => Promise<Scope | null>
    isUnavailable: () => boolean
  }
): void {
  if (
    getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page' ||
    dependencies.isUnavailable()
  ) {
    sendResponse({ error: 'ZEC Gas Station address unavailable' })
    return
  }
  void (async () => {
    const scope = await dependencies.readActiveScope()
    if (!scope || scope.network !== dependencies.network) throw new Error('Active account changed')
    // Gas credit belongs to the Gas Station signing wallet, even when a later account is active.
    const identitySource =
      message.primary === true
        ? await resolvePrimaryGasStationSigner(scope.network)
        : { keyDomainId: scope.keyDomainId, accountId: scope.accountId }
    const identity = await resolveGasStationWalletAddress({
      walletId: identitySource.keyDomainId,
      accountId: identitySource.accountId,
      network: scope.network
    })
    if (identity.family !== 'zec' || !isZecBindAddress(identity.address)) {
      throw new Error('ZEC Gas Station address unavailable')
    }
    return { family: 'zec' as const, address: identity.address }
  })()
    .then(result => sendResponse({ result }))
    .catch(() => sendResponse({ error: 'ZEC Gas Station address unavailable' }))
}

export function handleGasStationZecQuoteViewer(
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  sendResponse: (
    response:
      | {
          result: {
            chainFamily: 'zcash'
            walletAddress: string
            signingMode: 'transparent' | 'derived'
          }
        }
      | { error: string }
  ) => void,
  dependencies: {
    network: Network
    readActiveScope: () => Promise<Scope | null>
    isUnavailable: () => boolean
  }
): void {
  if (
    getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page' ||
    dependencies.isUnavailable()
  ) {
    sendResponse({ error: 'ZEC Gas Station quote viewer unavailable' })
    return
  }
  const fundingSource = message.fundingSource
  const refundTo = message.refundTo
  if (
    (fundingSource !== 'transparent' && fundingSource !== 'shielded') ||
    typeof refundTo !== 'string' ||
    refundTo.length === 0
  ) {
    sendResponse({ error: 'ZEC Gas Station quote viewer unavailable' })
    return
  }
  void (async () => {
    const scope = await dependencies.readActiveScope()
    if (!scope || scope.network !== dependencies.network) throw new Error('Active account changed')
    const viewer = await resolveZcashOneClickViewer(
      { network: scope.network, walletId: scope.keyDomainId, accountId: scope.accountId },
      refundTo,
      fundingSource as FundingSource
    )
    if (
      viewer?.chainFamily !== 'zcash' ||
      (viewer.signingMode !== 'transparent' && viewer.signingMode !== 'derived')
    ) {
      throw new Error('ZEC Gas Station quote viewer unavailable')
    }
    return {
      chainFamily: 'zcash' as const,
      walletAddress: viewer.walletAddress,
      signingMode: viewer.signingMode
    }
  })()
    .then(result => sendResponse({ result }))
    .catch(() => sendResponse({ error: 'ZEC Gas Station quote viewer unavailable' }))
}

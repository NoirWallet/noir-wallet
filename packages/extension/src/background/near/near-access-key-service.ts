/**
 * Background orchestration for NEAR full-access keys.
 * Policy decisions stay in the access-key core. This module only sequences them.
 * A new attached key is stored without addedAt, broadcast, then marked addedAt
 * after confirmation. Cancel aborts the wait and drops drafts, but leaves a
 * prepared operation in place. The next resume completes it from the chain
 * list without a second broadcast when the key is already present.
 */
import type { NearMlDsaPublicKeyLookup } from '@/core/chains/near/access-keys/nearblocks-public-key'
import { nearAccessKeyCreatedBlock } from '@/core/chains/near/access-keys/nearblocks-account-keys'
import { parseNearAnyPublicKey } from '@/core/chains/near/keys/public-key'
import {
  mergeNearAccessKeyViews,
  nearAddKeyOptions,
  nearAccessKeySignerCanSign,
  nearSecurityStatus,
  readNearChainPublicKey,
  sameNearChainPublicKey,
  type NearAccessKeyCatalog,
  type NearAccessKeyChainId,
  type NearAccessKeyManagement,
  type NearAccessKeyRecord,
  type NearAccessKeyScheme,
  type NearAccessKeySigner,
  type NearAccessKeyStore,
  type NearAccessKeyView,
  type NearAddKeyAvailability,
  type NearAddKeyWalletKind,
  type NearChainAccessKey,
  type NearResolvedSigner,
  type NearSecurityStatus
} from '@/core/chains/near/access-keys'
import {
  orderNearAccessKeyPublicKeys,
  readNearAccessKeyLabels,
  rememberNearAccessKeyOrdinals,
  type NearAccessKeyLabelEntry
} from '@/core/chains/near/access-keys/labels'
import { detectPrivateKeyImport } from '@/core/keyring/application/private-key-import-detection'
import { readLegacyNearAccessKey } from '@/infrastructure/keyring/migration/legacy-signing-bindings'
import { logNearAccessKeyFailure, nearAccessKeyErrorName } from '@/lib/near-access-key-log'
import type { NearAccessKeyExecutionInput } from '@/infrastructure/chains/near/access-keys'
import type { RawEncryptedVault } from '@/infrastructure/keyring/multichain/raw-wallet-engine'
import {
  NearAttachedKeySlotError,
  openNearAttachedRecoveryPhrase,
  saveNearAttachedKeySlot,
  type NearAttachedKeySlotRecord,
  type NearAttachedKeySlotStore
} from '@/infrastructure/keyring/near-attached-keys'

import { type NearAccessKeyDraft, type NearAccessKeyDraftStore } from './near-access-key-drafts'
import {
  NearAccessKeyOpConflict,
  type NearAccessKeyOp,
  type NearAccessKeyOpRollback,
  type NearAccessKeyOpStore
} from './near-access-key-ops'

const IMPLICIT_NEAR_ACCOUNT_ID = /^[0-9a-f]{64}$/

export class NearAccessKeyRequestError extends Error {
  readonly code: string

  constructor(code: string) {
    super(code)
    this.name = 'NearAccessKeyRequestError'
    this.code = code
  }
}

export interface NearAccessKeyAccountContext {
  readonly network: 'mainnet' | 'testnet'
  readonly chainId: NearAccessKeyChainId
  readonly walletId: string
  readonly accountId: string
  readonly keyDomainId: string
  readonly credentialGenerationId: string
  readonly accountIndex: number
  readonly nearAccountId: string
  readonly walletKind: NearAddKeyWalletKind
  readonly management: NearAccessKeyManagement
  readonly signer: NearResolvedSigner | null
}

export interface NearAccessKeyDirectory {
  currentNetwork(): Promise<'mainnet' | 'testnet'>
  lookup(input: {
    readonly walletId: string
    readonly accountId: string
  }): Promise<
    | { readonly status: 'missing' }
    | { readonly status: 'near-disabled' }
    | { readonly status: 'ready'; readonly account: NearAccessKeyAccountContext }
  >
}

export interface NearAccessKeyChainRead {
  readonly status: 'ready' | 'missing' | 'unavailable'
  readonly accountOnChain?: boolean
  readonly balanceCoversAdd?: boolean
  readonly keys?: readonly NearChainAccessKey[]
}

export interface NearAccessKeyChainPort {
  readAccount(input: {
    readonly nearAccountId: string
    readonly signingPublicKey: string | null
    readonly signal?: AbortSignal
  }): Promise<NearAccessKeyChainRead>
  readKeys(input: {
    readonly nearAccountId: string
    readonly signal?: AbortSignal
  }): Promise<NearAccessKeyChainRead>
  execute(
    input: NearAccessKeyExecutionInput,
    signal: AbortSignal
  ): Promise<
    | { readonly status: 'confirmed' }
    | { readonly status: 'failed'; readonly code: NearAccessKeyOp['failureCode'] }
  >
}

export interface NearAccessKeyDerivedPublicKey {
  readonly publicKey: string
  readonly publicKeyHash: string
}

export interface NearAccessKeyImportedMaterial {
  readonly scheme: NearAccessKeyScheme
  readonly publicKey: string
  readonly publicKeyHash?: string
  readonly vault: RawEncryptedVault
}

export interface NearAccessKeyCryptoPort {
  verifyPassword(input: {
    readonly walletId: string
    readonly accountId: string
    readonly password: string
  }): Promise<'ok' | 'incorrect-password' | 'locked'>
  readSessionPassword(): Promise<string>
  readWalletMnemonic(input: {
    readonly walletId: string
    readonly password: string
  }): Promise<readonly string[] | null>
  createAttachedKey(input: {
    readonly password: string
    readonly scheme: NearAccessKeyScheme
    readonly chainId: NearAccessKeyChainId
  }): Promise<{
    readonly words: string
    readonly publicKey: string
    readonly vault: RawEncryptedVault
  }>
  derivePublicKey(input: {
    readonly walletId: string
    readonly chainId: NearAccessKeyChainId
    readonly accountIndex: number
  }): Promise<NearAccessKeyDerivedPublicKey>
  importPrivateKey(input: {
    readonly walletId: string
    readonly password: string
    readonly privateKey: string
    readonly chainId: NearAccessKeyChainId
  }): Promise<NearAccessKeyImportedMaterial>
  importMnemonic(input: {
    readonly password: string
    readonly mnemonic: string
    readonly chainId: NearAccessKeyChainId
  }): Promise<readonly NearAccessKeyImportedMaterial[]>
  exportPrivateKey(input: {
    readonly walletId: string
    readonly accountId: string
    readonly chainId: NearAccessKeyChainId
    readonly password: string
    readonly record: NearAccessKeyRecord
    readonly accountIndex: number
  }): Promise<string>
}

export interface NearAccessKeyServiceDeps {
  readonly now?: () => number
  readonly keys: NearAccessKeyStore
  readonly ops: NearAccessKeyOpStore
  readonly drafts: NearAccessKeyDraftStore
  readonly slots: NearAttachedKeySlotStore
  readonly directory: NearAccessKeyDirectory
  readonly chain: NearAccessKeyChainPort
  readonly crypto: NearAccessKeyCryptoPort
  readonly resolveMlDsaPublicKey?: (input: NearMlDsaPublicKeyLookup) => Promise<string>
  readonly readAccountKeyBlocks?: (input: {
    readonly network: 'mainnet' | 'testnet'
    readonly accountId: string
  }) => Promise<Readonly<Record<string, number>>>
}

export interface NearAccessKeyListedView extends NearAccessKeyView {
  readonly hasRecoveryPhrase: boolean
}

export interface NearAccessKeyListResult {
  readonly views: readonly NearAccessKeyListedView[]
  readonly securityStatus: NearSecurityStatus
  readonly addOptions: NearAddKeyAvailability
  readonly balanceCoversAdd: boolean
  readonly accountOnChain: boolean
  readonly otherWalletPrimaryPublicKeys: readonly string[]
}

type ChainView =
  | {
      readonly status: 'ready'
      readonly accountOnChain: true
      readonly balanceCoversAdd: boolean
      readonly keys: readonly NearChainAccessKey[]
    }
  | { readonly status: 'missing'; readonly keys: readonly NearChainAccessKey[] }

type ListedOptions = {
  readonly availability: NearAddKeyAvailability
  readonly derived: NearAccessKeyDerivedPublicKey | null
}

type OnChainSigningKey = {
  readonly publicKey: string
  readonly signer: NearAccessKeySigner
}

export function createNearAccessKeyService(deps: NearAccessKeyServiceDeps) {
  const now = deps.now ?? Date.now
  const tails = new Map<string, Promise<void>>()
  const controllers = new Set<AbortController>()
  const settling = new Set<string>()

  function enqueue<T>(scope: string, operation: () => Promise<T>): Promise<T> {
    const previous = tails.get(scope) ?? Promise.resolve()
    const run = previous.catch(() => undefined).then(operation)
    tails.set(
      scope,
      run.then(
        () => undefined,
        () => undefined
      )
    )
    return run
  }

  function scopeOf(account: {
    readonly network: string
    readonly walletId: string
    readonly accountId: string
  }): string {
    return `${account.network}\u0000${account.walletId}\u0000${account.accountId}`
  }

  async function requireAccount(input: {
    readonly walletId: string
    readonly accountId: string
  }): Promise<NearAccessKeyAccountContext> {
    const found = await deps.directory.lookup(input)
    if (found.status === 'missing') throw new NearAccessKeyRequestError('account-not-found')
    if (found.status === 'near-disabled') throw new NearAccessKeyRequestError('near-disabled')
    return found.account
  }

  function rejectSecrets(account: NearAccessKeyAccountContext): void {
    if (account.walletKind === 'hardware') throw new NearAccessKeyRequestError('hardware')
    if (account.walletKind === 'pea') throw new NearAccessKeyRequestError('pea')
  }

  function rejectPea(account: NearAccessKeyAccountContext): void {
    if (account.walletKind === 'pea') throw new NearAccessKeyRequestError('pea')
  }

  function requireAddFunding(chain: ChainView): void {
    if (chain.status !== 'ready') throw new NearAccessKeyRequestError('account-not-on-chain')
    if (!chain.balanceCoversAdd) throw new NearAccessKeyRequestError('insufficient-balance')
  }

  async function onChainSigner(
    account: NearAccessKeyAccountContext,
    chainKeys: readonly NearChainAccessKey[]
  ): Promise<OnChainSigningKey> {
    const scope = await deps.keys.readScope(keyScope(account))
    const candidates = scope.records
      .filter(
        record =>
          nearAccessKeySignerCanSign(record.signer) &&
          chainHasFullAccess(chainKeys, record.publicKey)
      )
      .sort(compareNearAutoPrimary)
    const primaryPublicKey = scope.primaryPublicKey
    if (primaryPublicKey) {
      const primary = candidates.find(record => sameNearKey(record.publicKey, primaryPublicKey))
      if (primary) return { publicKey: primary.publicKey, signer: primary.signer }
    }
    if (account.signer && chainHasFullAccess(chainKeys, account.signer.publicKey)) {
      return { publicKey: account.signer.publicKey, signer: account.signer.signer }
    }
    const other = candidates[0]
    if (other) return { publicKey: other.publicKey, signer: other.signer }
    throw new NearAccessKeyRequestError('primary-unavailable')
  }

  async function password(account: NearAccessKeyAccountContext, value: string): Promise<void> {
    let verdict: 'ok' | 'incorrect-password' | 'locked'
    try {
      verdict = await deps.crypto.verifyPassword({
        walletId: account.walletId,
        accountId: account.accountId,
        password: value
      })
    } catch {
      throw new NearAccessKeyRequestError('locked')
    }
    if (verdict === 'locked') throw new NearAccessKeyRequestError('locked')
    if (verdict !== 'ok') throw new NearAccessKeyRequestError('incorrect-password')
  }

  async function chainFor(
    account: NearAccessKeyAccountContext,
    signal?: AbortSignal
  ): Promise<ChainView> {
    const read = await deps.chain.readAccount({
      nearAccountId: account.nearAccountId,
      signingPublicKey: account.signer?.publicKey ?? null,
      signal
    })
    if (read.status === 'unavailable') throw new NearAccessKeyRequestError('rpc-failed')
    if (read.status === 'missing' || read.accountOnChain !== true) {
      return { status: 'missing', keys: read.keys ?? [] }
    }
    return {
      status: 'ready',
      accountOnChain: true,
      balanceCoversAdd: read.balanceCoversAdd === true,
      keys: read.keys ?? []
    }
  }

  async function optionsFor(
    account: NearAccessKeyAccountContext,
    chain: ChainView
  ): Promise<ListedOptions> {
    const scope = await deps.keys.readScope(keyScope(account))
    let derived: NearAccessKeyDerivedPublicKey | null = null
    if (account.walletKind === 'mnemonic-24') {
      try {
        derived = await deps.crypto.derivePublicKey({
          walletId: account.walletId,
          chainId: account.chainId,
          accountIndex: account.accountIndex
        })
      } catch (error) {
        if (error instanceof NearAccessKeyRequestError) throw error
        derived = null
      }
    }
    return {
      derived,
      availability: nearAddKeyOptions({
        walletKind: account.walletKind,
        accountIndex: account.accountIndex,
        accountOnChain: chain.status === 'ready',
        balanceSufficient: chain.status === 'ready' && chain.balanceCoversAdd,
        hasOnChainEd25519FullAccess: chain.keys.some(
          key => key.permission === 'full-access' && key.publicKey.startsWith('ed25519:')
        ),
        hasLocalNotAddedEd25519: scope.records.some(
          record => record.scheme === 'ed25519' && !chainHasFullAccess(chain.keys, record.publicKey)
        )
      })
    }
  }

  async function viewsFor(
    account: NearAccessKeyAccountContext,
    keys: readonly NearChainAccessKey[]
  ): Promise<{
    readonly views: readonly NearAccessKeyView[]
    readonly primaryPublicKey: string | null
  }> {
    const scope = await deps.keys.readScope(keyScope(account))
    return {
      primaryPublicKey: scope.primaryPublicKey,
      views: mergeNearAccessKeyViews({
        scope: keyScope(account),
        records: scope.records,
        chainKeys: keys,
        primaryPublicKey: scope.primaryPublicKey,
        management: account.management,
        walletKind: account.walletKind,
        vaultPublicKey: account.signer?.publicKey ?? null
      })
    }
  }

  async function deleteTargetPublicKey(
    account: NearAccessKeyAccountContext,
    view: NearAccessKeyView
  ): Promise<string> {
    if (!view.publicKey.startsWith('ml-dsa-65-hash:')) return view.publicKey
    const resolve = deps.resolveMlDsaPublicKey
    if (!resolve) throw new NearAccessKeyRequestError('hash-only')
    let resolved: string
    try {
      resolved = await resolve({
        network: account.network,
        accountId: account.nearAccountId,
        publicKeyHash: view.publicKey
      })
    } catch (error) {
      if (error instanceof NearAccessKeyRequestError) throw error
      throw new NearAccessKeyRequestError('hash-only')
    }
    return confirmedMlDsaKey(resolved, view.publicKey)
  }

  function findView(
    views: readonly NearAccessKeyView[],
    publicKey: string
  ): NearAccessKeyView | null {
    return views.find(view => sameNearKey(view.publicKey, publicKey)) ?? null
  }

  async function saveRecord(record: NearAccessKeyRecord): Promise<void> {
    try {
      await deps.keys.save(record)
    } catch (error) {
      if (error instanceof NearAccessKeyRequestError) throw error
      throw new NearAccessKeyRequestError('save-failed')
    }
  }

  async function deleteAttachment(
    keyDomainId: string,
    accountId: string,
    attachmentId: string
  ): Promise<void> {
    const slots = await deps.slots.listByKeyDomain(keyDomainId)
    for (const slot of slots) {
      if (slot.accountId === accountId && slot.attachmentId === attachmentId) {
        await deps.slots.delete(slot.slotId)
      }
    }
  }

  async function sweepUnreferencedSlots(): Promise<void> {
    const catalog = await deps.keys.readAll()
    const slots = await deps.slots.listAll()
    for (const slot of slots) {
      const referenced = catalog.records.some(
        record =>
          record.walletId === slot.keyDomainId &&
          record.accountId === slot.accountId &&
          record.signer.kind === 'attached-key' &&
          record.signer.attachmentId === slot.attachmentId
      )
      const drafted = (['mainnet', 'testnet'] as const).some(network =>
        deps.drafts
          .forScope({ network, walletId: slot.keyDomainId, accountId: slot.accountId })
          .some(draft => draft.attachmentId === slot.attachmentId)
      )
      if (!referenced && !drafted) await deps.slots.delete(slot.slotId)
    }
  }

  async function dropDraft(draft: NearAccessKeyDraft): Promise<void> {
    const owned = await deps.ops.prepared()
    if (owned.some(op => op.attachmentId === draft.attachmentId)) return
    await deleteAttachment(draft.keyDomainId, draft.accountId, draft.attachmentId)
  }

  async function sweepDrafts(): Promise<void> {
    for (const draft of deps.drafts.sweepExpired()) await dropDraft(draft)
  }

  async function begin(op: Omit<NearAccessKeyOp, 'opId' | 'phase' | 'createdAt'>): Promise<string> {
    if (await deps.ops.preparedFor(op.network, op.walletId, op.accountId)) {
      throw new NearAccessKeyRequestError('operation-in-progress')
    }
    const opId = `op:${crypto.randomUUID()}`
    const stored: NearAccessKeyOp = Object.freeze({
      ...op,
      opId,
      phase: 'prepared',
      createdAt: now()
    })
    await enqueue(scopeOf(stored), async () => {
      const existing = await deps.ops.preparedFor(stored.network, stored.walletId, stored.accountId)
      if (existing) throw new NearAccessKeyRequestError('operation-in-progress')
      try {
        await deps.ops.save(stored)
      } catch (error) {
        if (error instanceof NearAccessKeyOpConflict) {
          throw new NearAccessKeyRequestError('operation-in-progress')
        }
        throw new NearAccessKeyRequestError('save-failed')
      }
      void enqueue(scopeOf(stored), () => settle(opId))
    })
    return opId
  }

  async function settle(opId: string): Promise<void> {
    if (settling.has(opId)) return
    settling.add(opId)
    const op = await deps.ops.read(opId)
    if (!op || op.phase !== 'prepared') {
      settling.delete(opId)
      return
    }
    const controller = new AbortController()
    controllers.add(controller)
    try {
      const outcome = await broadcast(op, controller.signal)
      const current = await deps.ops.read(opId)
      if (!current || current.phase !== 'prepared') return
      if (outcome.kind === 'retry') {
        logNearAccessKeyFailure(
          'settle',
          'retry',
          ...(outcome.code === undefined ? [] : [outcome.code])
        )
        return
      }
      if (outcome.kind === 'cancelled') return
      if (outcome.kind === 'fail') {
        logNearAccessKeyFailure('settle', outcome.code)
        try {
          await rollback(current)
        } catch {
          return
        }
        await deps.ops.finish(opId, { phase: 'failed', failureCode: outcome.code })
        return
      }
      try {
        if (current.action === 'add') await completeAdd(current)
        else await applyRevoke(current)
      } catch {
        return
      }
      const written = await deps.ops.read(opId)
      if (!written || written.phase !== 'prepared') return
      await deps.ops.finish(opId, { phase: 'confirmed' })
      discardConfirmedDraft(current)
    } finally {
      controllers.delete(controller)
      settling.delete(opId)
    }
  }

  async function broadcast(
    op: NearAccessKeyOp,
    signal: AbortSignal
  ): Promise<
    | { readonly kind: 'present' | 'absent' | 'cancelled' }
    | { readonly kind: 'retry'; readonly code?: string }
    | { readonly kind: 'fail'; readonly code: NonNullable<NearAccessKeyOp['failureCode']> }
  > {
    let listed: NearAccessKeyChainRead
    try {
      listed = await deps.chain.readKeys({ nearAccountId: op.nearAccountId, signal })
    } catch (error) {
      logNearAccessKeyFailure('broadcast', nearAccessKeyErrorName(error))
      return { kind: 'retry', code: nearAccessKeyErrorName(error) }
    }
    if (listed.status === 'unavailable') return { kind: 'retry', code: 'rpc-failed' }
    if (signal.aborted) return { kind: 'cancelled' }
    const keys = listed.keys ?? []
    const onChain = listed.status === 'ready' && chainHasFullAccess(keys, op.publicKey)
    if (op.action === 'add' && onChain) return { kind: 'present' }
    if (op.action === 'delete' && (listed.status === 'missing' || !onChain))
      return { kind: 'absent' }
    if (listed.status === 'missing') return { kind: 'fail', code: 'account-not-found' }
    let result: Awaited<ReturnType<NearAccessKeyChainPort['execute']>>
    try {
      result = await deps.chain.execute(executionInput(op), signal)
    } catch (error) {
      logNearAccessKeyFailure('broadcast', nearAccessKeyErrorName(error))
      return { kind: 'retry', code: nearAccessKeyErrorName(error) }
    }
    if (result.status === 'confirmed')
      return op.action === 'delete' ? { kind: 'absent' } : { kind: 'present' }
    if (!result.code) return { kind: 'retry' }
    if (result.code === 'cancelled') return { kind: 'cancelled' }
    if (result.code === 'rpc-failed' || result.code === 'confirmation-timeout') {
      logNearAccessKeyFailure('broadcast', result.code)
      return { kind: 'retry', code: result.code }
    }
    const again = await deps.chain.readKeys({ nearAccountId: op.nearAccountId, signal })
    if (again.status === 'unavailable') return { kind: 'retry', code: 'rpc-failed' }
    const freshKeys = again.keys ?? []
    const targetOnChain = again.status === 'ready' && chainHasFullAccess(freshKeys, op.publicKey)
    if (result.code === 'access-key-not-found') {
      if (op.action === 'add' && targetOnChain) return { kind: 'present' }
      if (op.action === 'delete' && (again.status === 'missing' || !targetOnChain)) {
        return { kind: 'absent' }
      }
      if (again.status === 'ready' && chainHasFullAccess(freshKeys, op.signingPublicKey)) {
        return { kind: 'retry', code: 'access-key-not-found' }
      }
      return { kind: 'fail', code: 'access-key-not-found' }
    }
    if (op.action === 'add') {
      return targetOnChain ? { kind: 'present' } : { kind: 'fail', code: result.code }
    }
    return targetOnChain ? { kind: 'fail', code: result.code } : { kind: 'absent' }
  }

  async function completeAdd(op: NearAccessKeyOp): Promise<void> {
    const catalog = await deps.keys.readAll()
    const record = catalog.records.find(
      item => sameAccount(item, op) && sameNearKey(item.publicKey, op.publicKey)
    )
    if (!record) throw new NearAccessKeyRequestError('save-failed')
    const rewritten =
      op.rewriteNearAccountId === null
        ? record
        : replaceNearAccount(record, op.rewriteNearAccountId)
    await saveRecord(withAddedAt(rewritten, record.addedAt ?? now()))
    if (op.setPrimary) {
      await deps.keys.setPrimary(op.walletId, op.accountId, op.chainId, record.publicKey)
    }
  }

  async function applyRevoke(op: NearAccessKeyOp): Promise<void> {
    const catalog = await deps.keys.readAll()
    for (const record of catalog.records) {
      if (record.chainId !== op.chainId || !sameNearKey(record.publicKey, op.publicKey)) continue
      const current = sameAccount(record, op)
      if (!current && record.nearAccountId !== op.nearAccountId) continue
      await dropAbsentRecord(record, current ? op.keyDomainId : record.walletId)
    }
  }

  async function rollback(op: NearAccessKeyOp): Promise<void> {
    if (op.rollback === 'none' || op.rollback === 'keep-record') return
    const catalog = await deps.keys.readAll()
    const record = catalog.records.find(
      item => sameAccount(item, op) && sameNearKey(item.publicKey, op.publicKey)
    )
    if (!record || record.addedAt !== undefined) return
    await deps.keys.deleteRecord(
      record.walletId,
      record.accountId,
      record.chainId,
      record.publicKey
    )
    // The confirmation draft still owns this phrase, so a failed add can be submitted again.
    if (op.rollback === 'new-attached' && op.attachmentId && !draftOwnsAttachment(op)) {
      await deleteAttachment(op.keyDomainId, op.accountId, op.attachmentId)
    }
  }

  function draftOwnsAttachment(op: NearAccessKeyOp): boolean {
    if (!op.attachmentId) return false
    const scope = { network: op.network, walletId: op.walletId, accountId: op.accountId }
    return deps.drafts.forScope(scope).some(item => item.attachmentId === op.attachmentId)
  }

  function discardConfirmedDraft(op: NearAccessKeyOp): void {
    if (op.action !== 'add' || !op.attachmentId) return
    const scope = { network: op.network, walletId: op.walletId, accountId: op.accountId }
    for (const item of deps.drafts.forScope(scope)) {
      if (item.attachmentId === op.attachmentId) deps.drafts.discard(scope, item.draftId)
    }
  }

  async function reconcile(
    account: NearAccessKeyAccountContext,
    keys: readonly NearChainAccessKey[]
  ): Promise<void> {
    const catalog = await deps.keys.readAll()
    const prepared = await deps.ops.prepared()
    for (const record of catalog.records) {
      if (record.chainId !== account.chainId) continue
      const current = sameAccount(record, account)
      if (!current && record.nearAccountId !== account.nearAccountId) continue
      if (
        prepared.some(
          op => op.chainId === record.chainId && sameNearKey(op.publicKey, record.publicKey)
        )
      ) {
        continue
      }
      const present = chainListsKey(keys, record.publicKey)
      const onThisAccount = chainHasFullAccess(keys, record.publicKey)
      if (present && onThisAccount && (current || record.addedAt === undefined)) {
        const rebound =
          current && record.nearAccountId !== account.nearAccountId
            ? replaceNearAccount(record, account.nearAccountId)
            : record
        if (rebound !== record || record.addedAt === undefined) {
          await saveRecord(withAddedAt(rebound, record.addedAt ?? now()))
        }
      } else if (!present && current && droppedWhenAbsent(record, account.nearAccountId)) {
        await dropAbsentRecord(record, account.keyDomainId)
      }
    }
    await ensurePrimary(account, keys)
  }

  async function dropAbsentRecord(record: NearAccessKeyRecord, keyDomainId: string): Promise<void> {
    await deps.keys.deleteRecord(
      record.walletId,
      record.accountId,
      record.chainId,
      record.publicKey
    )
    if (record.signer.kind === 'attached-key') {
      await deleteAttachment(keyDomainId, record.accountId, record.signer.attachmentId)
    }
  }

  async function signingOp(
    account: NearAccessKeyAccountContext,
    record: NearAccessKeyRecord,
    action: 'add' | 'delete',
    extra: {
      readonly setPrimary: boolean
      readonly rollback: NearAccessKeyOpRollback
      readonly rewriteNearAccountId: string | null
      readonly attachmentId: string | null
    },
    signing: OnChainSigningKey | null
  ): Promise<string> {
    return begin({
      network: account.network,
      walletId: account.walletId,
      accountId: account.accountId,
      chainId: account.chainId,
      keyDomainId: account.keyDomainId,
      nearAccountId: account.nearAccountId,
      publicKey: record.publicKey,
      scheme: record.scheme,
      action,
      setPrimary: extra.setPrimary,
      rewriteNearAccountId: extra.rewriteNearAccountId,
      rollback: extra.rollback,
      attachmentId: extra.attachmentId,
      ...signingFields(account, signing, record.publicKey),
      targetAccountIndex: targetIndex(account, record.signer)
    })
  }

  async function importMnemonic(
    account: NearAccessKeyAccountContext,
    phrase: string,
    walletPassword: string
  ): Promise<{ readonly publicKey: string }> {
    await password(account, walletPassword)
    const chain = await chainFor(account)
    let derived: readonly NearAccessKeyImportedMaterial[]
    try {
      derived = await deps.crypto.importMnemonic({
        password: walletPassword,
        mnemonic: phrase,
        chainId: account.chainId
      })
    } catch (error) {
      if (error instanceof NearAccessKeyRequestError) throw error
      throw new NearAccessKeyRequestError('invalid-private-key')
    }
    const imported = derived.find(item => chainHasFullAccess(chain.keys, item.publicKey))
    if (!imported) throw new NearAccessKeyRequestError('key-not-on-account')
    return saveImportedKey(account, imported, walletPassword, phrase, chain.keys)
  }

  async function saveImportedKey(
    account: NearAccessKeyAccountContext,
    imported: NearAccessKeyImportedMaterial,
    walletPassword: string,
    phrase: string | null,
    chainKeys: readonly NearChainAccessKey[]
  ): Promise<{ readonly publicKey: string }> {
    const scope = await deps.keys.readScope(keyScope(account))
    if (
      scope.records.some(
        record =>
          sameNearKey(record.publicKey, imported.publicKey) &&
          nearAccessKeySignerCanSign(record.signer)
      )
    ) {
      throw new NearAccessKeyRequestError('already-added')
    }
    if (await deps.ops.preparedFor(account.network, account.walletId, account.accountId)) {
      throw new NearAccessKeyRequestError('operation-in-progress')
    }
    if (account.credentialGenerationId.length === 0) {
      throw new NearAccessKeyRequestError('save-failed')
    }
    const attachmentId = `attached:${crypto.randomUUID()}`
    await enqueue(scopeOf(account), async () => {
      if (await deps.ops.preparedFor(account.network, account.walletId, account.accountId)) {
        throw new NearAccessKeyRequestError('operation-in-progress')
      }
      try {
        await saveNearAttachedKeySlot({
          store: deps.slots,
          password: walletPassword,
          keyDomainId: account.keyDomainId,
          accountId: account.accountId,
          attachmentId,
          credentialGenerationId: account.credentialGenerationId,
          scheme: imported.scheme,
          origin: 'imported',
          publicKey: imported.publicKey,
          vault: imported.vault,
          ...(phrase ? { recoveryPhrase: phrase } : {})
        })
      } catch {
        throw new NearAccessKeyRequestError('save-failed')
      }
      try {
        await saveRecord(
          withAddedAt(
            buildRecord(account, {
              scheme: imported.scheme,
              publicKey: imported.publicKey,
              publicKeyHash:
                imported.publicKeyHash ?? publicKeyHash(imported.scheme, imported.publicKey),
              signer: { kind: 'attached-key', attachmentId, origin: 'imported' },
              nearAccountId: account.nearAccountId
            }),
            now()
          )
        )
      } catch (error) {
        await deleteAttachment(account.keyDomainId, account.accountId, attachmentId)
        throw error
      }
      await ensurePrimary(account, chainKeys)
    })
    return { publicKey: imported.publicKey }
  }

  async function ensurePrimary(
    account: NearAccessKeyAccountContext,
    chainKeys: readonly NearChainAccessKey[]
  ): Promise<void> {
    const scope = await deps.keys.readScope(keyScope(account))
    if (scope.primaryPublicKey !== null) return
    const publicKey = chooseNearAutoPrimary(scope.records, chainKeys)
    if (publicKey === null) return
    await deps.keys.setPrimary(account.walletId, account.accountId, account.chainId, publicKey)
  }

  return {
    async list(input: {
      readonly walletId: string
      readonly accountId: string
    }): Promise<NearAccessKeyListResult> {
      const account = await requireAccount(input)
      await sweepDrafts()
      await sweepUnreferencedSlots()
      const chain = await chainFor(account)
      if (chain.status === 'ready') await reconcile(account, chain.keys)
      const listed = await optionsFor(account, chain)
      const { views } = await viewsFor(account, chain.keys)
      const labelScope = {
        network: account.network,
        walletId: account.walletId,
        accountId: account.accountId
      }
      const labels = await readNearAccessKeyLabels(labelScope).catch(
        (): Readonly<Record<string, NearAccessKeyLabelEntry>> => ({})
      )
      const fullAccess = views.filter(view => view.permission === 'full-access')
      let blocks: Readonly<Record<string, number>> = {}
      if (
        deps.readAccountKeyBlocks &&
        fullAccess.some(view => labels[view.publicKey]?.ordinal === undefined)
      ) {
        try {
          blocks = await deps.readAccountKeyBlocks({
            network: account.network,
            accountId: account.nearAccountId
          })
        } catch {
          blocks = {}
        }
      }
      await rememberNearAccessKeyOrdinals(
        labelScope,
        orderNearAccessKeyPublicKeys(
          fullAccess.map(view => ({
            publicKey: view.publicKey,
            primary: view.primary,
            addedAt: view.localRecord?.addedAt ?? null,
            onDevice: view.presence !== 'not-on-device',
            createdBlock: nearAccessKeyCreatedBlock({
              publicKey: view.publicKey,
              blocks,
              chainKeys: chain.keys
            }),
            ordinal: labels[view.publicKey]?.ordinal ?? null
          }))
        )
      ).catch(() => undefined)
      const slots = await deps.slots.listByKeyDomain(account.keyDomainId)
      const catalog = await deps.keys.readAll()
      void enqueue(scopeOf(account), async () => {
        const op = await deps.ops.preparedFor(account.network, account.walletId, account.accountId)
        if (op) await settle(op.opId)
      })
      return {
        views: views.map(view =>
          Object.freeze({
            ...view,
            hasRecoveryPhrase: recoveryPhraseAvailable(view, account, slots)
          })
        ),
        securityStatus: nearSecurityStatus(chain.keys),
        addOptions: listed.availability,
        balanceCoversAdd: chain.status === 'ready' && chain.balanceCoversAdd,
        accountOnChain: chain.status === 'ready',
        otherWalletPrimaryPublicKeys: otherPrimaryKeys(catalog, account, chain.keys)
      }
    },

    async createDraft(input: {
      readonly walletId: string
      readonly accountId: string
      readonly scheme: NearAccessKeyScheme
    }): Promise<{
      readonly draftId: string
      readonly words: readonly string[]
      readonly confirmIndexes: readonly [number, number]
      readonly publicKey: string
    }> {
      const account = await requireAccount(input)
      rejectPea(account)
      const chain = await chainFor(account)
      requireAddFunding(chain)
      const listed = await optionsFor(account, chain)
      if (!listed.availability.available)
        throw new NearAccessKeyRequestError(listed.availability.reason)
      if (
        !listed.availability.options.some(
          option => option.scheme === input.scheme && option.source === 'new-mnemonic'
        )
      ) {
        throw new NearAccessKeyRequestError('source-unavailable')
      }
      if (await deps.ops.preparedFor(account.network, account.walletId, account.accountId)) {
        throw new NearAccessKeyRequestError('operation-in-progress')
      }
      await onChainSigner(account, chain.keys)
      if (account.credentialGenerationId.length === 0)
        throw new NearAccessKeyRequestError('save-failed')
      let sessionPassword: string
      try {
        sessionPassword = await deps.crypto.readSessionPassword()
      } catch {
        throw new NearAccessKeyRequestError('locked')
      }
      let material: {
        readonly words: string
        readonly publicKey: string
        readonly vault: RawEncryptedVault
      }
      try {
        material = await deps.crypto.createAttachedKey({
          password: sessionPassword,
          scheme: input.scheme,
          chainId: account.chainId
        })
      } catch (error) {
        if (error instanceof NearAccessKeyRequestError) throw error
        throw new NearAccessKeyRequestError('internal')
      }
      const words = material.words.trim().split(' ')
      if (words.length !== 24 || words.some(word => word.length === 0)) {
        throw new NearAccessKeyRequestError('internal')
      }
      const attachmentId = `attached:${crypto.randomUUID()}`
      const previous = deps.drafts.forScope(account)
      const draftId = `draft:${crypto.randomUUID()}`
      const confirmIndexes = chooseConfirmIndexes()
      deps.drafts.put({
        draftId,
        network: account.network,
        walletId: account.walletId,
        accountId: account.accountId,
        chainId: account.chainId,
        keyDomainId: account.keyDomainId,
        credentialGenerationId: account.credentialGenerationId,
        scheme: input.scheme,
        words,
        confirmIndexes,
        publicKey: material.publicKey,
        attachmentId,
        expiresAt: now() + deps.drafts.ttlMs
      })
      try {
        await saveNearAttachedKeySlot({
          store: deps.slots,
          password: sessionPassword,
          keyDomainId: account.keyDomainId,
          accountId: account.accountId,
          attachmentId,
          credentialGenerationId: account.credentialGenerationId,
          scheme: input.scheme,
          origin: 'generated',
          publicKey: material.publicKey,
          vault: material.vault,
          recoveryPhrase: words.join(' ')
        })
      } catch {
        deps.drafts.discard(account, draftId)
        throw new NearAccessKeyRequestError('save-failed')
      }
      for (const old of previous) {
        deps.drafts.discard(account, old.draftId)
        await dropDraft(old)
      }
      return { draftId, words, confirmIndexes, publicKey: material.publicKey }
    },

    async discardDraft(input: {
      readonly walletId: string
      readonly accountId: string
      readonly draftId: string
    }): Promise<{ readonly discarded: true }> {
      const account = await requireAccount(input)
      rejectPea(account)
      const draft = deps.drafts.discard(account, input.draftId)
      if (!draft) throw new NearAccessKeyRequestError('draft-not-found')
      await dropDraft(draft)
      return { discarded: true }
    },

    async add(input: {
      readonly walletId: string
      readonly accountId: string
      readonly password: string
      readonly source: 'wallet-seed' | 'draft'
      readonly draftId?: string
      readonly answers?: readonly [string, string]
      readonly confirmIndexes?: readonly [number, number]
    }): Promise<{ readonly opId: string }> {
      const account = await requireAccount(input)
      rejectPea(account)
      let requestedExpired = false
      for (const item of deps.drafts.sweepExpired()) {
        if (
          input.source === 'draft' &&
          item.draftId === input.draftId &&
          sameAccount(item, account)
        ) {
          requestedExpired = true
        }
        await dropDraft(item)
      }
      if (requestedExpired) throw new NearAccessKeyRequestError('draft-expired')
      const chain = await chainFor(account)
      requireAddFunding(chain)
      const listed = await optionsFor(account, chain)
      if (input.source === 'wallet-seed') {
        if (input.draftId !== undefined) {
          throw new NearAccessKeyRequestError('invalid-message')
        }
        if (!listed.availability.available)
          throw new NearAccessKeyRequestError(listed.availability.reason)
        if (!listsAddSource(listed.availability.options, 'wallet-seed') || !listed.derived) {
          throw new NearAccessKeyRequestError('source-unavailable')
        }
        const onChain = chainHasFullAccess(chain.keys, listed.derived.publicKey)
        const signing = onChain ? null : await onChainSigner(account, chain.keys)
        await password(account, input.password)
        const phrase = await walletPhrase(deps.crypto, account, input.password)
        if (
          !input.answers ||
          !input.confirmIndexes ||
          !phraseAnswersMatch(phrase, input.confirmIndexes, input.answers)
        ) {
          throw new NearAccessKeyRequestError(
            input.answers && input.confirmIndexes ? 'confirmation-mismatch' : 'invalid-message'
          )
        }
        const scope = await deps.keys.readScope(keyScope(account))
        const existing = scope.records.find(record =>
          sameNearKey(record.publicKey, listed.derived?.publicKey ?? '')
        )
        const rollback: NearAccessKeyOpRollback = existing ? 'keep-record' : 'new-record'
        if (!existing) {
          await saveRecord(
            buildRecord(account, {
              scheme: 'ml-dsa-65',
              publicKey: listed.derived.publicKey,
              publicKeyHash: listed.derived.publicKeyHash,
              signer: { kind: 'wallet-seed', accountIndex: account.accountIndex },
              nearAccountId: account.nearAccountId
            })
          )
        }
        const record =
          existing ??
          buildRecord(account, {
            scheme: 'ml-dsa-65',
            publicKey: listed.derived.publicKey,
            publicKeyHash: listed.derived.publicKeyHash,
            signer: { kind: 'wallet-seed', accountIndex: account.accountIndex },
            nearAccountId: account.nearAccountId
          })
        const opId = await signingOp(
          account,
          record,
          'add',
          {
            setPrimary: false,
            rollback,
            rewriteNearAccountId: null,
            attachmentId: null
          },
          signing
        )
        return { opId }
      }
      if (!input.draftId || !input.answers) throw new NearAccessKeyRequestError('invalid-message')
      const draft = deps.drafts.read(account, input.draftId)
      if (!draft) throw new NearAccessKeyRequestError('draft-not-found')
      if (draft.expiresAt <= now()) {
        deps.drafts.discard(account, draft.draftId)
        await dropDraft(draft)
        throw new NearAccessKeyRequestError('draft-expired')
      }
      const onChain = chainHasFullAccess(chain.keys, draft.publicKey)
      if (!onChain && !listed.availability.available) {
        throw new NearAccessKeyRequestError(listed.availability.reason)
      }
      if (
        !onChain &&
        !listed.availability.options.some(
          option => option.scheme === draft.scheme && option.source === 'new-mnemonic'
        )
      ) {
        throw new NearAccessKeyRequestError('source-unavailable')
      }
      const signing = onChain ? null : await onChainSigner(account, chain.keys)
      await password(account, input.password)
      if (!answersMatch(draft, input.answers))
        throw new NearAccessKeyRequestError('confirmation-mismatch')
      const record = buildRecord(account, {
        scheme: draft.scheme,
        publicKey: draft.publicKey,
        publicKeyHash: publicKeyHash(draft.scheme, draft.publicKey),
        signer: { kind: 'attached-key', attachmentId: draft.attachmentId, origin: 'generated' },
        nearAccountId: account.nearAccountId
      })
      await saveRecord(record)
      const opId = await signingOp(
        account,
        record,
        'add',
        {
          setPrimary: false,
          rollback: 'new-attached',
          rewriteNearAccountId: null,
          attachmentId: draft.attachmentId
        },
        signing
      )
      return { opId }
    },

    async importKey(input: {
      readonly walletId: string
      readonly accountId: string
      readonly privateKey: string
      readonly password: string
    }): Promise<{ readonly publicKey: string }> {
      const account = await requireAccount(input)
      rejectPea(account)
      const phrase = mnemonicPhrase(input.privateKey)
      if (phrase) return importMnemonic(account, phrase, input.password)
      const detected = detectPrivateKeyImport(input.privateKey)
      if (detected?.format !== 'near-ed25519' && detected?.format !== 'near-ml-dsa-65') {
        throw new NearAccessKeyRequestError('invalid-private-key')
      }
      await password(account, input.password)
      const chain = await chainFor(account)
      let imported: NearAccessKeyImportedMaterial
      try {
        imported = await deps.crypto.importPrivateKey({
          walletId: account.walletId,
          password: input.password,
          privateKey: input.privateKey,
          chainId: account.chainId
        })
      } catch (error) {
        if (error instanceof NearAccessKeyRequestError) throw error
        throw new NearAccessKeyRequestError('invalid-private-key')
      }
      if (!chainHasFullAccess(chain.keys, imported.publicKey)) {
        throw new NearAccessKeyRequestError('key-not-on-account')
      }
      return saveImportedKey(account, imported, input.password, null, chain.keys)
    },

    async verifyPassword(input: {
      readonly walletId: string
      readonly accountId: string
      readonly password: string
    }): Promise<{ readonly verified: true }> {
      const account = await requireAccount(input)
      rejectPea(account)
      await password(account, input.password)
      return { verified: true }
    },

    async importHardware(input: {
      readonly walletId: string
      readonly accountId: string
      readonly publicKey: string
      readonly derivationPath: string
      readonly password: string
    }): Promise<{ readonly publicKey: string }> {
      const account = await requireAccount(input)
      rejectPea(account)
      const publicKey = readHardwarePublicKey(input.publicKey)
      const signer = readHardwareSigner(input.derivationPath)
      await password(account, input.password)
      const chain = await chainFor(account)
      if (!chainHasFullAccess(chain.keys, publicKey)) {
        throw new NearAccessKeyRequestError('key-not-on-account')
      }
      const scope = await deps.keys.readScope(keyScope(account))
      if (scope.records.some(record => sameNearKey(record.publicKey, publicKey))) {
        throw new NearAccessKeyRequestError('already-added')
      }
      if (await deps.ops.preparedFor(account.network, account.walletId, account.accountId)) {
        throw new NearAccessKeyRequestError('operation-in-progress')
      }
      await enqueue(scopeOf(account), async () => {
        if (await deps.ops.preparedFor(account.network, account.walletId, account.accountId)) {
          throw new NearAccessKeyRequestError('operation-in-progress')
        }
        await saveRecord(
          withAddedAt(
            buildRecord(account, {
              scheme: 'ed25519',
              publicKey,
              signer,
              nearAccountId: account.nearAccountId
            }),
            now()
          )
        )
      })
      return { publicKey }
    },

    async addHardware(input: {
      readonly walletId: string
      readonly accountId: string
      readonly publicKey: string
      readonly derivationPath: string
      readonly password: string
    }): Promise<{ readonly opId: string }> {
      const account = await requireAccount(input)
      rejectPea(account)
      const publicKey = readHardwarePublicKey(input.publicKey)
      const signer = readHardwareSigner(input.derivationPath)
      const chain = await chainFor(account)
      requireAddFunding(chain)
      if (chainHasFullAccess(chain.keys, publicKey)) {
        throw new NearAccessKeyRequestError('already-added')
      }
      const signing = await onChainSigner(account, chain.keys)
      await password(account, input.password)
      const scope = await deps.keys.readScope(keyScope(account))
      if (scope.records.some(record => sameNearKey(record.publicKey, publicKey))) {
        throw new NearAccessKeyRequestError('already-added')
      }
      if (await deps.ops.preparedFor(account.network, account.walletId, account.accountId)) {
        throw new NearAccessKeyRequestError('operation-in-progress')
      }
      const record = buildRecord(account, {
        scheme: 'ed25519',
        publicKey,
        signer,
        nearAccountId: account.nearAccountId
      })
      await saveRecord(record)
      const opId = await signingOp(
        account,
        record,
        'add',
        {
          setPrimary: false,
          rollback: 'new-record',
          rewriteNearAccountId: null,
          attachmentId: null
        },
        signing
      )
      return { opId }
    },

    async exportKey(input: {
      readonly walletId: string
      readonly accountId: string
      readonly publicKey: string
      readonly password: string
    }): Promise<{ readonly privateKey: string }> {
      const account = await requireAccount(input)
      rejectSecrets(account)
      const scope = await deps.keys.readScope(keyScope(account))
      const record = scope.records.find(item => sameNearKey(item.publicKey, input.publicKey))
      if (!record || !nearAccessKeySignerCanSign(record.signer)) {
        throw new NearAccessKeyRequestError('not-signable')
      }
      await password(account, input.password)
      if (await deps.ops.preparedFor(account.network, account.walletId, account.accountId)) {
        throw new NearAccessKeyRequestError('operation-in-progress')
      }
      try {
        const privateKey = await deps.crypto.exportPrivateKey({
          walletId: account.walletId,
          accountId: account.accountId,
          chainId: account.chainId,
          password: input.password,
          record,
          accountIndex: targetIndex(account, record.signer)
        })
        return { privateKey }
      } catch (error) {
        if (error instanceof NearAccessKeyRequestError) throw error
        throw new NearAccessKeyRequestError('not-signable')
      }
    },

    async previewWalletPhrase(input: {
      readonly walletId: string
      readonly accountId: string
    }): Promise<{
      readonly words: readonly string[]
      readonly confirmIndexes: readonly [number, number]
      readonly publicKey: string
    }> {
      const account = await requireAccount(input)
      rejectSecrets(account)
      const chain = await chainFor(account)
      const listed = await optionsFor(account, chain)
      if (!listed.availability.available)
        throw new NearAccessKeyRequestError(listed.availability.reason)
      if (!listsAddSource(listed.availability.options, 'wallet-seed')) {
        throw new NearAccessKeyRequestError('source-unavailable')
      }
      let sessionPassword: string
      try {
        sessionPassword = await deps.crypto.readSessionPassword()
      } catch {
        throw new NearAccessKeyRequestError('locked')
      }
      const words = await walletPhrase(deps.crypto, account, sessionPassword)
      if (words.length !== 24 || !listed.derived) {
        throw new NearAccessKeyRequestError('source-unavailable')
      }
      return {
        words,
        confirmIndexes: chooseConfirmIndexes(words.length),
        publicKey: listed.derived.publicKey
      }
    },

    async exportPhrase(input: {
      readonly walletId: string
      readonly accountId: string
      readonly publicKey: string
      readonly password: string
    }): Promise<{ readonly words: readonly string[] }> {
      const account = await requireAccount(input)
      rejectSecrets(account)
      const scope = await deps.keys.readScope(keyScope(account))
      const record = scope.records.find(item => sameNearKey(item.publicKey, input.publicKey))
      if (!record || !nearAccessKeySignerCanSign(record.signer)) {
        throw new NearAccessKeyRequestError('not-signable')
      }
      await password(account, input.password)
      const signer = record.signer
      if (signer.kind === 'attached-key') {
        const slots = await deps.slots.listByKeyDomain(account.keyDomainId)
        const slot = slots.find(
          item =>
            item.accountId === account.accountId &&
            item.attachmentId === signer.attachmentId &&
            sameNearKey(item.publicKey, record.publicKey)
        )
        if (!slot) throw new NearAccessKeyRequestError('not-signable')
        const phrase = await readSlotPhrase(slot, input.password)
        return { words: phrase.split(' ') }
      }
      if (
        signer.kind !== 'account' &&
        signer.kind !== 'wallet-seed' &&
        signer.kind !== 'mnemonic-vault'
      ) {
        throw new NearAccessKeyRequestError('not-signable')
      }
      return { words: await walletPhrase(deps.crypto, account, input.password) }
    },

    async setPrimary(input: {
      readonly walletId: string
      readonly accountId: string
      readonly publicKey: string
      readonly password: string
    }): Promise<{ readonly primaryPublicKey: string } | { readonly opId: string }> {
      const account = await requireAccount(input)
      rejectPea(account)
      const chain = await chainFor(account)
      const { views } = await viewsFor(account, chain.keys)
      const view = findView(views, input.publicKey)
      const record = view?.localRecord ?? null
      if (!view || !record || !nearAccessKeySignerCanSign(record.signer)) {
        throw new NearAccessKeyRequestError('not-signable')
      }
      const onChain = chainHasFullAccess(chain.keys, record.publicKey)
      const signing = onChain ? null : await onChainSigner(account, chain.keys)
      if (!onChain) {
        requireAddFunding(chain)
        const listed = await optionsFor(account, chain)
        if (!listed.availability.available)
          throw new NearAccessKeyRequestError(listed.availability.reason)
      }
      await password(account, input.password)
      if (await deps.ops.preparedFor(account.network, account.walletId, account.accountId)) {
        throw new NearAccessKeyRequestError('operation-in-progress')
      }
      if (onChain) {
        await enqueue(scopeOf(account), async () => {
          if (await deps.ops.preparedFor(account.network, account.walletId, account.accountId)) {
            throw new NearAccessKeyRequestError('operation-in-progress')
          }
          try {
            await deps.keys.setPrimary(
              account.walletId,
              account.accountId,
              account.chainId,
              record.publicKey
            )
          } catch {
            throw new NearAccessKeyRequestError('save-failed')
          }
        })
        return { primaryPublicKey: record.publicKey }
      }
      const opId = await signingOp(
        account,
        record,
        'add',
        {
          setPrimary: true,
          rollback: 'keep-record',
          rewriteNearAccountId: rewriteNearAccountId(account, record),
          attachmentId: record.signer.kind === 'attached-key' ? record.signer.attachmentId : null
        },
        signing
      )
      return { opId }
    },

    async revoke(input: {
      readonly walletId: string
      readonly accountId: string
      readonly publicKey: string
      readonly password: string
    }): Promise<{ readonly opId: string }> {
      const account = await requireAccount(input)
      rejectPea(account)
      if (account.walletKind === 'hardware' || account.management === 'hardware') {
        throw new NearAccessKeyRequestError('hardware')
      }
      const chain = await chainFor(account)
      const { views } = await viewsFor(account, chain.keys)
      const view = findView(views, input.publicKey)
      if (!view) throw new NearAccessKeyRequestError('key-not-found')
      if (!view.revoke.allowed) throw new NearAccessKeyRequestError(view.revoke.reason)
      const signing = await onChainSigner(account, chain.keys)
      await password(account, input.password)
      const targetPublicKey = await deleteTargetPublicKey(account, view)
      const record = view.localRecord
      const opId = await begin({
        network: account.network,
        walletId: account.walletId,
        accountId: account.accountId,
        chainId: account.chainId,
        keyDomainId: account.keyDomainId,
        nearAccountId: account.nearAccountId,
        publicKey: targetPublicKey,
        scheme: record?.scheme ?? (view.scheme === 'secp256k1' ? 'ed25519' : view.scheme),
        action: 'delete',
        setPrimary: false,
        rewriteNearAccountId: null,
        rollback: 'none',
        attachmentId: record?.signer.kind === 'attached-key' ? record.signer.attachmentId : null,
        ...signingFields(account, signing, targetPublicKey),
        targetAccountIndex: record ? targetIndex(account, record.signer) : 0
      })
      return { opId }
    },

    async opStatus(input: {
      readonly walletId: string
      readonly accountId: string
      readonly opId: string
    }): Promise<{
      readonly opId: string
      readonly status: 'pending' | 'confirmed' | 'failed' | 'cancelled'
      readonly failureCode?: string
    }> {
      const account = await requireAccount(input)
      let op = await deps.ops.read(input.opId)
      if (!op || !sameAccount(op, account)) throw new NearAccessKeyRequestError('op-not-found')
      if (op.phase === 'prepared') {
        const opId = op.opId
        await enqueue(scopeOf(account), () => settle(opId))
        op = (await deps.ops.read(opId)) ?? op
      }
      return {
        opId: op.opId,
        status: op.phase === 'prepared' ? 'pending' : op.phase,
        ...(op.failureCode === undefined ? {} : { failureCode: op.failureCode })
      }
    },

    cancel(): void {
      for (const controller of controllers) controller.abort()
      const drafts = deps.drafts.discardAll()
      void finishCancel(drafts)
    },

    async resume(): Promise<void> {
      await sweepUnreferencedSlots()
      const network = await deps.directory.currentNetwork()
      const ops = await deps.ops.prepared()
      await Promise.all(
        ops.map(op =>
          enqueue(scopeOf(op), async () => {
            if (op.network !== network) return
            await settle(op.opId)
          }).catch(() => undefined)
        )
      )
    },

    async idle(): Promise<void> {
      for (let attempt = 0; attempt < 10; attempt += 1) {
        const pending = [...tails.values()]
        if (pending.length === 0) return
        await Promise.all(pending)
        const after = [...tails.values()]
        if (
          after.length === pending.length &&
          after.every((item, index) => item === pending[index])
        )
          return
      }
    }
  }

  async function finishCancel(drafts: readonly NearAccessKeyDraft[]): Promise<void> {
    for (const draft of drafts) await dropDraft(draft)
    await sweepUnreferencedSlots()
  }
}

export type NearAccessKeyService = ReturnType<typeof createNearAccessKeyService>

function executionInput(op: NearAccessKeyOp): NearAccessKeyExecutionInput {
  const base = {
    chainId: op.chainId,
    nearAccountId: op.nearAccountId,
    keyDomainId: op.keyDomainId,
    signing: { accountIndex: op.signingAccountIndex, publicKey: op.signingPublicKey }
  }
  if (op.action === 'delete') return { ...base, operation: 'delete', targetPublicKey: op.publicKey }
  return {
    ...base,
    operation: 'add',
    target: { publicKey: op.publicKey, accountIndex: op.targetAccountIndex }
  }
}

function buildRecord(
  account: NearAccessKeyAccountContext,
  input: {
    readonly scheme: NearAccessKeyScheme
    readonly publicKey: string
    readonly publicKeyHash?: string
    readonly signer: NearAccessKeySigner
    readonly nearAccountId: string
  }
): NearAccessKeyRecord {
  const owner = {
    walletId: account.walletId,
    accountId: account.accountId,
    chainId: account.chainId,
    nearAccountId: input.nearAccountId,
    signer: input.signer
  }
  if (input.scheme === 'ed25519') return { ...owner, scheme: 'ed25519', publicKey: input.publicKey }
  return {
    ...owner,
    scheme: 'ml-dsa-65',
    publicKey: input.publicKey,
    publicKeyHash: input.publicKeyHash ?? publicKeyHash('ml-dsa-65', input.publicKey) ?? ''
  }
}

function withAddedAt(
  record: NearAccessKeyRecord,
  addedAt: number | undefined
): NearAccessKeyRecord {
  const nearAccountId = record.nearAccountId
  if (record.scheme === 'ed25519') {
    return {
      walletId: record.walletId,
      accountId: record.accountId,
      chainId: record.chainId,
      nearAccountId,
      scheme: 'ed25519',
      publicKey: record.publicKey,
      signer: record.signer,
      ...(addedAt === undefined ? {} : { addedAt })
    }
  }
  return {
    walletId: record.walletId,
    accountId: record.accountId,
    chainId: record.chainId,
    nearAccountId,
    scheme: 'ml-dsa-65',
    publicKey: record.publicKey,
    publicKeyHash: record.publicKeyHash,
    signer: record.signer,
    ...(addedAt === undefined ? {} : { addedAt })
  }
}

function replaceNearAccount(
  record: NearAccessKeyRecord,
  nearAccountId: string
): NearAccessKeyRecord {
  return withAddedAt({ ...record, nearAccountId }, record.addedAt)
}

function rewriteNearAccountId(
  account: NearAccessKeyAccountContext,
  record: NearAccessKeyRecord
): string | null {
  if (account.walletKind !== 'mnemonic-24') return null
  if (record.scheme !== 'ed25519' || record.signer.kind !== 'account') return null
  if (!IMPLICIT_NEAR_ACCOUNT_ID.test(record.nearAccountId)) return null
  if (record.nearAccountId === account.nearAccountId) return null
  return account.nearAccountId
}

function publicKeyHash(scheme: NearAccessKeyScheme, publicKey: string): string | undefined {
  if (scheme !== 'ml-dsa-65') return undefined
  const parsed = parseNearAnyPublicKey(publicKey)
  if (parsed.scheme !== 'ml-dsa-65') throw new NearAccessKeyRequestError('internal')
  return parsed.publicKeyHash
}

function keyScope(account: NearAccessKeyAccountContext) {
  return {
    walletId: account.walletId,
    accountId: account.accountId,
    chainId: account.chainId
  }
}

function signingFields(
  account: NearAccessKeyAccountContext,
  signing: OnChainSigningKey | null,
  fallbackPublicKey: string
): { readonly signingPublicKey: string; readonly signingAccountIndex: number } {
  if (signing) {
    return {
      signingPublicKey: signing.publicKey,
      signingAccountIndex: signingIndex(account, signing.signer)
    }
  }
  const signer = account.signer
  return {
    signingPublicKey: signer?.publicKey ?? fallbackPublicKey,
    signingAccountIndex: signer ? signingIndex(account, signer.signer) : 0
  }
}

function signingIndex(account: NearAccessKeyAccountContext, signer: NearAccessKeySigner): number {
  if (signer.kind === 'attached-key') return 0
  if (signer.kind === 'wallet-seed') return signer.accountIndex
  if (account.walletKind === 'private-key') return 0
  return account.accountIndex
}

function targetIndex(account: NearAccessKeyAccountContext, signer: NearAccessKeySigner): number {
  return signingIndex(account, signer)
}

function sameAccount(
  record: {
    readonly network?: 'mainnet' | 'testnet'
    readonly chainId?: NearAccessKeyChainId
    readonly walletId: string
    readonly accountId: string
  },
  account: {
    readonly network: 'mainnet' | 'testnet'
    readonly chainId: NearAccessKeyChainId
    readonly walletId: string
    readonly accountId: string
  }
): boolean {
  return (
    (record.network === undefined || record.network === account.network) &&
    (record.chainId === undefined || record.chainId === account.chainId) &&
    record.walletId === account.walletId &&
    record.accountId === account.accountId
  )
}

function otherPrimaryKeys(
  catalog: NearAccessKeyCatalog,
  account: NearAccessKeyAccountContext,
  keys: readonly NearChainAccessKey[]
): readonly string[] {
  const warning: string[] = []
  for (const primary of catalog.primaries) {
    if (primary.chainId !== account.chainId) continue
    if (primary.walletId === account.walletId && primary.accountId === account.accountId) continue
    const record = catalog.records.find(
      item =>
        item.walletId === primary.walletId &&
        item.accountId === primary.accountId &&
        item.chainId === primary.chainId &&
        item.publicKey === primary.publicKey
    )
    if (!record) continue
    if (
      record.nearAccountId === account.nearAccountId ||
      keys.some(key => sameNearKey(key.publicKey, record.publicKey))
    ) {
      warning.push(primary.publicKey)
    }
  }
  return Object.freeze(warning)
}

function mnemonicPhrase(value: string): string | null {
  const words = value.trim().toLowerCase().split(/\s+/)
  if ((words.length !== 12 && words.length !== 24) || words.some(word => !/^[a-z]+$/.test(word))) {
    return null
  }
  return words.join(' ')
}

function readHardwarePublicKey(value: string): string {
  try {
    const parsed = readNearChainPublicKey(value)
    if (parsed.form !== 'ed25519') throw new Error('scheme')
    return parsed.publicKey
  } catch (error) {
    if (error instanceof NearAccessKeyRequestError) throw error
    throw new NearAccessKeyRequestError('invalid-private-key')
  }
}

function readHardwareSigner(value: string) {
  try {
    return readLegacyNearAccessKey(value)
  } catch {
    throw new NearAccessKeyRequestError('invalid-message')
  }
}

function recoveryPhraseAvailable(
  view: NearAccessKeyView,
  account: NearAccessKeyAccountContext,
  slots: readonly NearAttachedKeySlotRecord[]
): boolean {
  const signer = view.signer
  if (!signer) return false
  if (signer.kind === 'attached-key') {
    return slots.some(
      slot =>
        slot.accountId === account.accountId &&
        slot.attachmentId === signer.attachmentId &&
        slot.recoveryPhrase !== null &&
        slot.recoveryPhrase.byteLength > 0
    )
  }
  if (
    signer.kind === 'account' ||
    signer.kind === 'wallet-seed' ||
    signer.kind === 'mnemonic-vault'
  ) {
    return account.walletKind === 'mnemonic-12' || account.walletKind === 'mnemonic-24'
  }
  return false
}

function confirmedMlDsaKey(publicKey: string, publicKeyHash: string): string {
  try {
    const parsed = parseNearAnyPublicKey(publicKey)
    if (parsed.scheme === 'ml-dsa-65' && parsed.publicKeyHash === publicKeyHash) {
      return parsed.publicKey
    }
  } catch {
    throw new NearAccessKeyRequestError('hash-only')
  }
  throw new NearAccessKeyRequestError('hash-only')
}

function chainListsKey(keys: readonly NearChainAccessKey[], publicKey: string): boolean {
  return keys.some(key => sameNearKey(key.publicKey, publicKey))
}

function chainHasFullAccess(keys: readonly NearChainAccessKey[], publicKey: string): boolean {
  return keys.some(key => key.permission === 'full-access' && sameNearKey(key.publicKey, publicKey))
}

function chooseNearAutoPrimary(
  records: readonly NearAccessKeyRecord[],
  chainKeys: readonly NearChainAccessKey[]
): string | null {
  const candidates = records
    .filter(
      record =>
        nearAccessKeySignerCanSign(record.signer) && chainHasFullAccess(chainKeys, record.publicKey)
    )
    .sort(compareNearAutoPrimary)
  return candidates[0]?.publicKey ?? null
}

function compareNearAutoPrimary(left: NearAccessKeyRecord, right: NearAccessKeyRecord): number {
  const scheme = autoPrimarySchemeRank(left.scheme) - autoPrimarySchemeRank(right.scheme)
  if (scheme !== 0) return scheme
  const added = compareAddedAt(left.addedAt, right.addedAt)
  if (added !== 0) return added
  if (left.publicKey < right.publicKey) return -1
  if (left.publicKey > right.publicKey) return 1
  return 0
}

function autoPrimarySchemeRank(scheme: NearAccessKeyScheme): number {
  switch (scheme) {
    case 'ml-dsa-65':
      return 0
    case 'ed25519':
      return 1
  }
}

function compareAddedAt(left: number | undefined, right: number | undefined): number {
  if (left === undefined && right === undefined) return 0
  if (left === undefined) return 1
  if (right === undefined) return -1
  return left - right
}

function listsAddSource(options: readonly { readonly source: string }[], source: string): boolean {
  return options.some(option => option.source === source)
}

// addedAt means this key was confirmed on chain. A successful chain read that no
// longer lists it removes the record. A record still bound to another account,
// including the mnemonic's implicit address, is not an unfinished add on this
// account. Attached, hardware, mnemonic-vault, and imported account records are
// removed even without addedAt. Wallet-seed records without addedAt stay only
// while they already name this account.
function droppedWhenAbsent(record: NearAccessKeyRecord, nearAccountId: string): boolean {
  if (record.addedAt !== undefined) return true
  if (record.nearAccountId !== nearAccountId) return true
  const kind = record.signer.kind
  return (
    kind === 'attached-key' ||
    kind === 'hardware' ||
    kind === 'mnemonic-vault' ||
    kind === 'account'
  )
}

function sameNearKey(left: string, right: string): boolean {
  return sameNearChainPublicKey(left, right)
}

function answersMatch(draft: NearAccessKeyDraft, answers: readonly [string, string]): boolean {
  return phraseAnswersMatch(draft.words, draft.confirmIndexes, answers)
}

function phraseAnswersMatch(
  words: readonly string[],
  indexes: readonly [number, number],
  answers: readonly [string, string]
): boolean {
  const [first, second] = indexes
  if (
    !Number.isInteger(first) ||
    !Number.isInteger(second) ||
    first < 0 ||
    second < 0 ||
    first >= words.length ||
    second >= words.length ||
    first === second
  ) {
    return false
  }
  return (
    normalizeWord(answers[0]) === normalizeWord(words[first] ?? '') &&
    normalizeWord(answers[1]) === normalizeWord(words[second] ?? '')
  )
}

async function walletPhrase(
  cryptoPort: NearAccessKeyCryptoPort,
  account: NearAccessKeyAccountContext,
  password: string
): Promise<readonly string[]> {
  let words: readonly string[] | null
  try {
    words = await cryptoPort.readWalletMnemonic({ walletId: account.walletId, password })
  } catch {
    throw new NearAccessKeyRequestError('not-signable')
  }
  if (
    !words ||
    (words.length !== 12 && words.length !== 24) ||
    words.some(word => word.length === 0)
  ) {
    throw new NearAccessKeyRequestError('not-signable')
  }
  return words
}

async function readSlotPhrase(slot: NearAttachedKeySlotRecord, password: string): Promise<string> {
  try {
    const phrase = await openNearAttachedRecoveryPhrase(slot, password)
    if (!phrase) throw new NearAttachedKeySlotError(slot.slotId)
    return phrase
  } catch {
    throw new NearAccessKeyRequestError('not-signable')
  }
}

function normalizeWord(word: string): string {
  return word.trim().toLowerCase()
}

function chooseConfirmIndexes(count = 24): readonly [number, number] {
  const bytes = new Uint8Array(2)
  crypto.getRandomValues(bytes)
  const first = (bytes[0] ?? 0) % count
  let second = (bytes[1] ?? 0) % (count - 1)
  if (second >= first) second += 1
  return first < second ? [first, second] : [second, first]
}

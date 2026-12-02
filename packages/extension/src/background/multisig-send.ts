import { parseAccountSource, type AccountSource } from '@/core/accounts/domain/account-source'
import { parseEnvelope } from '@/core/multisig/messages'
import {
  parseSigningIntentBinding,
  signingIntentBinding,
  isSigningIntentTerminal,
  type SigningIntent,
  type SigningIntentBinding
} from '@/core/multisig/signing-journal'
import {
  parseVaultSendAuthority,
  parseVaultSendPrepare,
  type VaultSendAuthority,
  type VaultSendMethod,
  type VaultSendPrepareRequest,
  type VaultSendProgress,
  type VaultSendSchema
} from '@/core/multisig/send-rpc'
import type {
  SigningWorkerMethod,
  SigningPrepareResponse,
  SigningWorkerProgress
} from '@/core/multisig/signing-worker-rpc'
import type { SigningReviewBinding } from '@/core/multisig/signing-coordinator'
import {
  parseSealedVaultRecord,
  sealedVaultRecordEquals,
  type SealedVaultRecord
} from '@/core/multisig/vault-record'
import type { MultisigGroupRecord } from '@/core/multisig/types'
import { parseRosterManifest } from '@/core/multisig/roster'
import { parseVaultGroupScope } from '@/core/multisig/vault-group-rpc'
import {
  createMultisigTransactionController,
  projectMultisigTransaction
} from './multisig-transaction'
import {
  listFinalizationRecovery,
  isConfirmedFinalizationRecovery,
  type MultisigTransactionJournal
} from '@/lib/multisig-transaction-storage'
import { assertFinalizationBarrierCleared } from '@/lib/multisig-finalization-barrier'
import type { FinalizedMultisigTransaction } from '@/core/multisig/transaction-journal'
import type { MultisigTransactionRecord } from '@/core/multisig/transaction-journal'
import { getRequiredConfirmations } from '@/lib/transaction-status'
import type { MultisigGroupScope } from '@/lib/multisig-group-storage'
import type { SigningJournal } from '@/lib/multisig-signing-storage'
import { isValidMarginalFeeZats, type FeeQuote } from '@/config/fee'
import { parseKeyringCommandBinding, type KeyringCommandBinding } from '@/core/keyring/ports'
import { storageJsonEquals } from '@/lib/storage-json-equality'
import { MultisigSendError, toMultisigSendError } from '@/core/multisig/send-errors'

type CredentialBinding = Extract<KeyringCommandBinding, { readonly kind: 'credential' }>

export interface MultisigSendDeps {
  journal: SigningJournal
  transactions: MultisigTransactionJournal
  verifyFinalizationSnapshot?(input: {
    network: 'mainnet' | 'testnet'
    walletId: string
    accountId: string
    txId: string
    snapshotSha256: string
  }): Promise<void>
  confirmations?(network: 'mainnet' | 'testnet', txId: string): Promise<number | null>
  scheduleMonitor?(): void
  onTransaction?(record: Readonly<MultisigTransactionRecord>): Promise<void>
  onDiagnostic?(stage: 'confirmed_intent_unsettled'): void
  now?: () => number
  /**
   * Proof that a transaction signed at `signedAt` can no longer be mined. Without it a signed
   * intent that never produced a transaction stays a blocker forever.
   */
  hasSignedTransactionExpired?(network: 'mainnet' | 'testnet', signedAt: number): Promise<boolean>
  /**
   * Proof that the transaction signed at `signedAt` is past its expiry and absent from the chain.
   * Without it a submitted transaction that never confirms stays a blocker forever.
   */
  isSignedTransactionAbsent?(
    network: 'mainnet' | 'testnet',
    signedAt: number,
    txId: string
  ): Promise<boolean>
  /** Removes the wallet barrier a failed finalization of this review left behind. */
  releaseFinalizationBarrier?(owner: {
    network: 'mainnet' | 'testnet'
    walletId: string
    accountId: string
    reviewId: string
    sessionId: string
  }): Promise<unknown>
  /** Runs `run` once this wallet's sync is idle and holds new sync runs off until it settles. */
  withSyncPaused?<T>(walletId: string, run: () => Promise<T>): Promise<T>
  withScope<T>(scope: MultisigGroupScope, run: () => Promise<T>): Promise<T>
  readWalletState(): Promise<{
    network: 'mainnet' | 'testnet'
    activeWalletId: string | null
    activeAccountId: string | null
    wallets: readonly {
      id: string
      software: boolean
      accounts: readonly { id: string; source?: unknown }[]
    }[]
  }>
  isUnlocked(): Promise<boolean>
  bindCredential(walletId: string): Promise<boolean>
  getCredentialBinding(walletId: string): Promise<CredentialBinding>
  readRecord(scope: MultisigGroupScope): Promise<SealedVaultRecord | null>
  readGroup(scope: MultisigGroupScope): Promise<MultisigGroupRecord | null>
  readCreationReady(scope: MultisigGroupScope, groupId: string): Promise<boolean>
  getFeeQuote(): Promise<FeeQuote>
  forwardToWorker(
    method: SigningWorkerMethod,
    payload: Readonly<Record<string, unknown>>
  ): Promise<unknown>
}
interface Context {
  source: AccountSource
  record: SealedVaultRecord
  group: MultisigGroupRecord
}
interface Entry extends Context {
  binding: Readonly<SigningIntentBinding>
  review: FinalizedMultisigTransaction['review']
  credentialBinding: CredentialBinding
  disarm: () => void
  closing: boolean
}
const FAIL = 'Multisig signing is unavailable. Review this action again.'
/** Spacing of repeated chain queries while a signed intent waits for its expiry proof. */
const EXPIRY_CHECK_INTERVAL_MS = 60_000
const ref = (binding: SigningReviewBinding): VaultSendAuthority => ({
  walletId: binding.walletId,
  reviewId: binding.reviewId,
  sessionId: binding.sessionId
})
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right)
function publicBinding(binding: SigningIntentBinding): SigningReviewBinding {
  const { threshold: _threshold, transport: _transport, createdAt: _createdAt, ...rest } = binding
  return { ...rest, selectedSlots: [...binding.selectedSlots] }
}
/** Background owns authorization and the durable acknowledgement of every Worker nonce yield. */
export function createMultisigSendHandler(deps: MultisigSendDeps) {
  const now = deps.now ?? Date.now
  const entries = new Map<string, Entry>()
  const tails = new Map<string, Promise<unknown>>()
  let initialization: Promise<void> | null = null
  let revision = 0
  const expiryChecks = new Map<string, number>()
  const expiryReleases = new Map<string, Promise<void>>()
  const transactions = createMultisigTransactionController({
    journal: deps.journal,
    transactions: deps.transactions,
    now,
    forwardToWorker: (method, payload) => deps.forwardToWorker(method, payload),
    onChanged: record => {
      try {
        deps.scheduleMonitor?.()
      } catch {
        /* Monitoring can resume from the durable journal. */
      }
      void deps.onTransaction?.(record).catch(() => {})
    },
    authorize: async binding => {
      const entry = entries.get(binding.reviewId)
      if (!entry || !same(entry.binding, binding)) throw new Error(FAIL)
      await authorize(entry)
    }
  })
  function serialized<T>(key: string, run: () => Promise<T>): Promise<T> {
    const result = (tails.get(key) ?? Promise.resolve()).catch(() => {}).then(run)
    tails.set(key, result)
    void result
      .finally(() => {
        if (tails.get(key) === result) tails.delete(key)
      })
      .catch(() => {})
    return result
  }
  async function settleConfirmed(record: Readonly<MultisigTransactionRecord>): Promise<void> {
    try {
      await deps.journal.settleConfirmedSigningIntent(record.binding, record.txId, now())
    } catch {
      try {
        deps.onDiagnostic?.('confirmed_intent_unsettled')
      } catch {
        // Diagnostic delivery cannot change persisted transaction or signing state.
      }
    }
  }
  async function repairFinalizationRecords(scope?: MultisigGroupScope): Promise<void> {
    const verifyProtectedSnapshot = deps.verifyFinalizationSnapshot
    if (!verifyProtectedSnapshot) return
    for (const record of await listFinalizationRecovery()) {
      const txId = record.txId
      if (
        record.phase !== 'durable_finalization' ||
        !txId ||
        (scope &&
          (record.binding.network !== scope.network ||
            record.binding.walletId !== scope.walletId ||
            record.binding.accountId !== scope.accountId))
      )
        continue
      if (await deps.transactions.readTransaction(record.binding, txId)) continue
      // Polling must not repair a receipt while its original execute call is still saving it.
      await serialized(record.binding.reviewId, async () => {
        if (await deps.transactions.readTransaction(record.binding, txId)) return
        try {
          await deps.transactions.repairDurableFinalization(record.binding, txId, now(), {
            verifyProtectedSnapshot,
            assertBarrierCleared: assertFinalizationBarrierCleared,
            assertAccountSource: async binding => {
              // The repair holds the metadata lock; do not enter context()/withScope again.
              const state = await deps.readWalletState()
              const wallet = state.wallets.find(wallet => wallet.id === binding.walletId)
              const account = wallet?.accounts.find(account => account.id === binding.accountId)
              const source = parseAccountSource(account?.source)
              if (
                !wallet?.software ||
                source.groupId !== binding.groupId ||
                source.network !== binding.network
              )
                throw new Error(FAIL)
            }
          })
        } catch {
          // An unverified receipt remains a signed recovery blocker, never a retryable draft.
        }
      })
    }
  }
  async function initialize(): Promise<void> {
    if (!initialization) {
      initialization = (async () => {
        // A Background restart does not kill the offscreen Worker. Confirm destruction first.
        if ((await deps.forwardToWorker('vault.sign.worker.invalidate', {})) !== true)
          throw new Error(FAIL)
        await deps.journal.interruptSigningIntents(undefined, now())
        await repairFinalizationRecords()
        await deps.transactions.recoverPending()
        for (const record of await deps.transactions.listTransactions())
          if (record.phase === 'confirmed') {
            await settleConfirmed(record)
            void deps.onTransaction?.(record).catch(() => {})
          } else if (record.phase === 'submission_unknown' || record.phase === 'broadcast') {
            deps.scheduleMonitor?.()
            void deps.onTransaction?.(record).catch(() => {})
          }
      })().catch(error => {
        initialization = null
        throw toMultisigSendError(error, 'session_initialization_failed')
      })
    }
    return initialization
  }
  async function context(
    scope: MultisigGroupScope,
    groupId: string,
    rosterVersion: number
  ): Promise<Context> {
    return deps.withScope(scope, async () => {
      const state = await deps.readWalletState()
      const wallet = state.wallets.find(value => value.id === scope.walletId)
      const account = wallet?.accounts.find(value => value.id === scope.accountId)
      if (
        state.network !== scope.network ||
        state.activeWalletId !== scope.walletId ||
        state.activeAccountId !== scope.accountId ||
        !wallet?.software ||
        !account ||
        !(await deps.isUnlocked()) ||
        rosterVersion !== 1
      )
        throw new Error(FAIL)
      const source = parseAccountSource(account.source)
      if (source.groupId !== groupId || source.network !== scope.network) throw new Error(FAIL)
      const record = parseSealedVaultRecord(await deps.readRecord(scope))
      const group = await deps.readGroup(scope)
      if (
        !record ||
        record.version !== 2 ||
        record.ownerWalletId !== scope.walletId ||
        record.accountId !== scope.accountId ||
        record.network !== scope.network ||
        record.groupId !== groupId ||
        !group ||
        group.groupId !== groupId ||
        group.mock !== false ||
        !(await deps.readCreationReady(scope, groupId))
      )
        throw new Error(FAIL)
      const latest = await deps.readWalletState()
      if (
        latest.network !== scope.network ||
        latest.activeWalletId !== scope.walletId ||
        latest.activeAccountId !== scope.accountId ||
        !(await deps.isUnlocked())
      )
        throw new Error(FAIL)
      return { source, record, group: structuredClone(group) }
    })
  }
  async function authorize(entry: Entry, workerReportedSigned = false): Promise<void> {
    if (
      entry.closing ||
      (now() >= entry.binding.expiresAt &&
        !workerReportedSigned &&
        (await read(entry)).phase !== 'signed')
    )
      throw new Error(FAIL)
    const current = await context(entry.binding, entry.binding.groupId, entry.binding.rosterVersion)
    if (
      !same(current.source, entry.source) ||
      !sealedVaultRecordEquals(current.record, entry.record) ||
      current.group.threshold !== entry.group.threshold ||
      current.group.fingerprint !== entry.group.fingerprint
    )
      throw new Error(FAIL)
    const credential = await attest(entry.binding.walletId)
    if (!same(credential, entry.credentialBinding)) throw new Error(FAIL)
    // Attestation is asynchronous; selection may change while the descriptor is read.
    const attestedContext = await context(
      entry.binding,
      entry.binding.groupId,
      entry.binding.rosterVersion
    )
    if (
      !same(attestedContext.source, entry.source) ||
      !sealedVaultRecordEquals(attestedContext.record, entry.record) ||
      attestedContext.group.threshold !== entry.group.threshold ||
      attestedContext.group.fingerprint !== entry.group.fingerprint
    )
      throw new Error(FAIL)
    if (
      entry.closing ||
      (now() >= entry.binding.expiresAt &&
        !workerReportedSigned &&
        (await read(entry)).phase !== 'signed')
    )
      throw new Error(FAIL)
  }
  async function attest(walletId: string): Promise<CredentialBinding> {
    const binding = parseKeyringCommandBinding(await deps.getCredentialBinding(walletId))
    if (binding.kind !== 'credential' || binding.keyDomainId !== walletId) throw new Error(FAIL)
    return {
      kind: 'credential',
      keyDomainId: binding.keyDomainId,
      credentialGenerationId: binding.credentialGenerationId,
      globalUnlockEpoch: binding.globalUnlockEpoch
    }
  }
  async function read(entry: Entry): Promise<Readonly<SigningIntent>> {
    const intent = await deps.journal.readSigningIntent(entry.binding)
    if (!intent) throw new Error(FAIL)
    return intent
  }
  async function finish(
    entry: Entry,
    phase: 'cancelled' | 'expired' | 'interrupted'
  ): Promise<void> {
    const intent = await read(entry)
    if (intent.phase === 'signed') {
      if (phase === 'cancelled') throw new Error(FAIL)
      if (phase === 'expired') {
        entry.disarm()
        return
      }
    }
    entry.closing = true
    entry.disarm()
    // No journal release is allowed until the Worker confirms ephemeral material is gone.
    if ((await deps.forwardToWorker('vault.sign.worker.close', { ...ref(entry.binding) })) !== true)
      throw new Error(FAIL)
    if (!isSigningIntentTerminal(intent.phase) && intent.phase !== 'signed')
      await deps.journal.advanceSigningIntent(
        entry.binding,
        {
          expectedPhase: intent.phase,
          expectedNoncePhase: intent.noncePhase,
          nextPhase: phase,
          nextNoncePhase: intent.noncePhase
        },
        Math.max(now(), intent.updatedAt)
      )
    entries.delete(entry.binding.reviewId)
  }
  /**
   * Finalization and submission read and save the wallet database, so sync must be idle first.
   * Failing to reach idle happens before either step starts: it consumes nothing and may be retried.
   */
  async function withSyncPaused<T>(walletId: string, run: () => Promise<T>): Promise<T> {
    if (!deps.withSyncPaused) return run()
    let started = false
    try {
      return await deps.withSyncPaused(walletId, () => {
        started = true
        return run()
      })
    } catch (error) {
      throw started ? error : new MultisigSendError('wallet_sync_busy')
    }
  }
  /** A signed intent with no transaction row never reached submission. */
  async function listUnsubmittedSigned(scope: MultisigGroupScope): Promise<SigningIntent[]> {
    return (await listReleasableSigned(scope))
      .filter(item => !item.transaction)
      .map(item => item.intent)
  }
  /**
   * Signed intents that an expiry proof may still end: those without a transaction row, and,
   * when the chain can be asked about a txid, those whose row never reached confirmation.
   */
  async function listReleasableSigned(scope: MultisigGroupScope): Promise<
    {
      intent: Readonly<SigningIntent>
      transaction: Readonly<MultisigTransactionRecord> | null
    }[]
  > {
    const transactions = await deps.transactions.listTransactions()
    const releasable = []
    for (const intent of await deps.journal.listSigningIntents()) {
      if (
        intent.network !== scope.network ||
        intent.walletId !== scope.walletId ||
        intent.accountId !== scope.accountId ||
        intent.phase !== 'signed'
      )
        continue
      const rows = transactions.filter(
        record =>
          record.binding.reviewId === intent.reviewId ||
          record.binding.sessionId === intent.sessionId
      )
      if (rows.length === 0) releasable.push({ intent, transaction: null })
      else if (
        rows.length === 1 &&
        deps.isSignedTransactionAbsent &&
        ['finalized', 'submission_unknown', 'broadcast'].includes(rows[0].phase) &&
        storageJsonEquals(rows[0].binding, signingIntentBinding(intent))
      )
        releasable.push({ intent, transaction: rows[0] })
    }
    return releasable
  }
  /**
   * Once the chain proves a signed transaction can no longer be mined, the account is released
   * for a new payment. An intent without a transaction row never reached submission, and its
   * signatures exist only in this runtime. A recorded transaction is released only when the chain
   * also proves it was never included. Every failure here leaves the blocker in place.
   */
  function releaseExpiredSigned(scope: MultisigGroupScope): Promise<void> {
    // The page reads transactions and recovery together; both wait for the same attempt.
    const key = JSON.stringify([scope.network, scope.walletId, scope.accountId])
    let release = expiryReleases.get(key)
    if (!release) {
      release = releaseExpiredSignedOnce(scope)
        // A failed attempt leaves the blocker in place and must not fail the status read.
        .catch(() => {})
        .finally(() => expiryReleases.delete(key))
      expiryReleases.set(key, release)
    }
    return release
  }
  async function releaseExpiredSignedOnce(scope: MultisigGroupScope): Promise<void> {
    const hasExpired = deps.hasSignedTransactionExpired
    if (!hasExpired) return
    for (const candidate of await listReleasableSigned(scope)) {
      const { reviewId, sessionId, network, updatedAt: signedAt } = candidate.intent
      const checked = expiryChecks.get(reviewId)
      if (checked !== undefined && now() - checked < EXPIRY_CHECK_INTERVAL_MS) continue
      expiryChecks.set(reviewId, now())
      try {
        // The signing time never changes while signed, so a proof made here stays valid.
        if (!candidate.transaction && !(await hasExpired(network, signedAt))) continue
        // A restarted Background must first destroy whatever the Worker still holds.
        await initialize()
        const released = await serialized(reviewId, async () => {
          // Initialization may have repaired a receipt into a transaction row, and the monitor
          // may have confirmed a submitted transaction meanwhile.
          const current = (await listReleasableSigned(scope)).find(
            value => value.intent.sessionId === sessionId
          )
          if (
            !current ||
            (current.transaction?.txId ?? null) !== (candidate.transaction?.txId ?? null)
          )
            return null
          const { intent, transaction } = current
          if (
            transaction &&
            !(await deps.isSignedTransactionAbsent?.(network, signedAt, transaction.txId))
          )
            return null
          const entry = entries.get(intent.reviewId)
          if (entry) {
            entry.closing = true
            entry.disarm()
            if (
              (await deps.forwardToWorker('vault.sign.worker.close', {
                ...ref(entry.binding)
              })) !== true
            )
              return null
          }
          await deps.releaseFinalizationBarrier?.({
            network: intent.network,
            walletId: intent.walletId,
            accountId: intent.accountId,
            reviewId: intent.reviewId,
            sessionId: intent.sessionId
          })
          const binding = signingIntentBinding(intent)
          await deps.journal.releaseExpiredSigningIntent(
            binding,
            Math.max(now(), intent.updatedAt, transaction?.updatedAt ?? 0),
            transaction?.txId
          )
          entries.delete(intent.reviewId)
          expiryChecks.delete(intent.reviewId)
          return transaction ? deps.transactions.readTransaction(binding, transaction.txId) : null
        })
        if (released) void deps.onTransaction?.(released).catch(() => {})
      } catch {
        // Unproven or unsaved: the signed intent keeps blocking.
      }
    }
  }
  async function fail(entry: Entry, error: unknown): Promise<never> {
    if ((await read(entry)).phase === 'signed') throw toMultisigSendError(error)
    await finish(entry, now() >= entry.binding.expiresAt ? 'expired' : 'interrupted')
    throw toMultisigSendError(error)
  }
  async function prepare(
    request: VaultSendPrepareRequest
  ): Promise<VaultSendSchema['vault.send.prepare']['response']> {
    const captured = revision
    const original = await context(request.scope, request.groupId, request.rosterVersion)
    const transactionRecords = await deps.transactions.listTransactions()
    if (
      (await listFinalizationRecovery()).some(
        record =>
          record.binding.network === request.scope.network &&
          record.binding.walletId === request.scope.walletId &&
          record.binding.accountId === request.scope.accountId &&
          !isConfirmedFinalizationRecovery(record, transactionRecords)
      )
    )
      throw new Error(FAIL)
    if (
      (await deps.journal.listSigningIntents()).some(
        intent =>
          intent.walletId === request.scope.walletId &&
          intent.accountId === request.scope.accountId &&
          !isSigningIntentTerminal(intent.phase)
      )
    )
      throw new Error(FAIL)
    const threshold = original.group.threshold
    const count = threshold === '3-of-3' ? 3 : 2,
      total = threshold === '2-of-2' ? 2 : 3
    if (request.selectedSlots.length !== count || request.selectedSlots.some(slot => slot >= total))
      throw new Error(FAIL)
    let quote: FeeQuote
    try {
      quote = await deps.getFeeQuote()
    } catch {
      return { available: false, reason: 'fee_quote_unavailable' }
    }
    if (
      quote.id !== request.feeQuoteId ||
      !Number.isSafeInteger(quote.expiresAt) ||
      quote.expiresAt <= now() ||
      !isValidMarginalFeeZats(quote.standardMarginalFeeZats) ||
      ![quote.standardMarginalFeeZats, quote.standardMarginalFeeZats * 4].includes(
        request.marginalFeeZats
      )
    )
      return { available: false, reason: 'fee_quote_unavailable' }
    const current = await context(request.scope, request.groupId, request.rosterVersion)
    if (
      captured !== revision ||
      !sealedVaultRecordEquals(original.record, current.record) ||
      !same(original.source, current.source) ||
      original.group.threshold !== current.group.threshold ||
      original.group.fingerprint !== current.group.fingerprint
    )
      throw new Error(FAIL)
    if (!(await deps.bindCredential(request.scope.walletId)))
      throw new MultisigSendError('credential_not_bound')
    const credentialBinding = await attest(request.scope.walletId)
    await context(request.scope, request.groupId, request.rosterVersion)
    if (captured !== revision) throw new Error(FAIL)
    const reply = (await deps.forwardToWorker('vault.sign.worker.prepare', {
      scope: { ...request.scope, groupId: request.groupId, rosterVersion: request.rosterVersion },
      source: original.source,
      sealedRecord: original.record,
      intent: {
        recipient: request.to,
        amount: request.amountZats,
        memo: request.memo ?? '',
        marginalFeeZats: request.marginalFeeZats,
        feeQuoteId: quote.id
      },
      selectedSlots: request.selectedSlots,
      transport: request.transport
    })) as SigningPrepareResponse
    if (reply?.available === false && reply.reason === 'pczt_review_unavailable')
      return { available: false, reason: 'pczt_review_unavailable' }
    if (!reply || reply.available !== true) throw new Error(FAIL)
    const binding = parseSigningIntentBinding({
      ...reply.binding,
      threshold: reply.threshold,
      transport: reply.transport,
      createdAt: reply.createdAt
    })
    const entry: Entry = {
      ...original,
      binding,
      review: {
        recipient: reply.summary.recipient,
        amount: reply.summary.amount,
        memo: reply.summary.memo,
        fee: reply.summary.fee,
        marginalFeeZats: request.marginalFeeZats,
        feeQuoteId: quote.id
      },
      credentialBinding,
      closing: false,
      disarm: () => {}
    }
    let reserved = false
    try {
      if (
        captured !== revision ||
        binding.walletId !== request.scope.walletId ||
        binding.accountId !== request.scope.accountId ||
        binding.network !== request.scope.network ||
        binding.groupId !== request.groupId ||
        binding.rosterVersion !== request.rosterVersion ||
        binding.threshold !== threshold ||
        binding.transport !== request.transport ||
        !same(binding.selectedSlots, request.selectedSlots) ||
        binding.createdAt > now() ||
        binding.expiresAt <= now() ||
        reply.summary?.recipient !== request.to ||
        reply.summary?.amount !== request.amountZats ||
        reply.summary?.memo !== (request.memo ?? '') ||
        typeof reply.summary?.fee !== 'string' ||
        !/^(0|[1-9][0-9]{0,15})$/.test(reply.summary.fee)
      )
        throw new Error(FAIL)
      await authorize(entry)
      await deps.journal.reserveSigningIntent(binding, now())
      reserved = true
      const saved = await read(entry)
      if (saved.phase !== 'review_ready' || saved.noncePhase !== 'none') throw new Error(FAIL)
      await authorize(entry)
      if (captured !== revision) throw new Error(FAIL)
      entries.set(binding.reviewId, entry)
      const timer = setTimeout(
        () => {
          void serialized(binding.reviewId, () => finish(entry, 'expired')).catch(() => {})
        },
        Math.max(0, binding.expiresAt - now())
      )
      ;(timer as { unref?: () => void }).unref?.()
      entry.disarm = () => clearTimeout(timer)
      return {
        available: true,
        binding: publicBinding(binding),
        summary: {
          recipient: reply.summary.recipient,
          amount: reply.summary.amount,
          memo: reply.summary.memo,
          fee: reply.summary.fee
        }
      }
    } catch (error) {
      if (reserved) await finish(entry, 'interrupted')
      else if (
        (await deps.forwardToWorker('vault.sign.worker.close', { ...ref(binding) })) !== true
      )
        throw new Error(FAIL)
      throw toMultisigSendError(error)
    }
  }
  function checkedProgress(entry: Entry, raw: unknown): SigningWorkerProgress {
    const value = raw as SigningWorkerProgress
    const binding = parseSigningIntentBinding({
      ...value?.binding,
      threshold: entry.binding.threshold,
      transport: entry.binding.transport,
      createdAt: entry.binding.createdAt
    })
    if (
      !same(binding, entry.binding) ||
      !value.status ||
      value.status.sessionId !== binding.sessionId ||
      !same(value.status.selectedSlots, binding.selectedSlots) ||
      !['created', 'commitments', 'shares', 'signed', 'aborted'].includes(value.status.phase) ||
      !Array.isArray(value.outbound)
    )
      throw new Error(FAIL)
    for (const item of value.outbound) {
      const envelope = parseEnvelope(item)
      if (
        !envelope ||
        envelope.group_id !== binding.groupId ||
        envelope.session_id !== binding.sessionId ||
        envelope.sender_id !== 'device-1'
      )
        throw new Error(FAIL)
    }
    for (const slots of [value.status.committedSlots, value.status.sharedSlots])
      if (
        !Array.isArray(slots) ||
        new Set(slots).size !== slots.length ||
        slots.some(slot => !binding.selectedSlots.includes(slot))
      )
        throw new Error(FAIL)
    if (
      value.persistence &&
      (typeof value.persistence.ackId !== 'string' ||
        value.persistence.ackId.length < 1 ||
        value.persistence.ackId.length > 256 ||
        !['created', 'committed', 'consumed'].includes(value.persistence.phase) ||
        value.outbound.length > 0)
    )
      throw new Error(FAIL)
    return {
      ...value,
      status: {
        sessionId: binding.sessionId,
        phase: value.status.phase,
        selectedSlots: [...binding.selectedSlots],
        committedSlots: [...value.status.committedSlots],
        sharedSlots: [...value.status.sharedSlots]
      },
      outbound: value.outbound.map(item => parseEnvelope(item)!)
    }
  }
  async function process(entry: Entry, raw: unknown): Promise<VaultSendProgress> {
    for (let turn = 0; turn < 5; turn++) {
      const reply = checkedProgress(entry, raw)
      await authorize(entry, reply.status.phase === 'signed')
      let intent = await read(entry)
      if (isSigningIntentTerminal(intent.phase)) throw new Error(FAIL)
      if (reply.persistence) {
        const pending = reply.persistence
        await deps.journal.advanceSigningIntent(
          entry.binding,
          {
            expectedPhase: 'signing',
            expectedNoncePhase: intent.noncePhase,
            nextPhase: 'signing',
            nextNoncePhase: pending.phase
          },
          now()
        )
        intent = await read(entry)
        if (intent.phase !== 'signing' || intent.noncePhase !== pending.phase) throw new Error(FAIL)
        await authorize(entry)
        raw = await deps.forwardToWorker('vault.sign.worker.advance', {
          ...ref(entry.binding),
          acknowledgement: { ackId: pending.ackId, phase: pending.phase, persisted: true }
        })
        continue
      }
      if (reply.status.phase === 'aborted') throw new Error(FAIL)
      if (reply.status.phase === 'signed' && intent.phase !== 'signed') {
        await deps.journal.advanceSigningIntent(
          entry.binding,
          {
            expectedPhase: 'signing',
            expectedNoncePhase: 'consumed',
            nextPhase: 'signed',
            nextNoncePhase: 'consumed'
          },
          now()
        )
        intent = await read(entry)
        entry.disarm()
      }
      await authorize(entry)
      return {
        binding: publicBinding(entry.binding),
        phase: intent.phase,
        noncePhase: intent.noncePhase,
        status: reply.status,
        outbound: reply.outbound
      }
    }
    throw new Error(FAIL)
  }
  async function lookup(authority: VaultSendAuthority): Promise<Entry | null> {
    const entry = entries.get(authority.reviewId)
    if (
      entry &&
      (entry.binding.walletId !== authority.walletId ||
        entry.binding.sessionId !== authority.sessionId)
    )
      throw new Error(FAIL)
    return entry ?? null
  }
  async function operation(
    method: Exclude<
      VaultSendMethod,
      'vault.send.prepare' | 'vault.send.transactions' | 'vault.send.recovery'
    >,
    payload: unknown
  ): Promise<unknown> {
    const authority = parseVaultSendAuthority(payload, method === 'vault.send.ingest')
    return serialized(authority.reviewId, async () => {
      const entry = await lookup(authority)
      if (!entry) {
        const intent = (await deps.journal.listSigningIntents()).find(
          value =>
            value.walletId === authority.walletId &&
            value.reviewId === authority.reviewId &&
            value.sessionId === authority.sessionId
        )
        if (
          method !== 'vault.send.status' &&
          method !== 'vault.send.cancel' &&
          method !== 'vault.send.close'
        )
          // The signed PCZT lived only in the runtime session, so a signed intent without one
          // can no longer be finalized; say so instead of the generic category.
          throw intent?.phase === 'signed' &&
            (method === 'vault.send.execute' ||
              method === 'vault.send.finalize' ||
              method === 'vault.send.submit')
            ? new MultisigSendError('signed_session_lost')
            : new Error(FAIL)
        if (!intent || (!isSigningIntentTerminal(intent.phase) && intent.phase !== 'signed'))
          throw new Error(FAIL)
        if (method === 'vault.send.close') return true
        if (method === 'vault.send.cancel') {
          if (intent.phase === 'signed') throw new Error(FAIL)
          return true
        }
        await context(intent, intent.groupId, intent.rosterVersion)
        return {
          binding: publicBinding(signingIntentBinding(intent)),
          phase: intent.phase,
          noncePhase: intent.noncePhase,
          status: null,
          outbound: []
        }
      }
      if (method === 'vault.send.cancel') {
        await finish(entry, 'cancelled')
        return true
      }
      if (method === 'vault.send.close') {
        await finish(entry, 'interrupted')
        return true
      }
      try {
        await authorize(entry)
        if (method === 'vault.send.roster') {
          let roster: ReturnType<typeof parseRosterManifest>
          try {
            roster = parseRosterManifest(
              await deps.forwardToWorker('vault.sign.worker.roster', { ...ref(entry.binding) })
            )
          } catch {
            throw new MultisigSendError('roster_unavailable')
          }
          if (
            !roster ||
            roster.groupId !== entry.binding.groupId ||
            roster.threshold !== entry.binding.selectedSlots.length
          )
            throw new MultisigSendError('roster_unavailable')
          await authorize(entry)
          return roster
        }
        const intent = await read(entry)
        if (method === 'vault.send.execute') {
          if (intent.phase !== 'signed') throw new Error(FAIL)
          return await withSyncPaused(entry.binding.walletId, async () => {
            await transactions.finalize(entry.binding, entry.review)
            return await transactions.submit(entry.binding)
          })
        }
        if (method === 'vault.send.finalize' || method === 'vault.send.submit') {
          if (intent.phase !== 'signed') throw new Error(FAIL)
          return await withSyncPaused(entry.binding.walletId, () =>
            method === 'vault.send.finalize'
              ? transactions.finalize(entry.binding, entry.review)
              : transactions.submit(entry.binding)
          )
        }
        if (isSigningIntentTerminal(intent.phase)) throw new Error(FAIL)
        if (method === 'vault.send.start' && intent.phase === 'signed') throw new Error(FAIL)
        if (method === 'vault.send.start' && intent.phase === 'review_ready')
          await deps.journal.advanceSigningIntent(
            entry.binding,
            {
              expectedPhase: 'review_ready',
              expectedNoncePhase: 'none',
              nextPhase: 'signing',
              nextNoncePhase: 'none'
            },
            now()
          )
        if (method === 'vault.send.ingest' && intent.phase !== 'signing') throw new Error(FAIL)
        await authorize(entry)
        const workerMethod =
          method === 'vault.send.start'
            ? 'vault.sign.worker.start'
            : method === 'vault.send.ingest'
              ? 'vault.sign.worker.ingest'
              : 'vault.sign.worker.status'
        return await process(
          entry,
          await deps.forwardToWorker(workerMethod, {
            ...ref(entry.binding),
            ...(authority.envelope ? { envelope: authority.envelope } : {})
          })
        )
      } catch (error) {
        return fail(entry, error)
      }
    })
  }
  return {
    initialize,
    async reconcileTransactions(): Promise<boolean> {
      if (!deps.confirmations) return false
      const state = await deps.readWalletState()
      for (const record of await deps.transactions.listTransactions()) {
        if (
          record.binding.network !== state.network ||
          !['submission_unknown', 'broadcast'].includes(record.phase)
        )
          continue
        await serialized(record.binding.reviewId, async () => {
          const confirmations = await deps.confirmations!(record.binding.network, record.txId)
          // The node lookup is read-only; transient errors never release inputs or downgrade state.
          if (
            confirmations === null ||
            !Number.isSafeInteger(confirmations) ||
            confirmations < getRequiredConfirmations('send')
          )
            return
          const current = await deps.transactions.readTransaction(record.binding, record.txId)
          if (!current || !['submission_unknown', 'broadcast'].includes(current.phase)) return
          const confirmed = await deps.transactions.recordConfirmed(
            record.binding,
            record.txId,
            now()
          )
          await settleConfirmed(confirmed)
          void deps.onTransaction?.(confirmed).catch(() => {})
          const entry = entries.get(record.binding.reviewId)
          if (entry) await finish(entry, 'interrupted')
        })
      }
      // What still has not confirmed may instead be proven expired and absent.
      const pending = new Map<string, MultisigGroupScope>()
      for (const record of await deps.transactions.listTransactions())
        if (
          record.binding.network === state.network &&
          (record.phase === 'submission_unknown' || record.phase === 'broadcast')
        ) {
          const { network, walletId, accountId } = record.binding
          pending.set(JSON.stringify([network, walletId, accountId]), {
            network,
            walletId,
            accountId
          })
        }
      for (const scope of pending.values()) await releaseExpiredSigned(scope)
      return (await deps.transactions.listTransactions()).some(
        record =>
          record.binding.network === state.network &&
          (record.phase === 'submission_unknown' || record.phase === 'broadcast')
      )
    },
    async recoverPending(): Promise<void> {
      if (
        (await deps.journal.listSigningIntents()).some(
          intent => !isSigningIntentTerminal(intent.phase)
        ) ||
        (await deps.transactions.listTransactions()).length > 0
      )
        await initialize()
    },
    async invalidate(request?: {
      mode: 'scope' | 'except'
      scope: { walletId: string; accountId: string }
    }): Promise<void> {
      revision += 1
      const selected = [...entries.values()].filter(
        entry =>
          !request ||
          (entry.binding.walletId === request.scope.walletId &&
            entry.binding.accountId === request.scope.accountId) ===
            (request.mode === 'scope')
      )
      for (const entry of selected) entry.closing = true
      for (const entry of selected)
        await serialized(entry.binding.reviewId, () => finish(entry, 'interrupted'))
    },
    async handle<M extends VaultSendMethod>(
      method: M,
      payload: unknown
    ): Promise<VaultSendSchema[M]['response']> {
      try {
        if (method === 'vault.send.transactions' || method === 'vault.send.recovery') {
          if (
            !payload ||
            typeof payload !== 'object' ||
            Array.isArray(payload) ||
            Object.keys(payload).length !== 1 ||
            !('scope' in payload)
          )
            throw new Error(FAIL)
          const scope = parseVaultGroupScope(payload.scope)
          const state = await deps.readWalletState()
          const account = state.wallets
            .find(wallet => wallet.id === scope.walletId)
            ?.accounts.find(account => account.id === scope.accountId)
          const source = parseAccountSource(account?.source)
          await context(scope, source.groupId, 1)
          await repairFinalizationRecords(scope)
          await releaseExpiredSigned(scope)
          const transactions = (await deps.transactions.listTransactions()).filter(
            record =>
              record.binding.network === scope.network &&
              record.binding.walletId === scope.walletId &&
              record.binding.accountId === scope.accountId
          )
          if (method === 'vault.send.recovery') {
            const incompleteFinalization = (await listFinalizationRecovery()).some(record => {
              if (
                record.binding.network !== scope.network ||
                record.binding.walletId !== scope.walletId ||
                record.binding.accountId !== scope.accountId
              )
                return false
              if (isConfirmedFinalizationRecovery(record, transactions)) return false
              return !(
                record.phase === 'durable_finalization' &&
                transactions.some(
                  transaction =>
                    storageJsonEquals(transaction.binding, record.binding) &&
                    storageJsonEquals(transaction.review, record.review) &&
                    transaction.txId === record.txId &&
                    transaction.rawTxSha256 === record.rawTxSha256 &&
                    transaction.rawTxLen === record.rawTxLen &&
                    transaction.snapshotSha256 === record.snapshotSha256
                )
              )
            })
            const signedWithoutReceipt = (await deps.journal.listSigningIntents()).some(
              intent =>
                intent.network === scope.network &&
                intent.walletId === scope.walletId &&
                intent.accountId === scope.accountId &&
                intent.phase === 'signed' &&
                !transactions.some(record =>
                  storageJsonEquals(record.binding, signingIntentBinding(intent))
                )
            )
            // Every blocker belongs to an intent that never reached submission and will be
            // released by its expiry proof.
            const unsubmitted = deps.hasSignedTransactionExpired
              ? await listUnsubmittedSigned(scope)
              : []
            const awaitingExpiry =
              unsubmitted.length > 0 &&
              (await listFinalizationRecovery()).every(
                record =>
                  record.binding.network !== scope.network ||
                  record.binding.walletId !== scope.walletId ||
                  record.binding.accountId !== scope.accountId ||
                  isConfirmedFinalizationRecovery(record, transactions) ||
                  unsubmitted.some(intent => intent.reviewId === record.binding.reviewId)
              )
            const status = awaitingExpiry
              ? 'awaiting_expiry'
              : incompleteFinalization
                ? 'finalization_incomplete'
                : signedWithoutReceipt
                  ? 'signed_without_receipt'
                  : 'none'
            await context(scope, source.groupId, 1)
            return {
              signedWithoutTransaction: status !== 'none',
              status
            } as VaultSendSchema[M]['response']
          }
          await context(scope, source.groupId, 1)
          return transactions.map(projectMultisigTransaction) as VaultSendSchema[M]['response']
        }
        await initialize()
        if (method === 'vault.send.prepare') {
          const request = parseVaultSendPrepare(payload)
          return (await serialized(
            JSON.stringify([request.scope.walletId, request.scope.accountId]),
            () => prepare(request)
          )) as VaultSendSchema[M]['response']
        }
        return (await operation(method, payload)) as VaultSendSchema[M]['response']
      } catch (error) {
        throw toMultisigSendError(error)
      }
    }
  }
}

import { parseSigningCommandId, type SigningCommandId } from '@/core/keyring/ports'
import type {
  RheaSwapSolanaTransactionPlan,
  RheaSwapSolanaTransactionReview
} from '@/services/swap/rhea'
import type { RheaSwapSessionCoordinator } from './rhea-swap-session-coordinator'
import type { RheaSwapTransactionBinding } from '@/core/transactions/domain'
import { parseSolanaPublicKey } from '@/infrastructure/chains/solana'
import {
  parseBase58Bytes,
  parseCanonicalBase64
} from '@/infrastructure/chains/solana/solana-rpc-codecs'
import type {
  SolanaBroadcastRpc,
  SolanaReadRpc
} from '@/infrastructure/chains/solana/solana-rpc-types'
import { solanaTransactionNetworkAdapter } from '@/infrastructure/chains/solana/solana-transaction-network-adapter'
import { getTrustedChainAdapter } from '../../chains/index'
import type { SolanaMultichainSigningClient } from '@/infrastructure/keyring/multichain/solana-signing-client'
import type { TransactionRepository } from '@/core/transactions/transaction-repository'
import type { ActiveSolanaTransferContext } from '../../chains/solana/solana-transfer'
import {
  parseRheaReview,
  type StoredSwapReview,
  readRheaSwapStoredString as readString,
  type RheaSwapPendingStore
} from './rhea-swap-pending-store'
import { submitRheaTransactions, createRheaSwapExecution } from './rhea-swap-execution'

type PendingSolanaExecution = StoredSwapReview &
  Readonly<{
    sender: string
    commandId: SigningCommandId
    transaction?: string
    recentBlockhash?: string
    signedTransaction?: string
    sourceHash?: string
  }>

export function parsePendingTransaction(value: unknown): PendingSolanaExecution {
  const { record, review } = parseRheaReview(
    value,
    ['commandId'],
    ['transaction', 'recentBlockhash', 'signedTransaction', 'sourceHash']
  )
  if (!review.chainId.startsWith('solana:'))
    throw new Error('Stored RHEA Swap Solana chain is invalid')
  const sender = parseSolanaPublicKey(readString(record.sender, 'Solana sender', 64))
  const transaction =
    record.transaction === undefined
      ? undefined
      : readString(record.transaction, 'Reviewed Solana transaction', 2_464)
  if (transaction) parseCanonicalBase64(transaction, 1_232, 'Reviewed Solana transaction')
  const signedTransaction =
    record.signedTransaction === undefined
      ? undefined
      : readString(record.signedTransaction, 'Signed Solana transaction', 2_464)
  if (signedTransaction !== undefined) {
    parseCanonicalBase64(signedTransaction, 1_232, 'Signed Solana transaction')
  }
  const sourceHash =
    record.sourceHash === undefined
      ? undefined
      : parseBase58Bytes(record.sourceHash, 64, 'Solana transaction signature')
  if ((signedTransaction === undefined) !== (sourceHash === undefined)) {
    throw new Error('Stored RHEA Swap Solana signed evidence is incomplete')
  }
  return Object.freeze({
    ...review,
    sender,
    commandId: parseSigningCommandId(
      readString(record.commandId, 'RHEA Swap Solana signing command', 128)
    ),
    ...(transaction === undefined ? {} : { transaction }),
    ...(record.recentBlockhash !== undefined && {
      recentBlockhash: parseBase58Bytes(record.recentBlockhash, 32, 'Solana blockhash')
    }),
    ...(signedTransaction === undefined ? {} : { signedTransaction, sourceHash })
  })
}

export interface TransactionOptions {
  readonly service: Pick<
    RheaSwapSessionCoordinator,
    'readSolanaTransactionPlan' | 'recordTransactionSubmission' | 'reportSubmission' | 'discard'
  >
  readonly signer: Pick<SolanaMultichainSigningClient, 'prepare' | 'confirm' | 'cancel'>
  readonly rpc: Pick<SolanaBroadcastRpc, 'broadcastSignedTransaction'> &
    Pick<SolanaReadRpc, 'getSignatureStatus' | 'isBlockhashValid'>
  readonly pending: RheaSwapPendingStore<PendingSolanaExecution>
  readonly repository: Pick<TransactionRepository, 'create' | 'get' | 'applySegmentEvent'>
  readonly loadContext: () => Promise<ActiveSolanaTransferContext | null>
  readonly scheduleMonitoring: () => Promise<void>
  readonly now?: () => number
  readonly createId?: () => string
}

export function createTransactionExecution(options: TransactionOptions) {
  const { now = Date.now, createId = () => crypto.randomUUID() } = options
  async function loadSupportedContext() {
    const context = await options.loadContext()
    if (!context || context.chainAccount.identity.kind !== 'account-identifier')
      throw new Error('RHEA Swap Solana execution requires an active Account')
    return { context, sender: parseSolanaPublicKey(context.chainAccount.identity.value) }
  }
  function assertBinding(
    plan: RheaSwapSolanaTransactionPlan,
    binding: RheaSwapTransactionBinding,
    sender: string,
    chainId: string
  ): void {
    if (
      plan.chain !== 'solana' ||
      binding.origin.chainId !== chainId ||
      binding.quoteHandle !== plan.quoteHandle ||
      binding.executionId !== plan.executionId ||
      binding.origin.protocolChainId !== plan.chain ||
      binding.sender !== sender ||
      binding.sourceTarget !== sender
    ) {
      throw new Error('RHEA Swap Solana binding does not match its build')
    }
  }

  return createRheaSwapExecution<PendingSolanaExecution, RheaSwapSolanaTransactionReview>({
    pending: options.pending,
    service: options.service,
    now,
    async build(quoteHandle, binding, mode) {
      if (mode !== 'main') throw new Error('Unsupported Solana execution mode')
      const plan = await options.service.readSolanaTransactionPlan(quoteHandle)

      const { context, sender } = await loadSupportedContext()
      assertBinding(plan, binding, sender, context.chainAccount.scope.chainId)
      if (plan.format.toLowerCase() !== 'base64') {
        throw new Error('RHEA Swap Solana transaction format is not supported')
      }
      const transactionBytes = parseCanonicalBase64(
        plan.transaction,
        1_232,
        'RHEA Swap Solana transaction'
      )
      if (
        plan.metadata.transactionSize !== null &&
        plan.metadata.transactionSize !== transactionBytes.byteLength
      ) {
        throw new Error('RHEA Swap Solana transaction size does not match its metadata')
      }
      const prepared = await options.signer.prepare(context.chainAccount.scope.keyDomainId, {
        kind: 'solana-transaction',
        chainId: context.chainAccount.scope.chainId,
        accountIndex: context.accountIndex,
        transaction: plan.transaction
      })
      if (
        (prepared.execution.kind === 'external' &&
          (prepared.execution.request.encoding !== 'base64' ||
            prepared.execution.request.value !== plan.transaction)) ||
        prepared.summary.schema !== 'solana.transaction.v1' ||
        !prepared.summary.fields.requiredSigners.includes(sender) ||
        (plan.metadata.recentBlockhash !== null &&
          prepared.summary.fields.recentBlockhash !== plan.metadata.recentBlockhash) ||
        (plan.metadata.addressLookupTableAddresses.length > 0 &&
          JSON.stringify(
            prepared.summary.fields.addressTableLookups.map(item => item.accountKey)
          ) !== JSON.stringify(plan.metadata.addressLookupTableAddresses))
      ) {
        await options.signer
          .cancel(context.chainAccount.scope.keyDomainId, prepared.commandId)
          .catch(() => {})
        throw new Error(
          'RHEA Swap Solana transaction does not match the active Account or metadata'
        )
      }
      const pending = parsePendingTransaction({
        schemaVersion: 1,
        quoteHandle: plan.quoteHandle,
        executionId: plan.executionId,
        chainId: context.chainAccount.scope.chainId,
        sender,
        scope: {
          keyDomainId: context.chainAccount.scope.keyDomainId,
          accountId: context.chainAccount.scope.accountId
        },
        commandId: prepared.commandId,
        payloadFingerprint: prepared.payloadFingerprint.digestHex,
        expiresAt: Math.min(prepared.expiresAt, binding.expiresAt),
        graphSuffix: createId(),
        graphCreatedAt: now(),
        binding,
        recentBlockhash: prepared.summary.fields.recentBlockhash,
        transaction: plan.transaction
      })
      return {
        pending,
        review: Object.freeze({
          quoteHandle,
          executionId: plan.executionId,
          chainId: pending.chainId,
          sender,
          summary: prepared.summary,
          payloadFingerprint: pending.payloadFingerprint,
          expiresAt: pending.expiresAt
        })
      }
    },
    remaining: pending => (pending.signedTransaction ? 0 : 1),
    async validate(pending) {
      const { quoteHandle } = pending
      const { context, sender } = await loadSupportedContext()
      if (
        sender !== pending.sender ||
        context.chainAccount.scope.chainId !== pending.chainId ||
        context.chainAccount.scope.keyDomainId !== pending.scope.keyDomainId ||
        context.chainAccount.scope.accountId !== pending.scope.accountId
      ) {
        throw new Error('The active Account changed before RHEA Swap signing')
      }
      if (!pending.signedTransaction || !pending.sourceHash) {
        const plan = await options.service.readSolanaTransactionPlan(quoteHandle)
        assertBinding(plan, pending.binding, sender, pending.chainId)
        if (pending.transaction !== plan.transaction)
          throw new Error('RHEA Swap Solana transaction changed after review')
      }
    },
    cancelCommands: pending => options.signer.cancel(pending.scope.keyDomainId, pending.commandId),
    async sign(pending, validate, signal) {
      if (
        !pending.recentBlockhash ||
        !(await options.rpc.isBlockhashValid(pending.recentBlockhash, signal))
      )
        throw new Error('RHEA Swap Solana blockhash expired. Get a new quote.')
      await validate()
      const signed = await options.signer.confirm(
        pending.scope.keyDomainId,
        pending.commandId,
        signal
      )
      if (
        signed.kind !== 'signed-payload' ||
        signed.payload.encoding !== 'base64' ||
        !signed.transactionId
      ) {
        throw new Error('RHEA Swap Solana signer returned an invalid transaction')
      }
      return parsePendingTransaction({
        ...pending,
        signedTransaction: signed.payload.value,
        sourceHash: signed.transactionId
      })
    },
    async submit(pending, recovering, validate) {
      const signedTransaction = pending.signedTransaction
      const sourceHash = pending.sourceHash
      if (!signedTransaction || !sourceHash) {
        throw new Error('RHEA Swap Solana signed transaction was not persisted')
      }

      return submitRheaTransactions(options, pending, recovering, validate, {
        sourceHash,
        status: () =>
          getTrustedChainAdapter({ family: 'solana', capability: 'monitor' }).monitor.getStatus(
            options.rpc,
            sourceHash
          ),
        beforeBroadcast: async () => {
          if (
            pending.recentBlockhash &&
            !(await options.rpc.isBlockhashValid(pending.recentBlockhash))
          )
            throw new Error('RHEA Swap Solana blockhash expired')
        },
        broadcast: () =>
          solanaTransactionNetworkAdapter.submitSignedTransaction(options.rpc, signedTransaction)
      })
    }
  })
}

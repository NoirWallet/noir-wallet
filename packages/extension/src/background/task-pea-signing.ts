import { parseTaskPeaScope, type TaskPeaScope } from '@/core/accounts/task-pea'
import {
  evaluateSolanaTaskSigning,
  reserveTaskPeaSpend,
  type AssociatedTokenAccountResolver,
  type TaskPeaGateDenial
} from '@/core/accounts/task-pea-authorization'
import { parseRelayChallenge, relayLaneProofMessage } from '@/core/accounts/task-pea-relay-proof'
import type { ChainId } from '@/core/chains/domain'
import { parseKeyDomainId, type KeyDomainId } from '@/core/keyring/domain'
import type { PreparedSigningCommand, SigningCommandId, SigningResult } from '@/core/keyring/ports'
import type {
  SolanaPeaMessageSigningPreparePayload,
  SolanaPeaTransactionSigningPreparePayload
} from '@/infrastructure/keyring/multichain/solana-signing-client'
import { ChromeTaskPeaStore, type TaskPeaStore } from './task-pea'

export interface TaskPeaSolanaSigner {
  preparePeaTransaction(
    keyDomainId: KeyDomainId,
    payload: SolanaPeaTransactionSigningPreparePayload,
    signal?: AbortSignal
  ): Promise<PreparedSigningCommand>
  preparePeaMessage(
    keyDomainId: KeyDomainId,
    payload: SolanaPeaMessageSigningPreparePayload,
    signal?: AbortSignal
  ): Promise<PreparedSigningCommand>
  confirm(
    keyDomainId: KeyDomainId,
    commandId: SigningCommandId,
    signal?: AbortSignal,
    origin?: string
  ): Promise<SigningResult>
  cancel(keyDomainId: KeyDomainId, commandId: SigningCommandId): Promise<void>
}

export type TaskPeaTransactionApproval = (
  origin: string,
  prepared: PreparedSigningCommand,
  denial: TaskPeaGateDenial
) => Promise<
  | boolean
  | {
      readonly approved: boolean
      readonly finishInlinePrompt?: () => void
    }
>

export interface SignedTaskPeaTransaction {
  readonly legIndex: number
  readonly signedTransaction: string
  readonly transactionId: string
  // How the signature was released: inside the task authorization, or by an explicit prompt.
  readonly approval: 'task-authorization' | 'prompt'
}

export class TaskPeaTransactionRejectedError extends Error {
  constructor() {
    super('User rejected the task PEA transaction.')
    this.name = 'TaskPeaTransactionRejectedError'
  }
}

export class TaskPeaNotAuthorizedError extends Error {
  constructor() {
    super('The task is not authorized for this site.')
    this.name = 'TaskPeaNotAuthorizedError'
  }
}

export interface TaskPeaRelayLaneProof {
  readonly lanes: readonly string[]
  readonly signatures: readonly string[]
}

export class TaskPeaSigningService {
  private readonly signer: TaskPeaSolanaSigner
  private readonly approveTransaction: TaskPeaTransactionApproval
  private readonly associatedTokenAccount: AssociatedTokenAccountResolver
  private readonly store: TaskPeaStore
  private readonly now: () => number

  constructor(
    options: Readonly<{
      signer: TaskPeaSolanaSigner
      approveTransaction: TaskPeaTransactionApproval
      associatedTokenAccount: AssociatedTokenAccountResolver
      store?: TaskPeaStore
      now?: () => number
    }>
  ) {
    this.signer = options.signer
    this.approveTransaction = options.approveTransaction
    this.associatedTokenAccount = options.associatedTokenAccount
    this.store = options.store ?? new ChromeTaskPeaStore()
    this.now = options.now ?? Date.now
  }

  /**
   * Signs one Solana transaction with a task leg. The gate runs on the wallet's own decoding of
   * the prepared transaction; when it cannot vouch for every instruction, the user decides.
   */
  async signSolanaTransaction(
    input: Readonly<{
      origin: string
      scope: TaskPeaScope
      taskSequence: number
      legIndex: number
      chainId: ChainId
      transaction: string
      signal?: AbortSignal
    }>
  ): Promise<SignedTaskPeaTransaction> {
    const scope = parseTaskPeaScope(input.scope)
    const task = (await this.store.listTasks(scope)).find(
      candidate => candidate.taskSequence === input.taskSequence
    )
    if (!task) throw new Error('Task PEA task does not exist')
    const leg = task.legs[input.legIndex]
    if (!leg || leg.family !== 'solana' || leg.state === 'retired') {
      throw new Error('Task PEA leg cannot sign Solana transactions')
    }
    const keyDomainId = parseKeyDomainId(scope.keyDomainId)
    const prepared = await this.signer.preparePeaTransaction(
      keyDomainId,
      {
        kind: 'pea-solana-transaction',
        chainId: input.chainId,
        accountIndex: scope.accountIndex,
        appId: leg.appId,
        transaction: input.transaction
      },
      input.signal
    )
    let confirmAttempted = false
    let finishInlinePrompt: (() => void) | undefined
    try {
      if (
        prepared.summary.schema !== 'solana.transaction.v1' ||
        !prepared.summary.fields.requiredSigners.includes(leg.address)
      ) {
        throw new Error('The transaction does not require the task PEA signature')
      }
      const summary = prepared.summary
      // The decision and its spend reservation happen in one serialized task update, so two
      // concurrent transactions can never both fit into the same remaining cap.
      let denial: TaskPeaGateDenial | undefined
      await this.store.updateTask(scope, input.taskSequence, current => {
        const decision = evaluateSolanaTaskSigning({
          task: current,
          legIndex: input.legIndex,
          origin: input.origin,
          now: this.now(),
          summary,
          associatedTokenAccount: this.associatedTokenAccount
        })
        if (!decision.allowed || !current.authorization) {
          denial = decision.allowed ? 'no-authorization' : decision.reason
          return current
        }
        return {
          ...current,
          authorization: reserveTaskPeaSpend(current.authorization, decision.spend)
        }
      })
      if (denial !== undefined) {
        const approval = await this.approveTransaction(input.origin, prepared, denial)
        if (typeof approval === 'object' && approval !== null) {
          finishInlinePrompt = approval.finishInlinePrompt
          if (!approval.approved) throw new TaskPeaTransactionRejectedError()
        } else if (!approval) {
          throw new TaskPeaTransactionRejectedError()
        }
      }
      // A reservation is kept even if confirmation fails: the outcome may be unknown, and caps
      // must never undercount a transaction that could have been signed.
      confirmAttempted = true
      const signed = await this.signer.confirm(
        keyDomainId,
        prepared.commandId,
        input.signal,
        input.origin
      )
      if (
        signed.kind !== 'signed-payload' ||
        signed.payload.encoding !== 'base64' ||
        signed.transactionId === undefined
      ) {
        throw new Error('Solana signer returned an invalid transaction result')
      }
      return Object.freeze({
        legIndex: input.legIndex,
        signedTransaction: signed.payload.value,
        transactionId: signed.transactionId,
        approval: denial === undefined ? 'task-authorization' : 'prompt'
      })
    } finally {
      if (!confirmAttempted) {
        await this.signer.cancel(keyDomainId, prepared.commandId).catch(() => {})
      }
      finishInlinePrompt?.()
    }
  }

  /**
   * Signs the privacy relay's session text with every live Solana leg of a task the site holds a
   * current authorization for. The proof only shows that the legs belong together, which the
   * authorized site already knows, so it needs no further prompt.
   */
  async signRelayLaneProof(
    input: Readonly<{
      origin: string
      scope: TaskPeaScope
      taskSequence: number
      chainId: ChainId
      challenge: string
      signal?: AbortSignal
    }>
  ): Promise<TaskPeaRelayLaneProof> {
    const scope = parseTaskPeaScope(input.scope)
    const challenge = parseRelayChallenge(input.challenge)
    const task = (await this.store.listTasks(scope)).find(
      candidate => candidate.taskSequence === input.taskSequence
    )
    if (!task) throw new Error('Task PEA task does not exist')
    const authorization = task.authorization
    if (
      !authorization ||
      authorization.origin !== input.origin ||
      this.now() >= authorization.expiresAt ||
      authorization.solana?.chainId !== input.chainId
    ) {
      throw new TaskPeaNotAuthorizedError()
    }
    const legs = task.legs.filter(leg => leg.family === 'solana' && leg.state !== 'retired')
    if (legs.length === 0) throw new Error('The task has no Solana leg to prove')
    const lanes = Object.freeze(legs.map(leg => leg.address))
    const message = new TextEncoder().encode(relayLaneProofMessage(challenge, lanes))
    const keyDomainId = parseKeyDomainId(scope.keyDomainId)
    const signatures: string[] = []
    for (const leg of legs) {
      const prepared = await this.signer.preparePeaMessage(
        keyDomainId,
        {
          kind: 'pea-solana-message',
          chainId: input.chainId,
          accountIndex: scope.accountIndex,
          appId: leg.appId,
          message
        },
        input.signal
      )
      let confirmAttempted = false
      try {
        if (
          prepared.summary.schema !== 'solana.message.v1' ||
          prepared.summary.fields.signer !== leg.address
        ) {
          throw new Error('The prepared message is not signed by the task PEA')
        }
        confirmAttempted = true
        const signed = await this.signer.confirm(
          keyDomainId,
          prepared.commandId,
          input.signal,
          input.origin
        )
        const signature = signed.kind === 'signature' ? signed.signature.value : null
        if (
          signed.kind !== 'signature' ||
          signed.address !== leg.address ||
          typeof signature !== 'string'
        ) {
          throw new Error('Solana signer returned an invalid message signature')
        }
        signatures.push(signature)
      } finally {
        if (!confirmAttempted) {
          await this.signer.cancel(keyDomainId, prepared.commandId).catch(() => {})
        }
      }
    }
    return Object.freeze({ lanes, signatures: Object.freeze(signatures) })
  }
}

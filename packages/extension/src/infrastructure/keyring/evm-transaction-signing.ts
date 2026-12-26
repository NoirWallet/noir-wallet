import { hexToBytes, type Hex } from 'viem'
import {
  parseSigningCommandId,
  type PreparedSigningCommand,
  type SigningCommandId,
  type SigningResult
} from '@/core/keyring/ports'
import { requiresSigningInteraction } from '@/core/wallet/execution-capability'
import type { EvmIdentityContext } from '@/infrastructure/chains/evm/evm-account-identity'
import {
  assertSignedEvmTransactionMatchesPrepared,
  createSignedEvmTransaction as createSignedTransaction,
  serializePreparedEvmUnsignedTransaction
} from '@/infrastructure/chains/evm/evm-signed-transaction'
import {
  assertEvmSigningSummaryMatchesPrepared,
  computeEvmSigningPayloadFingerprint,
  createEvmSigningPreparePayload,
  createEvmSigningSummary,
  type PreparedEvmTransfer
} from '@/infrastructure/chains/evm/evm-transaction-builder'
import {
  assertEvmDeviceUnchanged,
  resolveEvmDeviceIdentity,
  type EvmDeviceBinding
} from './evm-device-adapter'
import type { HardwareEvmSigningContextResolver } from './hardware-evm-signing-context'
import { sha256 } from './multichain/signing-adapter-common'

export interface EvmTransferSigningPort {
  readonly prepare: (
    keyDomainId: EvmIdentityContext['chainAccount']['scope']['keyDomainId'],
    payload: ReturnType<typeof createEvmSigningPreparePayload>,
    signal?: AbortSignal
  ) => Promise<PreparedSigningCommand>
  readonly confirm: (
    keyDomainId: EvmIdentityContext['chainAccount']['scope']['keyDomainId'],
    commandId: SigningCommandId,
    signal?: AbortSignal
  ) => Promise<SigningResult>
  readonly cancel: (
    keyDomainId: EvmIdentityContext['chainAccount']['scope']['keyDomainId'],
    commandId: SigningCommandId,
    signal?: AbortSignal
  ) => Promise<void>
}

interface TransactionRequest {
  readonly prepared: PreparedEvmTransfer
  readonly mode: 'main' | 'private'
  readonly validate: () => Promise<EvmIdentityContext>
}

interface TransactionSigningOptions {
  readonly signer: EvmTransferSigningPort
  readonly runActiveOperation: <Result>(operation: () => Promise<Result>) => Promise<Result>
  readonly hardware?: {
    readonly device: Pick<HardwareEvmSigningContextResolver, 'resolve'>
    getUnlockEpoch(): Promise<string | null>
    sign(
      signer: EvmDeviceBinding,
      serialized: string,
      binding: Pick<PreparedSigningCommand, 'summary' | 'payloadFingerprint' | 'expiresAt'> & {
        readonly scope: EvmIdentityContext['chainAccount']['scope']
        readonly signal: AbortSignal
        readonly validate: () => Promise<void>
      }
    ): Promise<string>
  }
}

export async function prepareEvmTransactionCommand(input: {
  readonly signer: EvmTransferSigningPort
  readonly keyDomainId: EvmIdentityContext['chainAccount']['scope']['keyDomainId']
  readonly prepared: PreparedEvmTransfer
  readonly mode: TransactionRequest['mode']
  readonly now?: () => number
  readonly signal?: AbortSignal
  readonly external?: {
    readonly commandId: string
    readonly expiresAt: number
    readonly request: Extract<PreparedSigningCommand['execution'], { kind: 'external' }>['request']
  }
}): Promise<PreparedSigningCommand> {
  const { prepared, external, keyDomainId, signer, signal, now = Date.now } = input
  const digestHex =
    external?.request.encoding === 'hex'
      ? await sha256(hexToBytes(external.request.value as Hex))
      : await computeEvmSigningPayloadFingerprint(prepared.transaction)
  const command: PreparedSigningCommand = external
    ? {
        commandId: parseSigningCommandId(external.commandId),
        chainId: prepared.chainId,
        operation: 'transaction',
        summary: await createEvmSigningSummary(prepared),
        payloadFingerprint: { algorithm: 'sha256', digestHex },
        execution: { kind: 'external', request: external.request },
        expiresAt: external.expiresAt
      }
    : await signer.prepare(
        keyDomainId,
        createEvmSigningPreparePayload(prepared, input.mode),
        signal
      )
  try {
    await assertEvmSigningSummaryMatchesPrepared(prepared, command.summary)
    if (
      command.execution.kind !== (external ? 'external' : 'internal') ||
      command.chainId !== prepared.chainId ||
      command.operation !== 'transaction' ||
      command.summary.review.level === 'blocked' ||
      !Number.isSafeInteger(command.expiresAt) ||
      command.expiresAt <= now() ||
      command.payloadFingerprint.algorithm !== 'sha256' ||
      command.payloadFingerprint.digestHex !== digestHex
    )
      throw new Error('EVM signing request cannot be approved')
    signal?.throwIfAborted()
    return command
  } catch (error) {
    if (!external) await signer.cancel(keyDomainId, command.commandId).catch(() => {})
    throw error
  }
}

interface ExternalCommand {
  readonly command: PreparedSigningCommand
  readonly context: EvmIdentityContext
  readonly mode: TransactionRequest['mode']
  readonly epoch: string
  controller?: AbortController
}

export class EvmTransactionSigning {
  private readonly external = new Map<SigningCommandId, ExternalCommand>()

  constructor(private readonly options: TransactionSigningOptions) {}

  async prepare(request: TransactionRequest) {
    return this.options.runActiveOperation(async () => {
      const context = await request.validate()
      const { prepared, mode } = request
      const { scope } = context.chainAccount
      if (scope.chainId !== prepared.chainId) throw new Error('EVM signing chain changed')
      const external = requiresSigningInteraction(context.keyDomainSource)
      const epoch = external ? await this.options.hardware?.getUnlockEpoch() : undefined
      if (external && !epoch) throw new Error('Hardware EVM signing is unavailable')
      for (const [id, review] of this.external) {
        if (review.command.expiresAt <= Date.now() || (epoch && review.epoch !== epoch)) {
          review.controller?.abort()
          this.external.delete(id)
        }
      }
      const command = await prepareEvmTransactionCommand({
        signer: this.options.signer,
        keyDomainId: scope.keyDomainId,
        prepared,
        mode,
        external: epoch
          ? {
              commandId: 'external:evm:' + crypto.randomUUID(),
              expiresAt: Date.now() + 5 * 60_000,
              request: { encoding: 'hex', value: serializePreparedEvmUnsignedTransaction(prepared) }
            }
          : undefined
      })
      if (epoch) this.external.set(command.commandId, { command, context, mode, epoch })
      return Object.freeze({
        commandId: command.commandId,
        payloadFingerprint: command.payloadFingerprint.digestHex,
        expiresAt: command.expiresAt
      })
    })
  }

  async confirm(
    request: TransactionRequest & {
      readonly commandId: string
      readonly payloadFingerprint: string
      readonly expiresAt: number
    }
  ) {
    const { prepared, mode, payloadFingerprint, expiresAt } = request
    const id = parseSigningCommandId(request.commandId)
    const validate = async () => {
      const context = await request.validate()
      if (
        context.chainAccount.scope.chainId !== prepared.chainId ||
        !Number.isSafeInteger(expiresAt) ||
        Date.now() >= expiresAt
      )
        throw new Error('EVM signing request expired or changed')
      return context
    }
    const review = this.external.get(id)
    if (!review) {
      return this.options.runActiveOperation(async () => {
        const context = await validate()
        if (
          requiresSigningInteraction(context.keyDomainSource) ||
          id.startsWith('external:') ||
          payloadFingerprint !== (await computeEvmSigningPayloadFingerprint(prepared.transaction))
        )
          throw new Error('EVM transaction review is unavailable or changed')
        const result = await this.options.signer.confirm(context.chainAccount.scope.keyDomainId, id)
        if (
          result.kind !== 'signed-payload' ||
          result.payload.encoding !== 'hex' ||
          !result.transactionId
        )
          throw new Error('Invalid signed EVM transaction')
        const signed = {
          rawTransaction: result.payload.value,
          transactionHash: result.transactionId
        }
        await assertSignedEvmTransactionMatchesPrepared(prepared, signed)
        await validate()
        return Object.freeze(signed)
      })
    }
    const { hardware } = this.options
    const { command, context } = review
    const serialized = serializePreparedEvmUnsignedTransaction(prepared)
    if (
      !hardware ||
      review.controller ||
      review.mode !== mode ||
      command.execution.kind !== 'external' ||
      command.execution.request.value !== serialized ||
      command.payloadFingerprint.digestHex !== payloadFingerprint ||
      expiresAt > command.expiresAt
    )
      throw new Error('EVM transaction review is unavailable or changed')
    const controller = new AbortController()
    review.controller = controller
    const check = async () => {
      const current = await validate()
      if (
        current.generationId !== context.generationId ||
        current.chainAccount.id !== context.chainAccount.id ||
        current.chainAccount.scope.keyDomainId !== context.chainAccount.scope.keyDomainId ||
        current.chainAccount.scope.accountId !== context.chainAccount.scope.accountId ||
        current.chainAccount.scope.chainId !== context.chainAccount.scope.chainId ||
        !requiresSigningInteraction(current.keyDomainSource) ||
        (await hardware.getUnlockEpoch()) !== review.epoch
      )
        throw new Error('EVM signing account changed')
      controller.signal.throwIfAborted()
    }
    try {
      await assertEvmSigningSummaryMatchesPrepared(prepared, command.summary)
      await check()
      const { device } = hardware
      const signer = await resolveEvmDeviceIdentity(context, mode, device.resolve.bind(device))
      if (signer.address.toLowerCase() !== prepared.from.toLowerCase())
        throw new Error('EVM signing address changed')
      await check()
      const signature = await hardware.sign(signer, serialized, {
        scope: context.chainAccount.scope,
        summary: command.summary,
        payloadFingerprint: command.payloadFingerprint,
        expiresAt,
        signal: controller.signal,
        validate: check
      })
      const signed = await createSignedTransaction(prepared, signature)
      assertEvmDeviceUnchanged(signer, await device.resolve(context.chainAccount, mode))
      await check()
      return signed
    } finally {
      this.external.delete(id)
    }
  }

  async cancel(
    context: EvmIdentityContext,
    commandId: string,
    validate: TransactionRequest['validate']
  ) {
    const id = parseSigningCommandId(commandId)
    const { scope } = context.chainAccount
    const review = this.external.get(id)
    if (review) {
      const owner = review.context.chainAccount.scope
      if (owner.keyDomainId === scope.keyDomainId && owner.accountId === scope.accountId) {
        review.controller?.abort()
        this.external.delete(id)
      }
    } else if (
      !requiresSigningInteraction(context.keyDomainSource) &&
      !id.startsWith('external:')
    ) {
      await this.options.runActiveOperation(async () => {
        await validate()
        await this.options.signer.cancel(scope.keyDomainId, id)
      })
    }
  }
}

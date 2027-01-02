import { hexToBytes, toHex, type Hex } from 'viem'
import type { ChainAccount } from '@/core/accounts/domain'
import type { DisplayedErc20Metadata } from '@/core/chains/evm/displayed-erc20-metadata'
import {
  getEvmExecutionCapabilities,
  type EvmExecutionCapabilities
} from '@/core/chains/evm/execution-capability'
import { parseChainId } from '@/core/chains/registry'
import {
  parseSigningCommandId,
  type PreparedSigningCommand,
  type SigningCommandId,
  type SigningExecution,
  type SigningSummary
} from '@/core/keyring/ports'
import type { TransactionAccountScope } from '@/core/transactions/domain'
import { parseSigningSummary } from '@/core/keyring/domain'
import { createEvmPersonalMessageSummary } from '@/core/keyring/domain/evm-personal-message-summary'
import {
  assertDeviceApprovalLive,
  assertEvmDeviceUnchanged,
  resolveEvmDeviceIdentity,
  type DeviceSign,
  type EvmDeviceApproval,
  type EvmDeviceBinding
} from '@/infrastructure/keyring/evm-device-adapter'
import type { HardwareEvmSigningContextResolver } from '@/infrastructure/keyring/hardware-evm-signing-context'
import { createEvmTypedDataSummary } from '@/infrastructure/keyring/multichain/evm-typed-data-summary'
import { parseEvmAccountBinding } from '@/core/chains/evm/account-binding'
import {
  resolveIdentity,
  type EvmIdentityContext
} from '@/infrastructure/chains/evm/evm-account-identity'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { evmTypedDataJsonForDigest } from '@/infrastructure/chains/evm/evm-typed-data-copy'
import type { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { sha256, utf8Bytes } from '@/infrastructure/keyring/multichain/signing-adapter-common'
import {
  evmPersonalSignatureRecovers,
  evmTypedDataSignatureRecovers
} from '@/infrastructure/chains/evm/evm-message-signature'

export type HardwareEvmMessageRequest = {
  readonly chainAccount: ChainAccount
  readonly mode: 'main' | 'private'
  readonly expectedAddress: string
} & (
  | { readonly kind: 'personal-sign'; readonly messageHex: string }
  | { readonly kind: 'typed-data'; readonly typedDataJson: string }
)

export type HardwareEvmMessageBinding = Omit<EvmDeviceApproval, 'scope'>

export type EvmMessageRequest = Readonly<
  {
    chainId: string
    mode: 'main' | 'private'
    address: string
    origin?: string
    hostTabId?: number
    hostDocumentId?: string
    signal?: AbortSignal
    displayTokenMetadata?: readonly DisplayedErc20Metadata[]
  } & (
    | { typedDataJson: string; purpose?: never; expiresAt?: never; clusterTransfer?: never }
    | {
        message: Uint8Array
        purpose?: HardwareEvmMessageBinding['purpose']
        expiresAt?: number
        clusterTransfer?: HardwareEvmMessageBinding['clusterTransfer']
      }
  )
>

export interface EvmMessageReview {
  readonly scope: TransactionAccountScope
  readonly generationId?: string
  readonly commandId: SigningCommandId
  readonly payloadFingerprint: string
  readonly expiresAt: number
}

type PreparedMessage = EvmMessageReview & {
  readonly generationId: string
  readonly summary: SigningSummary
}

export interface EvmMessageSigningOptions {
  readonly loadContext: (chainId: string) => Promise<EvmIdentityContext | null>
  readonly capabilities?: (
    ...args: Parameters<typeof getEvmExecutionCapabilities>
  ) => Pick<EvmExecutionCapabilities, 'personalSign' | 'typedData'>
  readonly signer: Pick<
    EvmMultichainSigningClient,
    'deriveGlobalPea' | 'prepare' | 'confirm' | 'cancel'
  >
  readonly hardware?: {
    resolve(
      context: EvmIdentityContext,
      mode: EvmMessageRequest['mode']
    ): Promise<{ readonly address: string }>
    sign(
      request: HardwareEvmMessageRequest,
      binding: HardwareEvmMessageBinding
    ): Promise<{ readonly signatureHex: string }>
    getUnlockEpoch(): Promise<string | null>
  }
  readonly now?: () => number
}

function parseMessage(request: EvmMessageRequest) {
  const { id: chainId, reference } = parseChainId(request.chainId)
  if (
    !/^eip155:[1-9][0-9]*$/.test(chainId) ||
    (request.mode !== 'main' && request.mode !== 'private') ||
    !/^0x[0-9a-fA-F]{40}$/.test(request.address) ||
    (request.purpose !== undefined &&
      (!('message' in request) ||
        request.origin !== undefined ||
        (request.purpose !== 'confidential-session' &&
          request.purpose !== 'confidential-order-status'))) ||
    (request.clusterTransfer !== undefined &&
      (!('message' in request) || request.origin !== undefined || request.purpose !== undefined)) ||
    (request.expiresAt !== undefined &&
      (!('message' in request) || !Number.isSafeInteger(request.expiresAt))) ||
    'message' in request === 'typedDataJson' in request
  )
    throw new Error('Invalid EVM message request')
  if ('message' in request) {
    if (!(request.message instanceof Uint8Array)) throw new Error('Invalid EVM personal message')
    const bytes = new Uint8Array(request.message)
    return { chainId, bytes, kind: 'personal-sign' as const, messageHex: toHex(bytes) }
  }
  const { typedDataJson } = request
  if (typeof typedDataJson !== 'string' || typedDataJson.length > 256 * 1024) {
    throw new Error('Invalid EVM typed data')
  }
  const typedData = JSON.parse(typedDataJson) as Record<string, unknown>
  const domain = typedData?.domain
  if (!domain || typeof domain !== 'object' || Array.isArray(domain)) {
    throw new Error('Invalid EVM typed data domain')
  }
  const domainId = (domain as Record<string, unknown>).chainId
  if (domainId !== undefined) {
    const numeric = typeof domainId === 'number' && Number.isSafeInteger(domainId)
    const encoded =
      typeof domainId === 'string' && /^(?:[1-9][0-9]*|0x[0-9a-fA-F]+)$/.test(domainId)
    if ((!numeric && !encoded) || BigInt(domainId) !== BigInt(reference)) {
      throw new Error('EVM typed data chain does not match the request')
    }
  }
  return {
    chainId,
    bytes: utf8Bytes(typedDataJson),
    kind: 'typed-data' as const,
    typedDataJson,
    typedData
  }
}

type Message = ReturnType<typeof parseMessage>

export function assertEvmMessageSignature(
  message:
    | { kind: 'typed-data'; typedData: Readonly<Record<string, unknown>> }
    | { kind: 'personal-sign'; messageHex: Hex },
  address: string,
  signature: string,
  failure = 'EVM signature does not match the approved message'
) {
  const valid =
    message.kind === 'typed-data'
      ? evmTypedDataSignatureRecovers(message.typedData, address, signature)
      : evmPersonalSignatureRecovers(address, message.messageHex, signature as Hex)
  if (!valid) throw new Error(failure)
}

function messagePayload(request: HardwareEvmMessageRequest, digestHex: string) {
  const { chainId } = request.chainAccount.scope
  const { expectedAddress } = request
  if (request.kind === 'personal-sign') {
    if (
      request.messageHex.length > 2 + 128 * 1024 ||
      !/^0x(?:[0-9a-fA-F]{2})*$/.test(request.messageHex)
    ) {
      throw new Error('Invalid hardware EVM message')
    }
    const messageHex = request.messageHex as Hex
    const bytes = hexToBytes(messageHex)
    return {
      message: { kind: request.kind, messageHex },
      bytes,
      summary: createEvmPersonalMessageSummary(chainId, expectedAddress, bytes, digestHex)
    }
  }
  if (request.kind !== 'typed-data' || request.typedDataJson.length > 256 * 1024) {
    throw new Error('Invalid hardware EVM typed data')
  }
  const typedData = JSON.parse(request.typedDataJson) as Readonly<Record<string, unknown>>
  if (!typedData || typeof typedData !== 'object' || Array.isArray(typedData)) {
    throw new Error('Invalid hardware EVM typed data')
  }
  return {
    message: { kind: request.kind, typedData },
    bytes: utf8Bytes(request.typedDataJson),
    summary: createEvmTypedDataSummary(chainId, expectedAddress, typedData)
  }
}

export function bindEvmMessageDevice(
  resolver: Pick<HardwareEvmSigningContextResolver, 'resolve'>,
  getUnlockEpoch: () => Promise<string | null>,
  sign: DeviceSign,
  now = Date.now
): NonNullable<EvmMessageSigningOptions['hardware']> {
  return {
    getUnlockEpoch,
    resolve: (context, mode) =>
      resolveEvmDeviceIdentity(context, mode, resolver.resolve.bind(resolver)),
    sign: (request, binding) =>
      requestHardwareEvmMessageSignature(resolver, request, binding, sign, now)
  }
}

async function requestHardwareEvmMessageSignature(
  resolver: Pick<HardwareEvmSigningContextResolver, 'resolve'>,
  request: HardwareEvmMessageRequest,
  binding: HardwareEvmMessageBinding,
  signMessage: DeviceSign,
  now = Date.now
): Promise<{ readonly signatureHex: string }> {
  const { chainAccount, mode, expectedAddress } = request
  const { scope } = chainAccount
  assertDeviceApprovalLive(binding, now)
  if (mode !== 'main' && mode !== 'private') throw new Error('Invalid EVM execution mode')
  const { message, bytes, summary } = messagePayload(request, binding.payloadFingerprint.digestHex)
  const reviewed = parseSigningSummary(binding.summary, {
    chainId: scope.chainId,
    family: 'evm',
    operation: 'message'
  })
  const digestHex = await sha256(bytes)
  if (
    binding.payloadFingerprint.algorithm !== 'sha256' ||
    binding.payloadFingerprint.digestHex !== digestHex ||
    JSON.stringify(summary) !== JSON.stringify(reviewed)
  ) {
    throw new Error('Hardware message does not match the review')
  }
  assertDeviceApprovalLive(binding, now)
  const signer: EvmDeviceBinding = await resolver.resolve(chainAccount, mode)
  if (signer.address.toLowerCase() !== expectedAddress.toLowerCase()) {
    throw new Error('Hardware account does not match the reviewed signer')
  }
  const approval: EvmDeviceApproval = {
    ...binding,
    scope,
    summary,
    payloadFingerprint: { algorithm: 'sha256', digestHex }
  }
  const { signatureHex } = await signMessage(signer, message, approval)
  assertEvmMessageSignature(
    message,
    signer.address,
    signatureHex,
    'Hardware signature does not match the reviewed message'
  )
  assertDeviceApprovalLive(binding, now)
  assertEvmDeviceUnchanged(signer, await resolver.resolve(chainAccount, mode))
  await approval.validate()
  assertDeviceApprovalLive(binding, now)
  return Object.freeze({ signatureHex })
}

export class EvmMessageExecution {
  private readonly now: () => number
  private readonly confirming = new Map<SigningCommandId, AbortController>()
  private readonly closed = new Map<SigningCommandId, number>()

  constructor(private readonly options: EvmMessageSigningOptions) {
    this.now = options.now ?? Date.now
  }

  async resolveAddress(
    context: EvmIdentityContext,
    mode: EvmMessageRequest['mode'],
    signal?: AbortSignal
  ): Promise<string> {
    signal?.throwIfAborted()
    const { chainAccount, keyDomainSource } = context
    const { chainId, keyDomainId } = chainAccount.scope
    if (!chainId.startsWith('eip155:') || (mode !== 'main' && mode !== 'private')) {
      throw new Error('Invalid EVM identity')
    }
    if (keyDomainSource.kind === 'hardware') {
      if (!this.options.hardware) throw new Error('EVM message signing is unavailable')
      const main = parseEvmAccountBinding(chainAccount, chainId)
      const { address } = await this.options.hardware.resolve(context, mode)
      signal?.throwIfAborted()
      if (
        !/^0x[0-9a-fA-F]{40}$/.test(address) ||
        (mode === 'main') !== (address.toLowerCase() === main.address.toLowerCase())
      )
        throw new Error('Invalid EVM execution address')
      return address
    }
    const identity = await resolveIdentity(context, mode, {
      resolvePrivateExecutionAddress: async (_, addressIndex) =>
        (await this.options.signer.deriveGlobalPea(keyDomainId, addressIndex, signal)).address
    })
    signal?.throwIfAborted()
    if (!identity) throw new Error('Invalid EVM execution address')
    return identity.identity.value
  }

  private async resolve(
    request: EvmMessageRequest,
    message: Message,
    review?: EvmMessageReview,
    signed = false
  ) {
    request.signal?.throwIfAborted()
    if (
      !signed &&
      request.expiresAt !== undefined &&
      (request.expiresAt <= this.now() || (review && review.expiresAt > request.expiresAt))
    ) {
      throw new Error('EVM message review is unavailable or expired')
    }
    const payloadFingerprint = await sha256(message.bytes)
    if (review && review.payloadFingerprint !== payloadFingerprint) {
      throw new Error('EVM message payload changed after review')
    }
    const context = await this.options.loadContext(message.chainId)
    if (!context) throw new Error('EVM message requires an active Account')
    const { chainAccount, generationId, keyDomainSource } = context
    if (chainAccount.scope.chainId !== message.chainId) throw new Error('EVM Account chain changed')
    const external = keyDomainSource.kind === 'hardware'
    const { keyDomainId, accountId } = chainAccount.scope
    const scope = Object.freeze({ keyDomainId, accountId })
    if (
      review &&
      (review.scope.keyDomainId !== keyDomainId ||
        review.scope.accountId !== accountId ||
        (review.generationId !== generationId &&
          !(
            signed &&
            review.generationId === undefined &&
            !review.commandId.startsWith('external:')
          )) ||
        (!signed && external !== review.commandId.startsWith('external:')))
    )
      throw new Error('EVM Account changed after review')

    const address = await this.resolveAddress(context, request.mode, request.signal)
    if (address.toLowerCase() !== request.address.toLowerCase()) {
      throw new Error('EVM message does not match the active Account')
    }
    if (!signed) {
      const capabilities = (this.options.capabilities ?? getEvmExecutionCapabilities)(
        keyDomainSource,
        {
          network: DEFAULT_NETWORK,
          mode: request.mode,
          bound: request.mode === 'private'
        }
      )
      if (!capabilities[message.kind === 'typed-data' ? 'typedData' : 'personalSign']) {
        throw new Error('EVM message operation is unsupported')
      }
    }
    const execution = (
      external
        ? {
            kind: 'external',
            request:
              message.kind === 'typed-data'
                ? { encoding: 'utf8', value: message.typedDataJson }
                : { encoding: 'hex', value: message.messageHex }
          }
        : { kind: 'internal' }
    ) satisfies SigningExecution
    let device: HardwareEvmMessageRequest | undefined
    if (execution.kind === 'external') {
      const identity = { chainAccount, mode: request.mode, expectedAddress: address }
      const payload = execution.request
      device =
        payload.encoding === 'utf8'
          ? { ...identity, kind: 'typed-data', typedDataJson: payload.value }
          : { ...identity, kind: 'personal-sign', messageHex: payload.value }
    }
    const binding = { scope, generationId, payloadFingerprint }
    if (review && !signed) {
      if (device) {
        const [, deadline, nonce] = review.commandId.split(':')
        if (
          !deadline ||
          !nonce ||
          !Number.isSafeInteger(Number(deadline)) ||
          review.expiresAt > Number(deadline) ||
          review.commandId !==
            (await this.externalId(device, binding, request, Number(deadline), nonce))
        ) {
          throw new Error('EVM message authorization changed after review')
        }
      }
      this.assertLive(review)
    }
    request.signal?.throwIfAborted()
    return { binding, device, chainAccount, execution }
  }

  private async externalId(
    device: HardwareEvmMessageRequest,
    binding: Pick<PreparedMessage, 'scope' | 'generationId' | 'payloadFingerprint'>,
    request: EvmMessageRequest,
    expiresAt: number,
    nonce: string = crypto.randomUUID()
  ) {
    const epoch = await this.options.hardware?.getUnlockEpoch()
    if (!epoch) throw new Error('Wallet is locked')
    const digest = await sha256(
      utf8Bytes(
        JSON.stringify([
          binding,
          device.chainAccount.id,
          device.chainAccount.scope.chainId,
          device.mode,
          device.expectedAddress.toLowerCase(),
          device.kind,
          request.origin,
          request.purpose,
          epoch,
          expiresAt,
          nonce
        ])
      )
    )
    return parseSigningCommandId(`external:${expiresAt}:${nonce}:${digest}`)
  }

  private assertLive(review: EvmMessageReview) {
    const now = this.now()
    for (const [command, deadline] of this.closed) if (deadline <= now) this.closed.delete(command)
    if (!Number.isSafeInteger(review.expiresAt) || review.expiresAt <= now) {
      throw new Error('EVM message review is unavailable or expired')
    }
  }

  private async prepareCommand(
    request: EvmMessageRequest,
    message: Message,
    {
      binding,
      device,
      chainAccount,
      execution
    }: Awaited<ReturnType<EvmMessageExecution['resolve']>>
  ): Promise<PreparedSigningCommand> {
    const { chainId } = message
    if (device) {
      const expiresAt = Math.min(this.now() + 10 * 60_000, request.expiresAt ?? Infinity)
      return {
        commandId: await this.externalId(device, binding, request, expiresAt),
        chainId,
        operation: 'message',
        summary: messagePayload(device, binding.payloadFingerprint).summary,
        payloadFingerprint: { algorithm: 'sha256', digestHex: binding.payloadFingerprint },
        execution,
        expiresAt
      }
    }
    const { addressIndex } = parseEvmAccountBinding(chainAccount, chainId)
    return this.options.signer.prepare(
      binding.scope.keyDomainId,
      message.kind === 'typed-data'
        ? {
            chainId,
            addressIndex,
            kind: request.mode === 'private' ? 'pea-evm-typed-data' : 'evm-typed-data',
            typedDataJson: message.typedDataJson
          }
        : {
            chainId,
            addressIndex,
            kind: request.mode === 'private' ? 'pea-evm-personal-message' : 'evm-personal-message',
            message: message.bytes
          },
      request.signal
    )
  }

  async prepare(request: EvmMessageRequest): Promise<PreparedMessage> {
    const message = parseMessage(request)
    const resolved = await this.resolve(request, message)
    const { binding, device } = resolved
    const prepared = await this.prepareCommand(request, message, resolved)
    const { commandId, summary } = prepared
    const expiresAt = Math.min(prepared.expiresAt, request.expiresAt ?? Infinity)
    try {
      request.signal?.throwIfAborted()
      if (
        prepared.execution.kind !== (device ? 'external' : 'internal') ||
        prepared.operation !== 'message' ||
        prepared.chainId !== message.chainId ||
        prepared.payloadFingerprint.algorithm !== 'sha256' ||
        prepared.payloadFingerprint.digestHex !== binding.payloadFingerprint ||
        summary.chainId !== message.chainId ||
        (summary.schema !== 'evm.typed-data.v1' && summary.schema !== 'evm.personal-message.v1') ||
        summary.fields.signer.toLowerCase() !== request.address.toLowerCase() ||
        (message.kind === 'typed-data'
          ? !evmTypedDataJsonForDigest(summary, message.typedDataJson)
          : summary.schema !== 'evm.personal-message.v1' ||
            summary.fields.message.sha256 !== binding.payloadFingerprint)
      ) {
        throw new Error('EVM message does not match the prepared command')
      }
      const review = Object.freeze({ ...binding, commandId, summary, expiresAt })
      this.assertLive(review)
      return review
    } catch (error) {
      if (!device)
        await this.options.signer.cancel(binding.scope.keyDomainId, commandId).catch(() => {})
      throw error
    }
  }

  async validate(
    request: EvmMessageRequest,
    review: EvmMessageReview,
    signature?: string
  ): Promise<void> {
    const message = parseMessage(request)
    await this.resolve(request, message, review, signature !== undefined)
    if (signature !== undefined) assertEvmMessageSignature(message, request.address, signature)
  }

  async confirm(
    request: EvmMessageRequest,
    review: EvmMessageReview,
    validate: () => Promise<void>
  ): Promise<string> {
    const { commandId } = review
    this.assertLive(review)
    if (this.closed.has(commandId)) throw new Error('EVM message review is already closed')
    if (this.confirming.has(commandId)) throw new Error('EVM message is already confirming')
    const controller = new AbortController()
    const signal = request.signal
      ? AbortSignal.any([request.signal, controller.signal])
      : controller.signal
    this.confirming.set(commandId, controller)
    try {
      const message = parseMessage(request)
      const check = async () => {
        signal.throwIfAborted()
        await validate()
        const current = await this.resolve(request, message, review)
        signal.throwIfAborted()
        return current
      }
      const { device } = await check()
      let signature: string
      if (device) {
        const signed = await this.options.hardware!.sign(device, {
          payloadFingerprint: { algorithm: 'sha256', digestHex: review.payloadFingerprint },
          summary: messagePayload(device, review.payloadFingerprint).summary,
          expiresAt: review.expiresAt,
          origin: request.origin,
          hostTabId: request.hostTabId,
          hostDocumentId: request.hostDocumentId,
          purpose: request.purpose,
          clusterTransfer: request.clusterTransfer,
          displayTokenMetadata: request.displayTokenMetadata,
          validate: async () => {
            await check()
          },
          signal
        })
        signature = signed.signatureHex
      } else {
        const result = await this.options.signer.confirm(
          review.scope.keyDomainId,
          commandId,
          signal
        )
        if (
          result.kind !== 'signature' ||
          result.signature.encoding !== 'hex' ||
          result.address?.toLowerCase() !== request.address.toLowerCase()
        ) {
          throw new Error('EVM signature does not match the active Account')
        }
        signature = result.signature.value
      }
      assertEvmMessageSignature(message, request.address, signature)
      await check()
      signal.throwIfAborted()
      this.closed.set(commandId, review.expiresAt)
      return signature
    } finally {
      this.confirming.delete(commandId)
    }
  }

  async cancel(review: EvmMessageReview): Promise<void> {
    this.confirming.get(review.commandId)?.abort()
    this.closed.set(review.commandId, review.expiresAt)
    if (!review.commandId.startsWith('external:')) {
      await this.options.signer.cancel(review.scope.keyDomainId, review.commandId)
    }
  }
}

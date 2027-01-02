import type { ChainId } from '@/core/chains/domain'
import type { KeyDomainId } from '@/core/keyring/domain'
import {
  parseSigningCommandId,
  type PreparedSigningCommand,
  type SigningCommandId,
  type SigningCommandResume,
  type SigningExecution,
  type SigningResult
} from '@/core/keyring/ports'
import type { DeviceSigningBinding, SigningInteraction } from './signing-adapter-common'

export interface DeviceAccount {
  readonly mode?: 'main' | 'private'
  readonly bindingId?: string
  readonly accountId: string
  readonly path: string
  readonly publicKey: string
  readonly address: string
}

export interface NativeDevice<Request, Response> {
  resolveAccount(
    domain: KeyDomainId,
    chainId: ChainId,
    index: number,
    mode?: 'main' | 'private'
  ): Promise<DeviceAccount | null>
  requestSignature(
    request: Request,
    binding: DeviceSigningBinding,
    account: DeviceAccount
  ): Promise<Response>
  reportFailure?: (tab: number | undefined, error: unknown, documentId?: string) => Promise<void>
}

interface NativePayload {
  readonly chainId: ChainId
  readonly accountIndex: number
}

export const HARDWARE_SIGNING_WINDOW_MS = 5 * 60_000

interface Review<Request> {
  readonly request: Request
  readonly bytes: string
  readonly digestHex: string
  readonly summary: PreparedSigningCommand['summary']
}

interface Pending<Request> {
  readonly keyDomainId: KeyDomainId
  readonly accountIndex: number
  readonly account: DeviceAccount
  readonly prepared: PreparedSigningCommand
  readonly request: Request
}

export class NativeSigningCommands<Payload extends NativePayload, Request, Response> {
  private readonly pending = new Map<SigningCommandId, Pending<Request>>()
  private readonly confirming = new Map<
    SigningCommandId,
    { domain: KeyDomainId; controller: AbortController }
  >()
  private readonly closed = new Map<SigningCommandId, number>()

  constructor(
    private readonly options: {
      readonly device?: NativeDevice<Request, Response>
      readonly now?: () => number
      readonly createCommandId?: () => string
    },
    private readonly review: (
      payload: Payload,
      account: DeviceAccount,
      saved?: PreparedSigningCommand
    ) => Promise<Review<Request>>,
    private readonly verify: (
      pending: Pending<Request>,
      response: Response
    ) => Promise<SigningResult>,
    private readonly mode: (payload: Payload) => 'main' | 'private' = () => 'main'
  ) {}

  private now() {
    return this.options.now?.() ?? Date.now()
  }

  async prepare(keyDomainId: KeyDomainId, payload: Payload, account: DeviceAccount) {
    const { request, bytes, digestHex, summary } = await this.review(payload, account)
    const commandId = parseSigningCommandId(this.options.createCommandId?.() ?? crypto.randomUUID())
    const now = this.now()
    for (const [id, expires] of this.closed) if (expires <= now) this.closed.delete(id)
    for (const [id, item] of this.pending)
      if (item.prepared.expiresAt <= now) this.pending.delete(id)
    if (this.pending.has(commandId) || this.confirming.has(commandId) || this.closed.has(commandId))
      throw new Error('Duplicate signing command')
    const prepared: PreparedSigningCommand = Object.freeze({
      commandId,
      chainId: payload.chainId,
      operation: summary.operation,
      summary,
      payloadFingerprint: Object.freeze({ algorithm: 'sha256' as const, digestHex }),
      execution: Object.freeze({
        kind: 'external' as const,
        request: Object.freeze({ encoding: 'base64' as const, value: bytes })
      }),
      expiresAt: now + HARDWARE_SIGNING_WINDOW_MS
    })
    this.pending.set(commandId, {
      keyDomainId,
      accountIndex: payload.accountIndex,
      account,
      prepared,
      request
    })
    return prepared
  }

  private async restore(
    domain: KeyDomainId,
    id: SigningCommandId,
    resume: SigningCommandResume<Payload>
  ) {
    const { prepared, payload, accountId } = resume
    const account = await this.options.device?.resolveAccount(
      domain,
      payload.chainId,
      payload.accountIndex,
      this.mode(payload)
    )
    if (!account || account.accountId !== accountId)
      throw new Error('Signing recovery binding: account changed')
    const review = await this.review(payload, account, prepared)
    if (
      prepared.commandId !== id ||
      prepared.chainId !== payload.chainId ||
      prepared.operation !== review.summary.operation ||
      prepared.execution.kind !== 'external' ||
      prepared.execution.request.encoding !== 'base64' ||
      prepared.execution.request.value !== review.bytes ||
      prepared.payloadFingerprint.algorithm !== 'sha256' ||
      prepared.payloadFingerprint.digestHex !== review.digestHex ||
      JSON.stringify(review.summary) !== JSON.stringify(prepared.summary)
    )
      throw new Error('Signing recovery binding is invalid or expired')
    return {
      keyDomainId: domain,
      accountIndex: payload.accountIndex,
      account,
      prepared,
      request: review.request
    }
  }

  refreshExpiry(domain: KeyDomainId, id: SigningCommandId, deadlineAt?: number): number | null {
    const pending = this.pending.get(id)
    if (!pending) return null
    if (pending.keyDomainId !== domain) throw new Error('Signing scope changed')
    const now = this.now()
    if (
      pending.prepared.expiresAt <= now ||
      (deadlineAt !== undefined && (!Number.isSafeInteger(deadlineAt) || deadlineAt <= now))
    ) {
      throw new Error('Signing request expired')
    }
    const expiresAt = Math.min(
      now + HARDWARE_SIGNING_WINDOW_MS,
      deadlineAt ?? Number.POSITIVE_INFINITY
    )
    if (!Number.isSafeInteger(expiresAt) || expiresAt <= now) {
      throw new Error('Signing request expired')
    }
    const prepared = Object.freeze({ ...pending.prepared, expiresAt })
    this.pending.set(id, { ...pending, prepared })
    return expiresAt
  }

  async confirm(
    domain: KeyDomainId,
    id: SigningCommandId,
    signal: AbortSignal | undefined,
    interaction: string | SigningInteraction | undefined,
    execution: SigningExecution | undefined,
    resume: SigningCommandResume<Payload> | undefined,
    internal: () => Promise<SigningResult>,
    purpose?: DeviceSigningBinding['purpose'],
    clusterTransfer?: DeviceSigningBinding['clusterTransfer']
  ): Promise<SigningResult> {
    const {
      origin,
      hostTabId,
      hostDocumentId,
      validate: authorize
    } = typeof interaction === 'string' ? { origin: interaction } : (interaction ?? {})
    const device = this.options.device
    const controller = new AbortController()
    const abort = () => controller.abort()
    let handedOff = false
    try {
      if (this.confirming.has(id)) throw new Error('Signing command is already confirming')
      if (this.closed.has(id))
        throw new Error('Signing recovery binding expired or already consumed')
      this.confirming.set(id, { domain, controller })
      signal?.throwIfAborted()
      signal?.addEventListener('abort', abort, { once: true })
      let pending = this.pending.get(id)
      if (!pending && execution?.kind === 'external' && resume)
        pending = await this.restore(domain, id, resume)
      if (!pending) {
        if (execution?.kind === 'external')
          throw new Error('Signing approval session expired; prepare the transfer again')
        const result = await internal()
        controller.signal.throwIfAborted()
        return result
      }
      const { account, prepared, accountIndex, request } = pending
      if (
        !device ||
        pending.keyDomainId !== domain ||
        prepared.execution.kind !== 'external' ||
        (execution &&
          (execution.kind !== 'external' ||
            execution.request.encoding !== 'base64' ||
            execution.request.value !== prepared.execution.request.value))
      )
        throw new Error('Signing recovery binding is invalid')
      this.pending.delete(id)
      this.closed.set(id, prepared.expiresAt)
      const validate = async () => {
        controller.signal.throwIfAborted()
        await authorize?.()
        const current = await device.resolveAccount(
          domain,
          prepared.chainId,
          accountIndex,
          account.mode
        )
        if (
          !current ||
          current.bindingId !== account.bindingId ||
          current.accountId !== account.accountId ||
          current.publicKey !== account.publicKey ||
          current.path !== account.path ||
          current.address !== account.address
        )
          throw new Error('Signing account changed')
        if (!Number.isSafeInteger(prepared.expiresAt) || this.now() >= prepared.expiresAt)
          throw new Error('Signing request expired')
        controller.signal.throwIfAborted()
      }
      await validate()
      handedOff = true
      const response = await device.requestSignature(
        request,
        {
          scope: { keyDomainId: domain, accountId: account.accountId, chainId: prepared.chainId },
          payloadFingerprint: prepared.payloadFingerprint,
          expiresAt: prepared.expiresAt,
          summary: prepared.summary,
          validate,
          signal: controller.signal,
          origin,
          hostTabId,
          hostDocumentId,
          purpose: prepared.operation === 'message' ? purpose : undefined,
          clusterTransfer: prepared.operation === 'message' ? clusterTransfer : undefined
        },
        account
      )
      controller.signal.throwIfAborted()
      const result = await this.verify(pending, response)
      await validate()
      return result
    } catch (error) {
      if (!handedOff && (hostTabId !== undefined || hostDocumentId !== undefined))
        await device?.reportFailure?.(hostTabId, error, hostDocumentId)
      throw error
    } finally {
      signal?.removeEventListener('abort', abort)
      if (this.confirming.get(id)?.controller === controller) this.confirming.delete(id)
    }
  }

  cancel(domain: KeyDomainId, id: SigningCommandId) {
    const pending = this.pending.get(id)
    const active = this.confirming.get(id)
    if ((pending && pending.keyDomainId !== domain) || (active && active.domain !== domain))
      throw new Error('Signing scope changed')
    active?.controller.abort()
    if (pending) this.closed.set(id, pending.prepared.expiresAt)
    return this.pending.delete(id) || this.closed.has(id)
  }

  destroy() {
    for (const active of this.confirming.values()) active.controller.abort()
    this.pending.clear()
    this.closed.clear()
  }
}

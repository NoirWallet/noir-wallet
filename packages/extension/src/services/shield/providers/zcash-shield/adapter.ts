import { fingerprintDirectConfidentialApproval } from '@/core/transactions/confidential-funding/confidential-funding-model'
import type { ShieldProviderAdapter, ZcashShieldExecutionRequest } from '../../definition'
import type { ShieldIntent, ShieldReview, ShieldScope, ShieldSubmitResult } from '../../types'

export interface ZcashShieldRuntime {
  recordPending(
    accountKey: string,
    transaction: Readonly<Record<string, unknown>>
  ): Promise<Readonly<{ id: string }>>
  startExecution(params: Readonly<Record<string, unknown>>): void
  rotateReceiveAddress(scope: ShieldScope): Promise<unknown>
  selectReceiveAddress(scope: ShieldScope, address: string): Promise<unknown>
  estimateShieldFee(marginalFeeZats: number, feeQuoteId?: string): Promise<unknown>
  hardwareSigner(scope: ShieldScope): Promise<boolean>
}

interface StoredReview {
  readonly fingerprint: string
  readonly intent: ShieldIntent
  readonly execution: ZcashShieldExecutionRequest
  readonly transactionId: string
  readonly expiresAt: number
}

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} is invalid`)
  return value
}

function executionOf(value: unknown): ZcashShieldExecutionRequest {
  if (typeof value !== 'object' || value === null) throw new Error('Shield execution is invalid')
  const body = value as Readonly<Record<string, unknown>>
  const transaction = body.transaction
  const execute = body.execute
  if (
    typeof body.accountKey !== 'string' ||
    typeof transaction !== 'object' ||
    transaction === null
  ) {
    throw new Error('Shield execution is invalid')
  }
  if (typeof execute !== 'object' || execute === null)
    throw new Error('Shield execution is invalid')
  return {
    accountKey: body.accountKey,
    transaction: transaction as Readonly<Record<string, unknown>>,
    execute: execute as Readonly<Record<string, unknown>>
  }
}

export function createZcashShieldAdapter(runtime: ZcashShieldRuntime): ShieldProviderAdapter {
  const reviews = new Map<string, StoredReview>()
  const remember = async (
    intent: ShieldIntent,
    execution: ZcashShieldExecutionRequest
  ): Promise<ShieldReview & { readonly transaction: Readonly<{ id: string }> }> => {
    if (await runtime.hardwareSigner(intent.scope)) {
      throw new Error('Hardware Shield transactions use the hardware signing flow')
    }
    const payloadFingerprint = await fingerprintDirectConfidentialApproval({ intent, execution })
    const transaction = await runtime.recordPending(execution.accountKey, execution.transaction)
    const reviewId = crypto.randomUUID()
    const expiresAt = Date.now() + 10 * 60_000
    reviews.set(reviewId, {
      fingerprint: payloadFingerprint,
      intent,
      execution,
      transactionId: transaction.id,
      expiresAt
    })
    return {
      reviewId,
      provider: 'zcash-shield',
      intent,
      estimate: { fees: [], receiveRaw: '0' },
      payloadFingerprint,
      signer: 'software',
      expiresAt,
      transaction
    }
  }
  return {
    async balances() {
      return []
    },
    async receiveTargets() {
      return []
    },
    async estimate() {
      return { fees: [], receiveRaw: '0' }
    },
    prepare(intent, request) {
      return remember(intent, executionOf(request))
    },
    async confirm(reviewId, payloadFingerprint): Promise<ShieldSubmitResult> {
      const stored = reviews.get(reviewId)
      reviews.delete(reviewId)
      if (!stored || stored.expiresAt <= Date.now() || stored.fingerprint !== payloadFingerprint) {
        throw new Error('Shield review expired. Review again.')
      }
      runtime.startExecution({
        ...stored.execution.execute,
        transactionId: stored.transactionId
      })
      return {
        status: 'submitted',
        operationId: stored.transactionId,
        transaction: { id: stored.transactionId }
      }
    },
    async getOperation() {
      return null
    },
    async cancel(id) {
      reviews.delete(id)
    },
    async resume() {
      return 0
    },
    async extension(method, params) {
      const body =
        typeof params === 'object' && params !== null
          ? (params as Readonly<Record<string, unknown>>)
          : {}
      switch (method) {
        case 'rotateReceiveAddress':
          return runtime.rotateReceiveAddress({
            network: text(body.network, 'Network') as ShieldScope['network'],
            walletId: text(body.walletId, 'Wallet'),
            accountId: text(body.accountId, 'Account')
          })
        case 'selectReceiveAddress':
          return runtime.selectReceiveAddress(
            {
              network: text(body.network, 'Network') as ShieldScope['network'],
              walletId: text(body.walletId, 'Wallet'),
              accountId: text(body.accountId, 'Account')
            },
            text(body.address, 'Shielded address')
          )
        case 'estimateShieldFee':
          return runtime.estimateShieldFee(
            Number(body.marginalFeeZats),
            typeof body.feeQuoteId === 'string' ? body.feeQuoteId : undefined
          )
        case 'prepare':
          return remember(body.intent as ShieldIntent, executionOf(body.execution))
        default:
          throw new Error('Shield extension is not supported')
      }
    }
  }
}

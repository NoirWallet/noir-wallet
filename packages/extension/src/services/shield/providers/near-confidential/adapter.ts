import type { ConfidentialFundingCoordinator } from './background/coordinator'
import type { ShieldProviderAdapter } from '../../definition'
import type { ShieldScope } from '../../types'

function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new Error(`${label} is invalid`)
  return value
}

function paramsOf(value: unknown): Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : {}
}

export interface NearConfidentialShieldAdapter extends ShieldProviderAdapter {
  readonly coordinator: ConfidentialFundingCoordinator
}

export function createNearConfidentialShieldAdapter(
  coordinator: ConfidentialFundingCoordinator
): NearConfidentialShieldAdapter {
  return {
    coordinator,
    async balances(scope: ShieldScope, options) {
      const balances = await coordinator.refreshBalances(
        { network: scope.network, keyDomainId: scope.walletId, accountId: scope.accountId },
        options?.force === true
      )
      return balances.flatMap(entry =>
        entry.tokenId
          ? [
              {
                asset: { chainId: scope.network, assetId: entry.tokenId },
                totalRaw: entry.available,
                spendableRaw: entry.available
              }
            ]
          : []
      )
    },
    async receiveTargets() {
      return []
    },
    async estimate() {
      return { fees: [], receiveRaw: '0' }
    },
    async prepare(intent, request) {
      const review = await coordinator.prepare((request ?? intent) as never, {
        recoverSoftwareAuthorization: true
      })
      return {
        reviewId: review.planId,
        provider: 'near-confidential',
        intent,
        estimate: {
          fees: [],
          receiveRaw: review.expectedOutputRaw ?? '0',
          expiresAt: review.expiresAt
        },
        payloadFingerprint: review.payloadFingerprint,
        signer: 'software',
        expiresAt: review.expiresAt
      }
    },
    async confirm(reviewId, payloadFingerprint) {
      const plan = await coordinator.confirm(reviewId, payloadFingerprint)
      return { status: 'submitted', operationId: plan.planId, transaction: plan }
    },
    async getOperation(operationId) {
      const plan = await coordinator.getPlan(operationId)
      return {
        operationId: plan.planId,
        provider: 'near-confidential',
        kind: plan.operation === 'swap' ? 'swap' : plan.operation === 'deposit' ? 'shield' : 'send',
        scope: {
          network: plan.network,
          walletId: plan.keyDomainId,
          accountId: plan.accountId
        },
        phase:
          plan.phase === 'ready'
            ? 'succeeded'
            : plan.phase === 'refunded'
              ? 'refunded'
              : plan.phase === 'cancelled'
                ? 'cancelled'
                : plan.phase === 'failed' || plan.phase === 'expired'
                  ? 'failed'
                  : 'processing',
        txHashes: [],
        updatedAt: plan.updatedAt
      }
    },
    async cancel(id) {
      await coordinator.cancel(id)
    },
    resume: () => coordinator.resumeAll(),
    extension(method, rawParams) {
      const params = paramsOf(rawParams)
      switch (method) {
        case 'prepare':
          return coordinator.prepare(params.request as never, {
            recoverSoftwareAuthorization: true
          })
        case 'preview':
          return params.clusterFeeOnly
            ? coordinator.preview(params.request as never, true)
            : coordinator.preview(params.request as never)
        case 'confirm':
          return coordinator.confirm(
            text(params.planId, 'Shield plan'),
            text(params.payloadFingerprint, 'Shield review fingerprint')
          )
        case 'get':
          return coordinator.getPlan(text(params.planId, 'Shield plan'))
        case 'checkSubmission':
          return coordinator.checkSubmission(text(params.planId, 'Shield plan'))
        case 'ensureDepositOrderStatus':
          return coordinator.ensureDepositOrderStatus(text(params.planId, 'Shield plan'))
        case 'cancel':
          return coordinator.cancel(text(params.planId, 'Shield plan')).then(() => true)
        case 'createExternalDeposit':
          return coordinator.createExternalDeposit(params.request as never)
        case 'getExternalDeposit':
          return coordinator.getExternalDeposit(text(params.depositId, 'Shield deposit'))
        case 'listExternalDeposits':
          return coordinator.listExternalDeposits(params.scope as never)
        case 'refreshExternalDeposit':
          return coordinator.refreshExternalDeposit(
            text(params.depositId, 'Shield deposit'),
            params.force !== false
          )
        default:
          throw new Error('Shield extension is not supported')
      }
    }
  }
}

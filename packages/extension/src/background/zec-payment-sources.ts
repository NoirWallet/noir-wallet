import { getConfidentialAvailableForAsset } from '@/core/services/confidential-funding'
import type { ConfidentialBalance } from '@/services/confidential/confidential-funding-api'
import type { ConfidentialFundingCoordinator } from './confidential-funding-coordinator'
import type { TaskFundingZcashQuote, ZcashFundingScope } from './task-funding-loop'
import {
  InsufficientZecError,
  type ZcashBalances,
  type ZcashFundingPort,
  type ZcashPaymentSource
} from './task-zcash-funding'

const INSTANT_PREFIX = 'instant:'
const BALANCE_TIMEOUT_MS = 2_000
const SIGN_IN_TIMEOUT_MS = 6_000

/** `instant` is ZEC already held in NEAR Confidential, which waits for no Zcash block. */
export type ZecPaymentSource = ZcashPaymentSource | 'instant'

export function isZecPaymentSource(value: unknown): value is ZecPaymentSource {
  return value === 'instant' || value === 'shielded' || value === 'transparent'
}

export type ZecPaymentBalances = ZcashBalances & Readonly<{ instant?: string }>

type ZcashQuoteInput = Extract<
  Parameters<ZcashFundingPort['quote']>[0],
  { readonly exactOutputRaw: string }
>

export interface ZecPaymentPort {
  readonly quote: (
    input: Omit<ZcashQuoteInput, 'source'> & Readonly<{ source: ZecPaymentSource }>
  ) => Promise<TaskFundingZcashQuote>
  readonly balances: (scope: ZcashFundingScope) => Promise<ZecPaymentBalances>
  readonly send: ZcashFundingPort['send']
  readonly status: ZcashFundingPort['status']
  readonly wasSent: ZcashFundingPort['wasSent']
  readonly discard: (quoteId: string) => Promise<void>
}

interface InstantZecDeps {
  readonly coordinator: () => Pick<
    ConfidentialFundingCoordinator,
    'prepare' | 'confirm' | 'cancel' | 'getPlan' | 'continuePlan' | 'refreshBalances'
  > | null
  /** The balances last read for this account, however old. */
  readonly lastBalances: (scope: ZcashFundingScope) => Promise<readonly ConfidentialBalance[]>
  readonly zec: Readonly<{
    chainId: string
    chainName: string
    assetId: string
    protocolAssetId: string
  }>
}

export function createZecPaymentPort(
  zcash: ZcashFundingPort,
  deps: InstantZecDeps
): ZecPaymentPort {
  // The content each plan was shown with, so that nothing else can be confirmed.
  const approvals = new Map<string, string>()

  const requireCoordinator = () => {
    const coordinator = deps.coordinator()
    if (!coordinator) throw new Error('NEAR Confidential is unavailable')
    return coordinator
  }

  const requirePlan = async (scope: ZcashFundingScope, planId: string) => {
    const plan = await requireCoordinator().getPlan(planId)
    if (
      plan.network !== scope.network ||
      plan.keyDomainId !== scope.keyDomainId ||
      plan.accountId !== scope.accountId
    ) {
      throw new Error('The NEAR Confidential payment belongs to another account')
    }
    return plan
  }

  const instantPlanId = (quoteId: string) =>
    quoteId.startsWith(INSTANT_PREFIX) ? quoteId.slice(INSTANT_PREFIX.length) : null

  const instantBalance = async (scope: ZcashFundingScope): Promise<string | undefined> => {
    const coordinator = deps.coordinator()
    if (!coordinator) return undefined
    const zecIn = (balances: readonly ConfidentialBalance[]) =>
      getConfidentialAvailableForAsset(balances, deps.zec.protocolAssetId) ?? '0'
    // The browser forgets the session when it closes: reopen it only for accounts that hold ZEC there.
    const signIn = zecIn(await deps.lastBalances(scope).catch(() => [])) !== '0'
    const balances = await Promise.race([
      coordinator.refreshBalances(scope, signIn, false, false).catch(() => null),
      new Promise<null>(resolve =>
        setTimeout(() => resolve(null), signIn ? SIGN_IN_TIMEOUT_MS : BALANCE_TIMEOUT_MS)
      )
    ])
    return balances ? zecIn(balances) : undefined
  }

  const quoteInstant = async (
    input: Omit<ZcashQuoteInput, 'source'>
  ): Promise<TaskFundingZcashQuote> => {
    const coordinator = requireCoordinator()
    const review = await coordinator
      .prepare({
        network: input.scope.network,
        keyDomainId: input.scope.keyDomainId,
        accountId: input.scope.accountId,
        operation: 'withdraw',
        sourceDomain: 'shield',
        destinationDomain: 'public',
        // The quote sets the ZEC to spend; this is only its lower bound.
        source: { ...deps.zec, amountRaw: '1' },
        destination: {
          chainId: input.destination.assetId.split('/')[0]!,
          chainName: input.destination.chainName,
          assetId: input.destination.assetId,
          protocolAssetId: input.destination.protocolAssetId
        },
        externalRecipient: input.recipient,
        swapType: 'EXACT_OUTPUT',
        exactOutputRaw: input.exactOutputRaw,
        slippageBps: input.slippageBps,
        // Two equal purchases are two payments.
        dedupKey: crypto.randomUUID()
      })
      .catch((error: unknown) => {
        if (error instanceof Error && error.message.startsWith('Shield balance is insufficient')) {
          throw new InsufficientZecError(null)
        }
        throw error
      })
    if (
      review.phase !== 'prepared' ||
      review.minimumOutputRaw !== input.exactOutputRaw ||
      review.expectedOutputRaw !== input.exactOutputRaw ||
      review.destinationAddress.toLowerCase() !== input.recipient.toLowerCase()
    ) {
      await coordinator.cancel(review.planId).catch(() => {})
      throw new Error('NEAR Confidential quote does not match the request')
    }
    approvals.set(review.planId, review.payloadFingerprint)
    return Object.freeze({
      quoteId: `${INSTANT_PREFIX}${review.planId}`,
      amountRaw: review.sourceAmountRaw,
      expectedOutputRaw: review.expectedOutputRaw,
      minimumOutputRaw: review.minimumOutputRaw,
      expiresAt: review.expiresAt,
      feeRaw: '0'
    })
  }

  return {
    quote: ({ source, ...input }) =>
      source === 'instant' ? quoteInstant(input) : zcash.quote({ ...input, source }),

    async balances(scope) {
      const [balances, instant] = await Promise.all([zcash.balances(scope), instantBalance(scope)])
      return instant === undefined ? balances : { ...balances, instant }
    },

    async send(scope, quoteId) {
      const planId = instantPlanId(quoteId)
      if (planId === null) return zcash.send(scope, quoteId)
      const fingerprint = approvals.get(planId)
      if (!fingerprint)
        throw new Error('The NEAR Confidential quote is unavailable; review it again')
      approvals.delete(planId)
      await requirePlan(scope, planId)
      await requireCoordinator().confirm(planId, fingerprint)
    },

    async status(scope, quoteId) {
      const planId = instantPlanId(quoteId)
      if (planId === null) return zcash.status(scope, quoteId)
      await requirePlan(scope, planId)
      const plan = await requireCoordinator().continuePlan(planId)
      const destinationHash = plan.withdraws[0]?.transactionHash
      const state =
        plan.phase === 'ready'
          ? 'success'
          : plan.phase === 'refunded'
            ? 'refunded'
            : plan.phase === 'failed' || plan.phase === 'expired' || plan.phase === 'cancelled'
              ? 'failed'
              : 'pending'
      return Object.freeze({
        state,
        swapping: true as const,
        expiresAt: plan.approvalExpiresAt,
        ...(destinationHash && /^0x[0-9a-fA-F]{64}$/.test(destinationHash)
          ? { destinationHash: destinationHash.toLowerCase() }
          : {})
      })
    },

    async wasSent(scope, quoteId) {
      const planId = instantPlanId(quoteId)
      if (planId === null) return zcash.wasSent(scope, quoteId)
      const plan = await requirePlan(scope, planId).catch((error: unknown) => {
        // Only plans that were never signed are deleted.
        if (error instanceof Error && error.message.endsWith('was not found')) return null
        throw error
      })
      // From the signature on, the payment can reach NEAR Intents.
      return Boolean(plan?.frozenRequest || plan?.withdraws.some(row => row.signedPayload))
    },

    async discard(quoteId) {
      const planId = instantPlanId(quoteId)
      if (planId === null) return zcash.discard(quoteId)
      approvals.delete(planId)
      await deps.coordinator()?.cancel(planId)
    }
  }
}

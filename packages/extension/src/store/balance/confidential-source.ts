import {
  CONFIDENTIAL_SESSION_REQUIRED_ERROR,
  type ExternalShieldDepositScope
} from '@/services/confidential'
import { NearTransferError } from '@/infrastructure/chains/near/near-transfer-preparer'
import { isNearAccessKeyUnavailableMessage } from '@/lib/near-access-key-unavailable'
import { ConfidentialFundingApiError } from '@/services/confidential/confidential-funding-api'
import type { ConfidentialBalance } from '@/services/confidential/confidential-funding-api'
import type { ConfidentialBalanceErrorCode } from '@/store/balance/transport'

function classifyBalanceReadError(error: unknown): ConfidentialBalanceErrorCode {
  if (
    error instanceof NearTransferError &&
    (error.code === 'access-key-not-found' || error.code === 'access-key-not-full-access')
  )
    return 'access_key_unavailable'
  if (error instanceof ConfidentialFundingApiError && error.status === 401)
    return 'authorization_required'
  if (error instanceof ConfidentialFundingApiError && error.status === 403)
    return 'account_unavailable'
  const message = error instanceof Error ? error.message : ''
  if (isNearAccessKeyUnavailableMessage(message)) return 'access_key_unavailable'
  if (
    message === 'Confidential authorization is required' ||
    message === CONFIDENTIAL_SESSION_REQUIRED_ERROR
  )
    return 'authorization_required'
  if (/account|wallet|network changed|locked|unlock|credential/i.test(message))
    return 'account_unavailable'
  return 'balance_unavailable'
}

type BalanceRefresh = Promise<readonly ConfidentialBalance[]>
export interface ConfidentialBalanceSource {
  refreshBalances(
    scope: ExternalShieldDepositScope,
    authorize: boolean,
    notifyPortfolio: boolean,
    allowInteraction?: boolean
  ): BalanceRefresh
}
type BalanceContext = Readonly<{
  coordinator: ConfidentialBalanceSource
  isCurrentBalanceScope: (scope: ExternalShieldDepositScope) => Promise<boolean>
}>
type BalanceRequest = Readonly<{
  scope: ExternalShieldDepositScope
  authorize: boolean
  automatic?: boolean
}>

const automaticReads = new WeakMap<ConfidentialBalanceSource, Map<string, BalanceRefresh>>()
const balanceRetryDelays = [2_000, 4_000, 8_000] as const

function recoverConfidentialBalances(
  { coordinator, isCurrentBalanceScope }: BalanceContext,
  { scope, authorize }: BalanceRequest
): BalanceRefresh {
  const pending = automaticReads.get(coordinator) ?? new Map<string, BalanceRefresh>()
  automaticReads.set(coordinator, pending)
  const key = JSON.stringify([scope.network, scope.keyDomainId, scope.accountId, authorize])
  const existing = pending.get(key)
  if (existing) return existing
  const operation = (async () => {
    let retryIndex = 0
    let authorizeRead = authorize
    let retryExpiredSession = authorize
    for (;;) {
      if (!(await isCurrentBalanceScope(scope))) throw new Error('Active Wallet Account changed')
      try {
        return await coordinator.refreshBalances(scope, authorizeRead, true, false)
      } catch (error) {
        if (
          retryExpiredSession &&
          error instanceof ConfidentialFundingApiError &&
          error.status === 401
        ) {
          retryExpiredSession = false
          authorizeRead = true
          continue
        }
        authorizeRead = false
        const delay = balanceRetryDelays[retryIndex++]
        if (delay === undefined || classifyBalanceReadError(error) !== 'balance_unavailable')
          throw error
        await new Promise<void>(resolve => setTimeout(resolve, delay))
      }
    }
  })().finally(() => pending.delete(key))
  pending.set(key, operation)
  return operation
}

export async function refreshConfidentialBalanceSource(
  context: BalanceContext,
  request: BalanceRequest
) {
  try {
    return await (request.automatic
      ? recoverConfidentialBalances(context, request)
      : context.coordinator.refreshBalances(request.scope, request.authorize, true))
  } catch (error) {
    const cause = error instanceof Error ? error : new Error('Shield balance unavailable')
    throw Object.assign(cause, { balanceErrorCode: classifyBalanceReadError(error) })
  }
}

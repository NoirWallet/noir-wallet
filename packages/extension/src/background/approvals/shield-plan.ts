import { ShieldProviderError } from '@/core/dapp/shield-provider'
import type { ConfidentialFundingCoordinator } from '@/services/shield/providers/near-confidential/background/coordinator'
import type { ShieldAccountScope } from '@/services/shield/providers/near-confidential/background/dapp-coordinator'

type ShieldApprovalAction = 'shieldReceive' | 'shieldTransfer'

function requireShieldOrigin(origin: string | undefined): string {
  if (typeof origin !== 'string' || origin.length === 0 || origin.length > 2048) {
    throw new ShieldProviderError(4100, 'This site is not authorized for Shield.')
  }
  try {
    const url = new URL(origin)
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.origin !== origin) {
      throw new Error('invalid origin')
    }
  } catch (error) {
    if (error instanceof ShieldProviderError) throw error
    throw new ShieldProviderError(4100, 'This site is not authorized for Shield.')
  }
  return origin
}

function sameShieldScope(left: ShieldAccountScope, right: ShieldAccountScope): boolean {
  return (
    left.network === right.network &&
    left.keyDomainId === right.keyDomainId &&
    left.accountId === right.accountId
  )
}

export interface ShieldSiteAccess {
  readonly origin?: string
  readonly scope: ShieldAccountScope
  readonly readScope: () => Promise<ShieldAccountScope | null>
  readonly readAuthorizationRevision: (
    origin: string,
    scope: ShieldAccountScope
  ) => Promise<number | null>
}

export async function requireConnectedShieldSite(
  access: ShieldSiteAccess,
  expectedRevision?: number
) {
  const origin = requireShieldOrigin(access.origin)
  const scope = await access.readScope()
  if (!scope) throw new ShieldProviderError(4100, 'Select an active account before using Shield.')
  if (!sameShieldScope(scope, access.scope)) {
    throw new ShieldProviderError(
      4100,
      'This site authorization changed. Review the request again.'
    )
  }
  const revision = await access.readAuthorizationRevision(origin, scope)
  if (revision === null)
    throw new ShieldProviderError(4100, 'This site is not authorized for the active account.')
  if (expectedRevision !== undefined && revision !== expectedRevision) {
    throw new ShieldProviderError(
      4100,
      'This site authorization changed. Review the request again.'
    )
  }
  return { origin, scope, revision }
}

const SHIELD_APPROVAL_FIELDS = [
  'amount',
  'symbol',
  'chainName',
  'assetId',
  'sourceAddress',
  'expectedReceive',
  'expectedSymbol',
  'quoteDifference',
  'feeSourceAmountRaw',
  'feeSourceDecimals',
  'feeBps',
  'networkFee',
  'networkFeeSymbol',
  'destinationAddress',
  'destinationChainName',
  'destinationSymbol',
  'destinationAssetId'
] as const

function shieldApprovalAwaiting(
  phase: string | undefined
): phase is undefined | 'prepared' | 'needs-auth' {
  return phase === undefined || phase === 'prepared' || phase === 'needs-auth'
}

function shieldApprovalSummary(prepared: object): Readonly<Record<string, string>> {
  const record = prepared as Record<string, unknown>
  const summary: Record<string, string> = { layer: 'near-confidential' }
  for (const key of SHIELD_APPROVAL_FIELDS) {
    const value = record[key]
    if (typeof value === 'string' && value.length > 0) summary[key] = value
  }
  return Object.freeze(summary)
}

export interface ShieldApprovalContext {
  readonly coordinator: ConfidentialFundingCoordinator
  readonly origin: string
  readonly scope: ShieldAccountScope
  readonly requestApproval?: (
    action: ShieldApprovalAction,
    summary: Readonly<Record<string, string>>
  ) => Promise<boolean>
  readonly verifySite: () => Promise<void>
}

async function requireShieldApproval(
  input: ShieldApprovalContext,
  action: ShieldApprovalAction,
  prepared: object
) {
  if (!input.requestApproval) throw new ShieldProviderError(4900, 'Shield approval is unavailable.')
  await input.verifySite()
  let approved: boolean
  try {
    approved = await input.requestApproval(action, shieldApprovalSummary(prepared))
  } catch {
    throw new ShieldProviderError(4900, 'Shield approval is unavailable.')
  }
  if (!approved)
    throw new ShieldProviderError(
      4001,
      action === 'shieldTransfer'
        ? 'The Shield transfer was rejected.'
        : 'The Shield receive was rejected.'
    )
  await input.verifySite()
}

export async function approveShieldPlan(
  input: ShieldApprovalContext,
  action: ShieldApprovalAction,
  prepared: Readonly<{ planId: string; phase?: string; payloadFingerprint: string }>
) {
  if (!shieldApprovalAwaiting(prepared.phase)) {
    return readAuthorizedShieldReport(input, prepared.planId)
  }
  try {
    await requireShieldApproval(input, action, prepared)
  } catch (error) {
    await input.coordinator.cancel(prepared.planId).catch(() => undefined)
    throw error
  }
  const plan = await input.coordinator
    .confirm(prepared.planId, prepared.payloadFingerprint, input.verifySite)
    .catch(async error => {
      if (error instanceof ShieldProviderError && error.code === 4100) {
        await input.coordinator.cancel(prepared.planId).catch(() => undefined)
      }
      throw error
    })
  await input.verifySite()
  return input.coordinator.reportStoredShieldDappPlan(plan)
}

export async function readAuthorizedShieldReport(
  input: Pick<ShieldApprovalContext, 'coordinator' | 'origin' | 'scope' | 'verifySite'>,
  operationId: string
) {
  await input.verifySite()
  const report = await input.coordinator.readShieldDappStatus({
    origin: input.origin,
    scope: input.scope,
    operationId
  })
  await input.verifySite()
  return report
}

export async function approveExternalShieldReceive(
  input: ShieldApprovalContext,
  prepared: Readonly<{ planId: string }>
) {
  await requireShieldApproval(input, 'shieldReceive', prepared)
  const report = await input.coordinator.submitShieldDappZcashReceive({
    origin: input.origin,
    scope: input.scope,
    operationId: prepared.planId,
    verifySite: input.verifySite
  })
  await input.verifySite()
  return report
}

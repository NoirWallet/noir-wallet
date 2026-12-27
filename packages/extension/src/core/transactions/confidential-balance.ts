import {
  confidentialBalanceChoice,
  getConfidentialAvailableForAsset,
  type ConfidentialPortfolioBalance
} from '@/core/portfolio/confidential-balances'

export interface ConfidentialBalanceReservationPlan {
  readonly planId: string
  readonly phase: string
  readonly resumePhase?: string
  readonly operation?: string
  readonly signerId: string
  readonly approvalExpiresAt: number
  readonly requiresDeposit: boolean
  readonly source: Readonly<{ protocolAssetId: string; amountRaw: string }>
  readonly splitSourceAmounts: readonly string[]
  readonly withdraws: readonly Readonly<{
    status: string
    signedPayload?: unknown
    intentHash?: string
    depositAddress: string
  }>[]
}

export function isConfidentialEvmSigner(signerId: string): boolean {
  return /^0x[0-9a-fA-F]{40}$/.test(signerId)
}

const TERMINAL_PHASES = new Set<string>([
  'ready',
  'partial',
  'refunded',
  'failed',
  'expired',
  'cancelled'
])

export function isTerminalPhase(phase: string): boolean {
  return TERMINAL_PHASES.has(phase)
}

export function normalizeStatus(value: string): string {
  return value.trim().toUpperCase()
}

function shieldWithdrawStillReserves(
  row: ConfidentialBalanceReservationPlan['withdraws'][number]
): boolean {
  const status = normalizeStatus(row.status)
  if (status === 'SUCCESS' || status === 'COMPLETED' || status === 'REFUNDED') return false
  return (
    status === 'SIGNED' ||
    status === 'PROCESSING' ||
    row.signedPayload !== undefined ||
    row.intentHash !== undefined ||
    row.depositAddress.length > 0
  )
}

export function assertUnreservedBalance(
  plans: readonly ConfidentialBalanceReservationPlan[],
  now: number,
  protocolAssetId: string,
  amountRaw: string,
  availableRaw: string,
  excludingPlanId?: string,
  signerId?: string
): void {
  const reserved =
    reservedShieldBalances(plans, now, excludingPlanId, signerId).get(protocolAssetId) ?? 0n
  if (BigInt(amountRaw) + reserved > BigInt(availableRaw)) {
    throw new Error('Shield balance is insufficient for this transfer')
  }
}

function reservationMatchesSigner(
  plan: ConfidentialBalanceReservationPlan,
  signerId: string
): boolean {
  if (isConfidentialEvmSigner(signerId)) return isConfidentialEvmSigner(plan.signerId)
  return plan.signerId === signerId
}

function reservedShieldBalances(
  plans: readonly ConfidentialBalanceReservationPlan[],
  now: number,
  excludingPlanId?: string,
  signerId?: string
): ReadonlyMap<string, bigint> {
  const reserved = new Map<string, bigint>()
  for (const plan of plans) {
    if (
      plan.planId === excludingPlanId ||
      isTerminalPhase(plan.phase) ||
      (plan.phase === 'prepared' && plan.approvalExpiresAt <= now) ||
      (signerId !== undefined && !reservationMatchesSigner(plan, signerId))
    )
      continue
    const phase = plan.phase === 'needs-auth' ? plan.resumePhase : plan.phase
    const withdrawsInFlight = plan.withdraws.some(shieldWithdrawStillReserves)
    if (
      plan.requiresDeposit &&
      !withdrawsInFlight &&
      (plan.operation !== 'cluster' ||
        (phase !== 'signing-withdraws' && phase !== 'submitting' && phase !== 'processing'))
    )
      continue
    const assetId = plan.source.protocolAssetId
    const amount = plan.requiresDeposit
      ? plan.splitSourceAmounts.reduce((sum, amount) => sum + BigInt(amount), 0n)
      : BigInt(plan.source.amountRaw)
    reserved.set(assetId, (reserved.get(assetId) ?? 0n) + amount)
  }
  return reserved
}

export function shieldBalanceCovers(
  plans: readonly ConfidentialBalanceReservationPlan[],
  now: number,
  protocolAssetId: string,
  amountRaw: string,
  balances: readonly ConfidentialPortfolioBalance[],
  signerId: string,
  excludingPlanId?: string
): boolean {
  const available = getConfidentialAvailableForAsset(balances, protocolAssetId) ?? '0'
  const reserved =
    reservedShieldBalances(plans, now, excludingPlanId, signerId).get(protocolAssetId) ?? 0n
  return BigInt(amountRaw) + reserved <= BigInt(available)
}

export function shieldSpendableByProtocol(
  groups: readonly Readonly<{
    signerId: string
    balances: readonly ConfidentialPortfolioBalance[]
  }>[],
  plans: readonly ConfidentialBalanceReservationPlan[],
  now: number
): ReadonlyMap<string, bigint> {
  const availableBySigner = groups.map(group => ({
    reserved: reservedShieldBalances(plans, now, undefined, group.signerId),
    available: confidentialBalanceChoice(group.balances)
  }))
  const protocolIds = new Set<string>()
  for (const group of availableBySigner) {
    for (const protocolAssetId of group.available.keys()) protocolIds.add(protocolAssetId)
  }
  const spendable = new Map<string, bigint>()
  for (const protocolAssetId of protocolIds) {
    let best = 0n
    for (const group of availableBySigner) {
      const amount = group.available.get(protocolAssetId)?.amount ?? 0n
      const reserved = group.reserved.get(protocolAssetId) ?? 0n
      const remaining = amount > reserved ? amount - reserved : 0n
      if (remaining > best) best = remaining
    }
    spendable.set(protocolAssetId, best)
  }
  return spendable
}

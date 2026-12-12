import {
  PORTFOLIO_BALANCE_FACETS,
  PORTFOLIO_BALANCE_TOTALS,
  PORTFOLIO_READ_ERROR_CODES,
  PORTFOLIO_READ_LIMITS,
  type PortfolioBalanceFacet,
  type PortfolioBalanceSnapshot,
  type PortfolioBalanceView,
  type PortfolioReadErrorCode,
  type PortfolioSourceStatus
} from './portfolio-types'

export interface PortfolioSourceState {
  readonly status: PortfolioSourceStatus
  readonly balances: readonly PortfolioBalanceSnapshot[]
  readonly errorCode?: PortfolioReadErrorCode
}

const PORTFOLIO_SOURCE_STATUSES = new Set<PortfolioSourceStatus>(['loading', 'ready', 'error'])
const PORTFOLIO_ERROR_CODES = new Set<PortfolioReadErrorCode>(PORTFOLIO_READ_ERROR_CODES)
const RAW_AMOUNT_PATTERN = /^(0|[1-9][0-9]*)$/
const BALANCE_TOTAL_KEYS = Object.keys(PORTFOLIO_BALANCE_TOTALS)
const BALANCE_FACET_KEYS = PORTFOLIO_BALANCE_FACETS.map(([field]) => field)
const SNAPSHOT_BALANCE_KEYS = ['assetId', 'updatedAt', ...BALANCE_TOTAL_KEYS]

function isRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function hasExactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = []
): boolean {
  const allowed = new Set([...required, ...optional])
  return (
    required.every(key => Object.prototype.hasOwnProperty.call(value, key)) &&
    Object.keys(value).every(key => allowed.has(key))
  )
}

export function isPortfolioRawAmount(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length <= PORTFOLIO_READ_LIMITS.rawAmountDigits &&
    RAW_AMOUNT_PATTERN.test(value)
  )
}

function parseTimestamp(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`${label} must be a non-negative safe integer`)
  }
  return value
}

function parsePortfolioBalanceAmounts(
  record: Record<string, unknown>,
  boundary: 'snapshot' | 'view'
): PortfolioBalanceView {
  const snapshot = boundary === 'snapshot'

  function readAmount(field: string, label: string): string {
    const value = record[field]
    if (!isPortfolioRawAmount(value)) {
      throw new Error(
        snapshot ? `${field} must be a bounded base-unit integer` : `Invalid ${label}`
      )
    }
    return value
  }

  const totals = {
    totalRaw: readAmount('totalRaw', PORTFOLIO_BALANCE_TOTALS.totalRaw),
    spendableRaw: readAmount('spendableRaw', PORTFOLIO_BALANCE_TOTALS.spendableRaw),
    availableRaw: readAmount('availableRaw', PORTFOLIO_BALANCE_TOTALS.availableRaw),
    pendingRaw: readAmount('pendingRaw', PORTFOLIO_BALANCE_TOTALS.pendingRaw)
  }
  const facets: Partial<Record<PortfolioBalanceFacet, string>> = {}
  for (const [field, label] of PORTFOLIO_BALANCE_FACETS) {
    if (record[field] !== undefined) facets[field] = readAmount(field, label)
  }

  const { totalRaw, spendableRaw, availableRaw, pendingRaw } = totals
  const {
    shieldableRaw,
    shieldedRaw,
    transparentRaw,
    bonsaiRaw,
    shieldedPendingRaw,
    transparentPendingRaw,
    bonsaiPendingRaw,
    mainRaw,
    privateRaw,
    privateOnchainRaw,
    confidentialRaw
  } = facets
  const total = BigInt(totalRaw)
  if (snapshot) {
    const spendable = BigInt(spendableRaw)
    if (
      spendable > total ||
      BigInt(availableRaw) > spendable ||
      BigInt(pendingRaw) > total ||
      (shieldableRaw !== undefined && BigInt(shieldableRaw) > total) ||
      (shieldedRaw !== undefined && BigInt(shieldedRaw) > total) ||
      (transparentRaw !== undefined && BigInt(transparentRaw) > total) ||
      (shieldedPendingRaw !== undefined &&
        shieldedRaw !== undefined &&
        BigInt(shieldedPendingRaw) > BigInt(shieldedRaw)) ||
      (transparentPendingRaw !== undefined &&
        transparentRaw !== undefined &&
        BigInt(transparentPendingRaw) > BigInt(transparentRaw))
    ) {
      throw new Error('Portfolio balance facets are inconsistent')
    }
  }
  if (
    (bonsaiRaw !== undefined && BigInt(bonsaiRaw) > total) ||
    (bonsaiPendingRaw !== undefined &&
      (bonsaiRaw === undefined || BigInt(bonsaiPendingRaw) > BigInt(bonsaiRaw))) ||
    (mainRaw === undefined) !== (privateRaw === undefined) ||
    (mainRaw !== undefined &&
      privateRaw !== undefined &&
      BigInt(mainRaw) + BigInt(privateRaw) !== total) ||
    (privateOnchainRaw === undefined) !== (confidentialRaw === undefined) ||
    (privateOnchainRaw !== undefined &&
      confidentialRaw !== undefined &&
      privateRaw !== undefined &&
      BigInt(privateOnchainRaw) + BigInt(confidentialRaw) !== BigInt(privateRaw))
  ) {
    throw new Error(
      snapshot
        ? 'Portfolio balance facets are inconsistent'
        : 'Portfolio account balance breakdown is inconsistent'
    )
  }
  return { ...totals, ...facets }
}

export function parsePortfolioBalanceView(record: Record<string, unknown>): PortfolioBalanceView {
  if (!hasExactKeys(record, BALANCE_TOTAL_KEYS, BALANCE_FACET_KEYS)) {
    throw new Error('Portfolio balance view has invalid fields')
  }
  return Object.freeze(parsePortfolioBalanceAmounts(record, 'view'))
}

export function parsePortfolioBalanceSnapshot(value: unknown): PortfolioBalanceSnapshot {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, SNAPSHOT_BALANCE_KEYS, BALANCE_FACET_KEYS) ||
    typeof value.assetId !== 'string' ||
    value.assetId.length === 0 ||
    value.assetId.trim() !== value.assetId ||
    value.assetId.length > 512
  ) {
    throw new Error('Invalid Portfolio balance')
  }
  return Object.freeze({
    assetId: value.assetId,
    ...parsePortfolioBalanceAmounts(value, 'snapshot'),
    updatedAt: parseTimestamp(value.updatedAt, 'balance.updatedAt')
  })
}

export function parsePortfolioSourceState(value: unknown): PortfolioSourceState {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ['status', 'balances'], ['errorCode']) ||
    typeof value.status !== 'string' ||
    !PORTFOLIO_SOURCE_STATUSES.has(value.status as PortfolioSourceStatus) ||
    !Array.isArray(value.balances) ||
    value.balances.length > PORTFOLIO_READ_LIMITS.balancesPerSource
  ) {
    throw new Error('Invalid Portfolio source state')
  }
  const status = value.status as PortfolioSourceStatus
  let errorCode: PortfolioReadErrorCode | undefined
  if (status === 'error') {
    if (
      typeof value.errorCode !== 'string' ||
      !PORTFOLIO_ERROR_CODES.has(value.errorCode as PortfolioReadErrorCode)
    ) {
      throw new Error('Invalid Portfolio source error state')
    }
    errorCode = value.errorCode as PortfolioReadErrorCode
  } else if (value.errorCode !== undefined) {
    throw new Error('Invalid Portfolio source error state')
  }
  const balances = Object.freeze(value.balances.map(parsePortfolioBalanceSnapshot))
  if (new Set(balances.map(balance => balance.assetId)).size !== balances.length) {
    throw new Error('Duplicate Portfolio asset balance')
  }
  return Object.freeze({
    status,
    balances,
    ...(errorCode === undefined ? {} : { errorCode })
  })
}

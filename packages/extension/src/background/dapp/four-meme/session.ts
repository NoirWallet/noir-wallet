import type { FourMemeDirection } from '@/core/dapp/four-meme/params'
import type { FourMemeScope } from '@/core/dapp/four-meme/params'

const approvedSessions = new Map<string, number>()
const MCA_APPROVAL_TTL_MS = 180_000

export function fourMemeApprovalSessionKey(input: {
  origin: string
  scope: FourMemeScope
  direction: FourMemeDirection
  referenceId: string
  requestId?: string
  amount: string
  from: string
  to: string
}): string {
  return [
    input.origin,
    input.scope.network,
    input.scope.keyDomainId,
    input.scope.accountId,
    input.direction,
    input.referenceId,
    input.requestId ?? '',
    input.amount,
    input.from.toLowerCase(),
    input.to.toLowerCase()
  ].join(':')
}

export function readFourMemeApproval(sessionKey: string): number {
  return approvedSessions.get(sessionKey) ?? 0
}

/** Keep the approval long enough for MCA creation, which can outlive a 30s quote. */
export function writeFourMemeApproval(
  sessionKey: string,
  expiresAt: number,
  requiresMcaSetup: boolean
): void {
  const until = requiresMcaSetup ? Math.max(expiresAt, Date.now() + MCA_APPROVAL_TTL_MS) : expiresAt
  approvedSessions.set(sessionKey, until)
}

export function hasFourMemeApproval(sessionKey: string): boolean {
  return readFourMemeApproval(sessionKey) > Date.now()
}

export const NEAR_CONFIDENTIAL_PROVIDER_LABEL = 'NEAR Confidential'

export type NearIntentsSwapType = 'EXACT_INPUT' | 'EXACT_OUTPUT'

export function isNearIntentsRouter(router: string | null | undefined): boolean {
  if (!router) return false
  const slug = router.trim().toLowerCase()
  return slug === 'near-confidential' || slug.includes('nearintents')
}

export function feeCoverageSwapType(mode: 'cover' | 'deduct'): NearIntentsSwapType {
  return mode === 'cover' ? 'EXACT_OUTPUT' : 'EXACT_INPUT'
}

export function swapTypeFeeCoverage(
  swapType: NearIntentsSwapType | null | undefined
): 'cover' | 'deduct' {
  return swapType === 'EXACT_OUTPUT' ? 'cover' : 'deduct'
}

/** EXACT_OUTPUT debits the quoted amountIn. EXACT_INPUT debits the amount the user entered. */
export function quotedDebitRaw(
  swapType: NearIntentsSwapType | null | undefined,
  requestedRaw: string,
  quotedDebit: string | null | undefined
): string {
  return swapType === 'EXACT_OUTPUT' && quotedDebit ? quotedDebit : requestedRaw
}

/** Recipient lines for the shared fee-coverage control. */
export function confidentialFeeCoverageAmounts(input: {
  readonly entered: string | null | undefined
  readonly quotedReceive: string | null | undefined
  readonly exactInput: boolean
}): { readonly coveredAmount: string | null; readonly deductedAmount: string | null } {
  const entered = input.entered?.trim() || null
  const quoted = input.quotedReceive?.trim() || null
  return {
    coveredAmount: entered,
    deductedAmount: input.exactInput ? quoted : null
  }
}

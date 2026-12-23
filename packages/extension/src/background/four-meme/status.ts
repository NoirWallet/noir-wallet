/** Clock skew allowance when matching a Zcash receive to the BSC confirm time. */
const FOUR_MEME_RECEIVE_SKEW_SECONDS = 600

export interface FourMemeZcashHistoryEntry {
  readonly kind: string
  readonly amount_zatoshis: number
  readonly timestamp: number | null
  readonly transparent_received_zatoshis?: number
}

function isIncomingFourMemeReceive(entry: FourMemeZcashHistoryEntry): boolean {
  if (Number(entry.transparent_received_zatoshis ?? 0) > 0) return true
  return entry.kind === 'receive' && entry.amount_zatoshis > 0
}

/** True when a shielded receive landed after the four.meme source transaction confirmed. */
export function hasFourMemeDestinationReceive(
  entries: readonly FourMemeZcashHistoryEntry[],
  sinceMs: number
): boolean {
  const sinceSec = Math.max(0, Math.floor(sinceMs / 1000) - FOUR_MEME_RECEIVE_SKEW_SECONDS)
  return entries.some(entry => {
    if (!isIncomingFourMemeReceive(entry)) return false
    if (entry.timestamp == null || entry.timestamp === 0) return true
    return entry.timestamp >= sinceSec
  })
}

/** Shield is complete after the source tx succeeds and the shielded wallet receives ZEC. */
export function isFourMemeShieldSettled(input: {
  readonly sourceSucceeded: boolean
  readonly destinationReceived: boolean
}): boolean {
  return input.sourceSucceeded && input.destinationReceived
}

/** Unshield is complete only after this request increases the receiving-address ZEC. */
export function isFourMemeUnshieldSettled(input: {
  readonly currentBalanceRaw: string
  readonly previousBalanceRaw?: string
  readonly depositAfterStart: boolean
}): boolean {
  if (input.previousBalanceRaw !== undefined) {
    return BigInt(input.currentBalanceRaw) > BigInt(input.previousBalanceRaw)
  }
  return input.depositAfterStart
}

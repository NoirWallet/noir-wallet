const NEAR_CREATION_ACCESS_OBSERVATIONS = [
  'missing-account',
  'full-access',
  'present',
  'unknown'
] as const

export type NearCreationAccessObservation = (typeof NEAR_CREATION_ACCESS_OBSERVATIONS)[number]

export type NearCreationAccountPresence = Extract<
  NearCreationAccessObservation,
  'missing-account' | 'present' | 'unknown'
>

export type NearCreationTransactionState =
  | 'unknown'
  | 'confirming'
  | 'failed'
  | 'final'
  | 'unavailable'

export type NearAccountCreationPollStep =
  | { readonly status: 'full-access' }
  | { readonly status: 'transaction-failed' }
  | { readonly status: 'timeout' }
  | { readonly status: 'abandoned' }

export async function pollNearAccountCreation(input: {
  readonly now: () => number
  readonly sleep: (ms: number, signal: AbortSignal) => Promise<void>
  readonly submittedAt: number
  readonly deadlineMs: number
  readonly intervalMs: number
  readonly signal: AbortSignal
  readonly stillPending: (signal: AbortSignal) => Promise<boolean>
  readonly transactionStatus: (signal: AbortSignal) => Promise<NearCreationTransactionState>
  readonly observeAccess: (signal: AbortSignal) => Promise<NearCreationAccessObservation>
}): Promise<NearAccountCreationPollStep> {
  const deadline = input.submittedAt + input.deadlineMs
  while (input.now() < deadline) {
    if (input.signal.aborted) return { status: 'abandoned' }
    const pending = await input.stillPending(input.signal)
    if (input.signal.aborted) return { status: 'abandoned' }
    if (!pending) return { status: 'abandoned' }
    let transaction: NearCreationTransactionState
    try {
      transaction = await input.transactionStatus(input.signal)
    } catch (error) {
      if (input.signal.aborted) return { status: 'abandoned' }
      throw error
    }
    if (input.signal.aborted) return { status: 'abandoned' }
    if (transaction === 'failed') return { status: 'transaction-failed' }
    let observation: NearCreationAccessObservation
    try {
      observation = await input.observeAccess(input.signal)
    } catch (error) {
      if (input.signal.aborted) return { status: 'abandoned' }
      throw error
    }
    if (input.signal.aborted) return { status: 'abandoned' }
    if (observation === 'full-access') return { status: 'full-access' }
    const remaining = deadline - input.now()
    if (remaining <= 0) break
    await input.sleep(Math.min(input.intervalMs, remaining), input.signal)
  }
  if (input.signal.aborted) return { status: 'abandoned' }
  return { status: 'timeout' }
}

export function combineNearCreationObservations(
  observations: readonly NearCreationAccessObservation[]
): NearCreationAccessObservation {
  if (observations.length === 0 || observations.some(item => item === 'unknown')) return 'unknown'
  if (observations.every(item => item === 'full-access')) return 'full-access'
  if (observations.every(item => item === 'missing-account')) return 'missing-account'
  // A missing account and an existing account cannot both be true.
  if (observations.some(item => item === 'missing-account')) return 'unknown'
  return 'present'
}

export async function readNearCreationObservation(input: {
  readonly accountId: string
  readonly publicKeys: readonly string[]
  readonly signal?: AbortSignal
  readonly viewAccount?: (
    accountId: string,
    signal?: AbortSignal
  ) => Promise<NearCreationAccountPresence>
  readonly viewAccessKey: (
    accountId: string,
    publicKey: string,
    signal?: AbortSignal
  ) => Promise<NearCreationAccessObservation>
}): Promise<NearCreationAccessObservation> {
  const signal = input.signal
  if (input.viewAccount) {
    let presence: NearCreationAccountPresence
    try {
      presence = await input.viewAccount(input.accountId, signal)
    } catch (error) {
      if (signal?.aborted) throw error
      presence = 'unknown'
    }
    if (signal?.aborted) throw signal.reason
    if (presence === 'missing-account' || presence === 'unknown') return presence
  }
  const observations: NearCreationAccessObservation[] = []
  for (const publicKey of input.publicKeys) {
    if (signal?.aborted) throw signal.reason
    observations.push(await input.viewAccessKey(input.accountId, publicKey, signal))
  }
  return combineNearCreationObservations(observations)
}

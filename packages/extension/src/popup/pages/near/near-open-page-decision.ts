export type NearOpenPageSurface = 'new-wallet' | 'choice' | 'recovery'

export type NearOpenPageKind = 'named' | 'implicit'

export type NearOpenPageWrite = 'idle' | 'writing' | 'written'

export interface NearOpenPageDecisionInput {
  readonly surface: NearOpenPageSurface
  readonly pending: boolean
  readonly phraseInMemory: boolean
  readonly chainCreated: boolean
  readonly write: NearOpenPageWrite
  readonly kind: NearOpenPageKind
  readonly commitCreated: boolean
}

export interface NearOpenPageDecision {
  readonly showBack: boolean
  readonly backDisabled: boolean
  readonly mayWrite: boolean
  readonly mayLeave: boolean
}

export function nearOpenPageDecision(input: NearOpenPageDecisionInput): NearOpenPageDecision {
  const showBack =
    input.surface !== 'recovery' &&
    input.write !== 'written' &&
    (!input.pending || input.phraseInMemory)
  return {
    showBack,
    backDisabled: showBack && input.write === 'writing',
    mayWrite: input.chainCreated && input.write === 'idle',
    mayLeave: mayLeave(input)
  }
}

function mayLeave(input: NearOpenPageDecisionInput): boolean {
  if (!input.chainCreated) return false
  if (input.surface === 'recovery') return input.commitCreated
  if (input.write !== 'written') return false
  if (input.surface === 'choice' || input.kind === 'implicit') return true
  return input.commitCreated
}

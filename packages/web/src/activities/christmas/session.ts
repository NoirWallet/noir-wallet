import type { CodesSnapshot, ScratchCode } from './api'

export type ScratchSession =
  | { readonly phase: 'hidden' }
  | {
      readonly phase: 'locked'
      readonly address: string
      readonly total: number
      readonly cards: readonly ScratchCode[]
    }
  | {
      readonly phase: 'unlocked'
      readonly address: string
      readonly cards: readonly ScratchCode[]
    }

export function hiddenSession(): ScratchSession {
  return { phase: 'hidden' }
}

export function sessionFromCodes(
  address: string | null,
  snapshot: CodesSnapshot | null
): ScratchSession {
  if (!address || snapshot === null) return hiddenSession()
  if (snapshot.total <= 0 && snapshot.list.length === 0) return hiddenSession()
  if (!snapshot.unlocked) {
    return {
      phase: 'locked',
      address,
      total: snapshot.total,
      cards: snapshot.list
    }
  }
  return {
    phase: 'unlocked',
    address,
    cards: snapshot.list
  }
}

export function cardsForDisplay(session: ScratchSession): readonly ScratchCode[] {
  if (session.phase === 'hidden') return []
  if (session.phase === 'locked') return session.cards.slice(0, 3)
  return session.cards
}

export function sessionHasCards(session: ScratchSession): boolean {
  if (session.phase === 'hidden') return false
  if (session.phase === 'locked') return session.total > 0
  return session.cards.length > 0
}

export function remainingReadyCodes(session: ScratchSession): readonly ScratchCode[] {
  if (session.phase !== 'unlocked') return []
  return session.cards.filter(card => card.status === 'READY')
}

export function mergeScratchedCodes(
  snapshot: CodesSnapshot,
  scratched: readonly ScratchCode[]
): CodesSnapshot {
  if (scratched.length === 0) return snapshot
  const byCode = new Map(scratched.map(code => [code.code, code]))
  return {
    ...snapshot,
    list: snapshot.list.map(code => byCode.get(code.code) ?? code)
  }
}

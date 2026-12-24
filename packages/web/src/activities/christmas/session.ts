import { mockBonusCard, mockLockedSession, type ScratchCard, type ScratchSession } from './mock'

export function hiddenSession(): ScratchSession {
  return { phase: 'hidden' }
}

export function sessionForAddress(address: string | null): ScratchSession {
  if (!address) return hiddenSession()
  const session = mockLockedSession(address)
  if (session.phase === 'hidden' || session.cards.length === 0) return hiddenSession()
  return session
}

export function unlockSession(session: ScratchSession): ScratchSession {
  if (session.phase !== 'locked') return session
  return {
    phase: 'unlocked',
    address: session.address,
    cards: [...session.cards, mockBonusCard()],
    revealedIds: []
  }
}

export function revealCards(session: ScratchSession, ids: readonly string[]): ScratchSession {
  if (session.phase !== 'unlocked' || ids.length === 0) return session
  const revealed = new Set(session.revealedIds)
  let changed = false
  for (const id of ids) {
    if (!session.cards.some(card => card.id === id) || revealed.has(id)) continue
    revealed.add(id)
    changed = true
  }
  if (!changed) return session
  return { ...session, revealedIds: [...revealed] }
}

export function remainingCardIds(session: ScratchSession): readonly string[] {
  if (session.phase !== 'unlocked') return []
  const revealed = new Set(session.revealedIds)
  return session.cards.filter(card => !revealed.has(card.id)).map(card => card.id)
}

export function cardsForDisplay(session: ScratchSession): readonly ScratchCard[] {
  if (session.phase === 'hidden') return []
  if (session.phase === 'locked') return session.cards.slice(0, 3)
  return session.cards
}

export function sessionHasCards(session: ScratchSession): boolean {
  return session.phase !== 'hidden' && session.cards.length > 0
}

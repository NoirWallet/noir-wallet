/**
 * A new 24-word NEAR key stays in memory for ten minutes.
 * The words are never written to extension storage.
 */
import type { NearAccessKeyChainId, NearAccessKeyScheme } from '@/core/chains/near/access-keys'

export const NEAR_ACCESS_KEY_DRAFT_TTL_MS = 10 * 60 * 1000

export interface NearAccessKeyDraft {
  readonly draftId: string
  readonly network: 'mainnet' | 'testnet'
  readonly walletId: string
  readonly accountId: string
  readonly chainId: NearAccessKeyChainId
  readonly keyDomainId: string
  readonly credentialGenerationId: string
  readonly scheme: NearAccessKeyScheme
  readonly words: readonly string[]
  readonly confirmIndexes: readonly [number, number]
  readonly publicKey: string
  readonly attachmentId: string
  readonly expiresAt: number
}

export interface NearAccessKeyDraftScope {
  readonly network: 'mainnet' | 'testnet'
  readonly walletId: string
  readonly accountId: string
}

export function createNearAccessKeyDraftStore(
  now: () => number = Date.now,
  ttlMs: number = NEAR_ACCESS_KEY_DRAFT_TTL_MS
) {
  const drafts = new Map<string, NearAccessKeyDraft>()

  function drop(draftId: string): NearAccessKeyDraft | null {
    const draft = drafts.get(draftId) ?? null
    if (!draft) return null
    drafts.delete(draftId)
    return draft
  }

  return {
    ttlMs,
    put(draft: NearAccessKeyDraft): void {
      drafts.set(draft.draftId, draft)
    },
    read(scope: NearAccessKeyDraftScope, draftId: string): NearAccessKeyDraft | null {
      const draft = drafts.get(draftId)
      if (!draft || !sameScope(draft, scope)) return null
      return draft
    },
    discard(scope: NearAccessKeyDraftScope, draftId: string): NearAccessKeyDraft | null {
      const draft = drafts.get(draftId)
      if (!draft || !sameScope(draft, scope)) return null
      return drop(draftId)
    },
    forScope(scope: NearAccessKeyDraftScope): readonly NearAccessKeyDraft[] {
      return Object.freeze([...drafts.values()].filter(draft => sameScope(draft, scope)))
    },
    discardAll(): readonly NearAccessKeyDraft[] {
      const dropped = Object.freeze([...drafts.values()])
      drafts.clear()
      return dropped
    },
    sweepExpired(): readonly NearAccessKeyDraft[] {
      const expired: NearAccessKeyDraft[] = []
      for (const draft of drafts.values()) {
        if (draft.expiresAt <= now()) expired.push(draft)
      }
      for (const draft of expired) drafts.delete(draft.draftId)
      return Object.freeze(expired)
    }
  }
}

export type NearAccessKeyDraftStore = ReturnType<typeof createNearAccessKeyDraftStore>

function sameScope(draft: NearAccessKeyDraft, scope: NearAccessKeyDraftScope): boolean {
  return (
    draft.network === scope.network &&
    draft.walletId === scope.walletId &&
    draft.accountId === scope.accountId
  )
}

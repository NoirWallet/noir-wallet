import { create } from 'zustand'
import type { DAppExecutionModeScope } from '@/core/dapp/dapp-execution-mode'

export type SetupStatus = 'loading' | 'available' | 'complete' | 'error'

interface IncognitoSetupStore {
  readonly entries: ReadonlyMap<string, SetupStatus>
  update: (key: string, status: SetupStatus) => void
  clear: () => void
}

export function incognitoSetupScopeKey(scope: DAppExecutionModeScope): string {
  return JSON.stringify([scope.network, scope.keyDomainId, scope.accountId])
}

export const useIncognitoSetupStore = create<IncognitoSetupStore>(set => ({
  entries: new Map(),
  update: (key, status) =>
    set(state => {
      if (state.entries.get(key) === status) return state
      return { entries: new Map(state.entries).set(key, status) }
    }),
  clear: () => set({ entries: new Map() })
}))

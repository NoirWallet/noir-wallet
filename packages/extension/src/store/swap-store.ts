import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { createChromeStorageAdapter } from '@/lib/chrome-storage-adapter'
import type { AddressType } from '@/types'
import type { RheaSwapQuoteMode } from '@/core/swap/rhea-quote-view'
import {
  normalizeSavedSwapTokenSelection,
  type SavedSwapTokenSelection
} from './saved-swap-selection'

export {
  inferSavedWrapNative,
  normalizeSavedSwapTokenSelection,
  type SavedSwapTokenSelection
} from './saved-swap-selection'

const MAX_RECENT_ADDRESSES = 5
export const SWAP_PREFERENCES_STORAGE_KEY = 'swap_preferences'
export type SwapQuoteSettings = Pick<SwapPreferences, 'slippage' | 'quoteMode'>

type PersistedSwapPreferences = Pick<
  SwapPreferences,
  | 'slippage'
  | 'quoteMode'
  | 'addressType'
  | 'recentRefundAddresses'
  | 'recentRecipientAddresses'
  | 'tokenSelections'
>

interface SwapPreferences {
  slippage: number
  quoteMode: RheaSwapQuoteMode
  addressType: AddressType
  recentRefundAddresses: Record<string, string[]>
  recentRecipientAddresses: Record<string, string[]>
  tokenSelections: Record<string, SavedSwapTokenSelection>

  setQuoteSettings: (settings: SwapQuoteSettings) => void
  setAddressType: (type: AddressType) => void
  addRecentRefundAddress: (chain: string, address: string) => void
  addRecentRecipientAddress: (chain: string, address: string) => void
  getRecentRefundAddresses: (chain: string) => string[]
  getRecentRecipientAddresses: (chain: string) => string[]
  setSavedTokenSelection: (scope: string, selection: SavedSwapTokenSelection) => void
}

let tokenSelectionsAtHydrationStart: SwapPreferences['tokenSelections'] | undefined

function addToRecent(
  record: Record<string, string[]>,
  chain: string,
  address: string
): Record<string, string[]> {
  const list = record[chain] || []
  const filtered = list.filter(a => a !== address)
  return {
    ...record,
    [chain]: [address, ...filtered].slice(0, MAX_RECENT_ADDRESSES)
  }
}

export const useSwapPreferences = create<SwapPreferences>()(
  persist(
    (set, get) => ({
      slippage: 1,
      quoteMode: 'best-price',
      addressType: 'shielded',
      recentRefundAddresses: {},
      recentRecipientAddresses: {},
      tokenSelections: {},

      setQuoteSettings: ({ slippage, quoteMode }) => set({ slippage, quoteMode }),
      setAddressType: type => set({ addressType: type }),
      setSavedTokenSelection: (scope, selection) => {
        if (!scope) return
        const normalized = normalizeSavedSwapTokenSelection(selection)
        set(state => ({
          tokenSelections: { ...state.tokenSelections, [scope]: normalized }
        }))
      },
      addRecentRefundAddress: (chain, address) => {
        if (!address.trim()) return
        set({ recentRefundAddresses: addToRecent(get().recentRefundAddresses, chain, address) })
      },

      addRecentRecipientAddress: (chain, address) => {
        if (!address.trim()) return
        set({
          recentRecipientAddresses: addToRecent(get().recentRecipientAddresses, chain, address)
        })
      },

      getRecentRefundAddresses: chain => get().recentRefundAddresses[chain] || [],
      getRecentRecipientAddresses: chain => get().recentRecipientAddresses[chain] || []
    }),
    {
      name: SWAP_PREFERENCES_STORAGE_KEY,
      storage: createChromeStorageAdapter('local') as any,
      version: 2,
      onRehydrateStorage: state => {
        tokenSelectionsAtHydrationStart = state.tokenSelections
      },
      merge: (persisted, current) => {
        if (!persisted || typeof persisted !== 'object' || Array.isArray(persisted)) return current
        const restored = { ...current, ...persisted }
        const normalizeSelections = (selections: SwapPreferences['tokenSelections'] | undefined) =>
          Object.fromEntries(
            Object.entries(selections ?? {}).map(([scope, selection]) => [
              scope,
              normalizeSavedSwapTokenSelection(selection)
            ])
          )
        const beforeRead = tokenSelectionsAtHydrationStart
        if (!beforeRead || beforeRead === current.tokenSelections) {
          return { ...restored, tokenSelections: normalizeSelections(restored.tokenSelections) }
        }

        const tokenSelections = { ...restored.tokenSelections }
        for (const [scope, selection] of Object.entries(current.tokenSelections)) {
          if (beforeRead[scope] !== selection) tokenSelections[scope] = selection
        }
        return { ...restored, tokenSelections: normalizeSelections(tokenSelections) }
      },
      migrate: persisted => {
        const previous = persisted as PersistedSwapPreferences
        const selections = previous.tokenSelections ?? {}
        const tokenSelections = Object.fromEntries(
          Object.entries(selections).filter(([scope]) => !/:(main|private|shield)$/.test(scope))
        )
        for (const mode of ['main', 'private', 'shield']) {
          for (const [scope, selection] of Object.entries(selections)) {
            if (!scope.endsWith(`:${mode}`)) continue
            const shared = scope.slice(0, -(mode.length + 1))
            tokenSelections[shared] ??= selection
          }
        }
        return {
          ...previous,
          tokenSelections: Object.fromEntries(
            Object.entries(tokenSelections).map(([scope, selection]) => [
              scope,
              normalizeSavedSwapTokenSelection(selection)
            ])
          )
        }
      },
      partialize: (state: SwapPreferences) => ({
        slippage: state.slippage,
        quoteMode: state.quoteMode,
        addressType: state.addressType,
        recentRefundAddresses: state.recentRefundAddresses,
        recentRecipientAddresses: state.recentRecipientAddresses,
        tokenSelections: state.tokenSelections
      })
    }
  )
)

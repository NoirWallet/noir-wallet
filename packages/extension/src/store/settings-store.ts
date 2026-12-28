import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { WALLET_CONFIG, type AutoLockMs, type TaskPauseAfterMs } from '@/config/wallet'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { DEFAULT_SIDE_PANEL_MODE } from '@/lib/extension-display-mode'
import { getResponseErrorMessage } from '@/lib/errors'
import type { Network } from '@/types'
import { DEFAULT_FEE_TIER, type FeeTier } from '@/config/fee'
import { createWalletSettingsPersistStorage } from '@/lib/wallet-settings-persist-storage'
import {
  DEFAULT_BLOCK_EXPLORER_PREFERENCES,
  type BlockExplorerChain,
  type BlockExplorerId,
  type BlockExplorerPreferences
} from '@/config/block-explorers'
import { setActiveBlockExplorerPreferences } from '@/lib/block-explorer-preferences'
import {
  DEFAULT_RPC_ENDPOINT_PREFERENCES,
  type RpcEndpointPreferences
} from '@/infrastructure/chains/rpc-endpoints'
import {
  SETTINGS_STORAGE_KEY,
  decodePersistedChainEndpointSettings,
  resolvePersistedTaskPauseAfterMs
} from '@/infrastructure/persistence/wallet-settings-storage'
import { gasStationNetworkScope } from '@/store/gas-station-store'
import {
  DEFAULT_CHAIN_ENDPOINT_SETTINGS,
  parseChainEndpointSettings,
  type ChainEndpointSettings
} from '@/core/chains/chain-endpoint-settings'
import { setActiveChainEndpointSettings } from '@/infrastructure/chains/active-chain-endpoint-settings'

export { SETTINGS_STORAGE_KEY } from '@/infrastructure/persistence/wallet-settings-storage'

export const AUTO_LOCK_OPTIONS = WALLET_CONFIG.SECURITY.AUTO_LOCK.OPTIONS
export const TASK_PAUSE_AFTER_OPTIONS = WALLET_CONFIG.TASK_PAUSE_AFTER.OPTIONS

let settingsHydrationPromise: Promise<void> | null = null

function parsePortfolioChainSelectionByAccount(
  value: unknown
): Readonly<Record<string, readonly string[]>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value)
      .flatMap(([scopeKey, chainIds]) => {
        if (
          scopeKey.length === 0 ||
          scopeKey.length > 512 ||
          !Array.isArray(chainIds) ||
          chainIds.length > 64
        ) {
          return []
        }
        const parsed = [
          ...new Set(
            chainIds.filter(
              (chainId): chainId is string =>
                typeof chainId === 'string' && chainId.length > 0 && chainId.length <= 128
            )
          )
        ]
        return parsed.length === chainIds.length ? [[scopeKey, Object.freeze(parsed)]] : []
      })
      .slice(0, 64)
  )
}

function parseEnabledScopes(value: unknown, limit = 64): Readonly<Record<string, true>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([scopeKey, expanded]) => scopeKey.length > 0 && scopeKey.length <= 512 && expanded === true
      )
      .slice(0, limit)
  )
}

function parseGasStationPriorityUseScopes(value: unknown): Readonly<Record<string, true>> {
  const enabled = parseEnabledScopes(value, 512)
  const networks = new Set<string>()
  for (const key of Object.keys(enabled)) {
    try {
      const scope: unknown = JSON.parse(key)
      if (
        Array.isArray(scope) &&
        (scope[0] === 'mainnet' || scope[0] === 'testnet') &&
        (scope.length === 1 ||
          ((scope.length === 2 || scope.length === 3) &&
            scope.slice(1).every(id => typeof id === 'string' && id.length > 0)))
      ) {
        networks.add(scope[0])
      }
    } catch {
      // Ignore malformed persisted scope keys.
    }
  }
  return Object.fromEntries([...networks].map(network => [gasStationNetworkScope(network), true]))
}

function parseLedgerSigningTransportByWallet(
  value: unknown
): Readonly<Record<string, 'usb' | 'bluetooth'>> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  return Object.fromEntries(
    Object.entries(value)
      .filter(
        ([walletId, transport]) =>
          walletId.length > 0 &&
          walletId.length <= 128 &&
          (transport === 'usb' || transport === 'bluetooth')
      )
      .slice(0, 64)
  )
}

function ensureSettingsStoreHydrated(): Promise<void> {
  if (useSettingsStore.persist.hasHydrated()) return Promise.resolve()
  if (!settingsHydrationPromise) {
    const operation = Promise.resolve(useSettingsStore.persist.rehydrate()).then(
      () => {
        settingsHydrationPromise = null
      },
      (error: unknown) => {
        settingsHydrationPromise = null
        throw error
      }
    )
    settingsHydrationPromise = operation
    return operation
  }
  return settingsHydrationPromise
}

let sidePanelModeRevision = 0
let sidePanelModeLoadSequence = 0

interface SettingsStore {
  networkMode: 'mainnet' | 'testnet'
  chainEndpointSettingsByNetwork: Partial<Record<Network, ChainEndpointSettings>>
  autoLockMs: AutoLockMs
  taskPauseAfterMs: TaskPauseAfterMs
  blockExplorerPreferences: BlockExplorerPreferences
  rpcEndpointPreferences: RpcEndpointPreferences
  chainEndpointSettings: ChainEndpointSettings
  zeroIndexerEnabled: boolean
  feeTier: FeeTier
  balancesHidden: boolean
  gasStationPriorityUseScopes: Readonly<Record<string, true>>
  portfolioViewMode: 'assets' | 'chains'
  portfolioChainSelectionByAccount: Readonly<Record<string, readonly string[]>>
  expandedPortfolioChainLists: Readonly<Record<string, true>>
  incognitoCardScopes: Readonly<Record<string, true>>
  confidentialZecSendScopes: Readonly<Record<string, true>>
  setConfidentialZecSend: (scopeKey: string, enabled: boolean) => void
  importedAccountPreferences: Readonly<Record<string, true>>
  setImportedAccountPreference: (key: string, enabled: boolean) => void
  ledgerSigningTransportByWallet: Readonly<Record<string, 'usb' | 'bluetooth'>>
  sidePanelMode: boolean
  isSidePanelModeLoaded: boolean
  isLoaded: boolean
  setAutoLockMs: (ms: AutoLockMs) => void
  setTaskPauseAfterMs: (ms: TaskPauseAfterMs) => void
  setBlockExplorerPreference: (chain: BlockExplorerChain, explorerId: BlockExplorerId) => void
  setChainEndpointSettings: (settings: ChainEndpointSettings) => void
  setFeeTier: (tier: FeeTier) => void
  setBalancesHidden: (hidden: boolean) => void
  setGasStationPriorityUse: (scopeKey: string, enabled: boolean) => void
  setPortfolioViewMode: (mode: 'assets' | 'chains') => void
  setPortfolioChainSelection: (scopeKey: string, chainIds: readonly string[] | null) => void
  setPortfolioChainListExpanded: (scopeKey: string, expanded: boolean) => void
  enableIncognitoCard: (scopeKey: string) => void
  setLedgerSigningTransport: (walletId: string, transport: 'usb' | 'bluetooth') => void
  setSidePanelMode: (enabled: boolean) => Promise<void>
  syncSidePanelMode: (enabled: boolean) => void
  loadSidePanelMode: () => Promise<void>
  loadSettings: () => Promise<void>
}
export const useSettingsStore = create<SettingsStore>()(
  persist(
    (set, get) => ({
      autoLockMs: WALLET_CONFIG.SECURITY.AUTO_LOCK.DEFAULT_MS,
      taskPauseAfterMs: WALLET_CONFIG.TASK_PAUSE_AFTER.DEFAULT_MS,
      networkMode: DEFAULT_NETWORK,
      chainEndpointSettingsByNetwork: {},
      blockExplorerPreferences: DEFAULT_BLOCK_EXPLORER_PREFERENCES,
      rpcEndpointPreferences: DEFAULT_RPC_ENDPOINT_PREFERENCES,
      chainEndpointSettings: DEFAULT_CHAIN_ENDPOINT_SETTINGS,
      zeroIndexerEnabled: true,
      feeTier: DEFAULT_FEE_TIER,
      balancesHidden: false,
      gasStationPriorityUseScopes: {},
      portfolioViewMode: 'assets',
      portfolioChainSelectionByAccount: {},
      expandedPortfolioChainLists: {},
      incognitoCardScopes: {},
      confidentialZecSendScopes: {},
      setConfidentialZecSend: (scopeKey, enabled) => {
        if (
          !scopeKey ||
          scopeKey.length > 512 ||
          Boolean(get().confidentialZecSendScopes[scopeKey]) === enabled
        )
          return
        set(state => {
          const next = { ...state.confidentialZecSendScopes }
          if (enabled) next[scopeKey] = true
          else delete next[scopeKey]
          return { confidentialZecSendScopes: next }
        })
      },
      importedAccountPreferences: {},
      setImportedAccountPreference: (key, enabled) =>
        set(state => {
          const next = { ...state.importedAccountPreferences }
          if (enabled) next[key] = true
          else delete next[key]
          return { importedAccountPreferences: next }
        }),
      ledgerSigningTransportByWallet: {},
      sidePanelMode: DEFAULT_SIDE_PANEL_MODE,
      isSidePanelModeLoaded: false,
      isLoaded: false,

      setAutoLockMs: ms => {
        set({ autoLockMs: ms })
      },

      setTaskPauseAfterMs: ms => {
        set({ taskPauseAfterMs: ms })
      },

      setFeeTier: tier => {
        set({ feeTier: tier })
      },

      setBalancesHidden: hidden => {
        set({ balancesHidden: hidden })
      },

      setGasStationPriorityUse: (scopeKey, enabled) => {
        if (
          !scopeKey ||
          scopeKey.length > 512 ||
          Boolean(get().gasStationPriorityUseScopes[scopeKey]) === enabled
        )
          return
        set(state => {
          const next = { ...state.gasStationPriorityUseScopes }
          if (enabled) next[scopeKey] = true
          else delete next[scopeKey]
          return { gasStationPriorityUseScopes: next }
        })
      },

      setPortfolioViewMode: mode => {
        set({ portfolioViewMode: mode })
      },

      setPortfolioChainSelection: (scopeKey, chainIds) => {
        set(state => {
          const next = { ...state.portfolioChainSelectionByAccount }
          if (chainIds === null) delete next[scopeKey]
          else next[scopeKey] = Object.freeze([...new Set(chainIds)])
          return { portfolioChainSelectionByAccount: next }
        })
      },

      setPortfolioChainListExpanded: (scopeKey, expanded) => {
        if (!scopeKey || scopeKey.length > 512) return
        set(state => {
          const next = { ...state.expandedPortfolioChainLists }
          if (expanded) next[scopeKey] = true
          else delete next[scopeKey]
          return { expandedPortfolioChainLists: next }
        })
      },

      enableIncognitoCard: scopeKey => {
        if (!scopeKey || scopeKey.length > 512 || get().incognitoCardScopes[scopeKey]) return
        set(state => ({ incognitoCardScopes: { ...state.incognitoCardScopes, [scopeKey]: true } }))
      },

      setLedgerSigningTransport: (walletId, transport) => {
        if (!walletId || walletId.length > 128) return
        set(state => ({
          ledgerSigningTransportByWallet: {
            ...state.ledgerSigningTransportByWallet,
            [walletId]: transport
          }
        }))
      },

      setSidePanelMode: async enabled => {
        const revision = ++sidePanelModeRevision
        const response = await chrome.runtime.sendMessage({
          type: 'SET_EXTENSION_DISPLAY_MODE',
          sidePanelMode: enabled
        })
        if (!response?.success) {
          throw new Error(
            getResponseErrorMessage(response) || 'Failed to change wallet display mode'
          )
        }
        if (typeof response.sidePanelMode !== 'boolean') {
          throw new Error('Background returned an invalid wallet display mode')
        }
        if (revision === sidePanelModeRevision)
          set({ sidePanelMode: response.sidePanelMode, isSidePanelModeLoaded: true })
      },

      syncSidePanelMode: enabled => {
        sidePanelModeRevision += 1
        set({ sidePanelMode: enabled, isSidePanelModeLoaded: true })
      },

      loadSidePanelMode: async () => {
        const revision = sidePanelModeRevision
        const sequence = ++sidePanelModeLoadSequence
        const response = await chrome.runtime.sendMessage({
          type: 'GET_EXTENSION_DISPLAY_MODE'
        })
        if (!response?.success || typeof response.sidePanelMode !== 'boolean') {
          throw new Error(getResponseErrorMessage(response) || 'Failed to read wallet display mode')
        }
        if (revision === sidePanelModeRevision && sequence === sidePanelModeLoadSequence)
          set({ sidePanelMode: response.sidePanelMode, isSidePanelModeLoaded: true })
      },

      setBlockExplorerPreference: (chain, explorerId) => {
        const blockExplorerPreferences = {
          ...get().blockExplorerPreferences,
          [chain]: explorerId
        }
        set({ blockExplorerPreferences })
        setActiveBlockExplorerPreferences(blockExplorerPreferences)
      },

      setChainEndpointSettings: settings => {
        const parsed = setActiveChainEndpointSettings(settings)
        set(state => ({
          chainEndpointSettings: parsed,
          chainEndpointSettingsByNetwork: {
            ...state.chainEndpointSettingsByNetwork,
            [DEFAULT_NETWORK]: parsed
          }
        }))
      },

      loadSettings: async () => {
        await ensureSettingsStoreHydrated()
        if (get().isLoaded) return
        const { blockExplorerPreferences, chainEndpointSettings } = get()
        setActiveBlockExplorerPreferences(blockExplorerPreferences)
        setActiveChainEndpointSettings(chainEndpointSettings)
        try {
          const response = await chrome.runtime.sendMessage({ type: 'GET_CHAIN_ENDPOINT_SETTINGS' })
          if (response?.result !== undefined) {
            const authoritative = parseChainEndpointSettings(response.result)
            setActiveChainEndpointSettings(authoritative)
            if (JSON.stringify(authoritative) !== JSON.stringify(chainEndpointSettings)) {
              set(state => ({
                chainEndpointSettings: authoritative,
                chainEndpointSettingsByNetwork: {
                  ...state.chainEndpointSettingsByNetwork,
                  [DEFAULT_NETWORK]: authoritative
                }
              }))
            }
          }
        } catch {
          // Persisted local settings remain available if Background is restarting.
        }
        set({ networkMode: DEFAULT_NETWORK, isLoaded: true })
      }
    }),
    {
      name: SETTINGS_STORAGE_KEY,
      storage: createWalletSettingsPersistStorage<Partial<SettingsStore>>(),
      merge: (persisted, current) => {
        const value =
          persisted && typeof persisted === 'object' && !Array.isArray(persisted)
            ? (persisted as Partial<SettingsStore>)
            : {}
        const chainEndpointSettings = decodePersistedChainEndpointSettings(value, DEFAULT_NETWORK)
        const persistedByNetwork = value.chainEndpointSettingsByNetwork
        const chainEndpointSettingsByNetwork =
          persistedByNetwork &&
          typeof persistedByNetwork === 'object' &&
          !Array.isArray(persistedByNetwork)
            ? Object.fromEntries(
                Object.entries(persistedByNetwork).flatMap(([network, settings]) =>
                  network === 'mainnet' || network === 'testnet'
                    ? [[network, parseChainEndpointSettings(settings)]]
                    : []
                )
              )
            : { [DEFAULT_NETWORK]: chainEndpointSettings }
        return {
          ...current,
          ...value,
          taskPauseAfterMs: resolvePersistedTaskPauseAfterMs({ state: value }),
          rpcEndpointPreferences: current.rpcEndpointPreferences,
          zeroIndexerEnabled: value.zeroIndexerEnabled !== false,
          balancesHidden:
            typeof value.balancesHidden === 'boolean'
              ? value.balancesHidden
              : current.balancesHidden,
          gasStationPriorityUseScopes: parseGasStationPriorityUseScopes(
            value.gasStationPriorityUseScopes
          ),
          portfolioViewMode:
            value.portfolioViewMode === 'assets' || value.portfolioViewMode === 'chains'
              ? value.portfolioViewMode
              : current.portfolioViewMode,
          portfolioChainSelectionByAccount: parsePortfolioChainSelectionByAccount(
            value.portfolioChainSelectionByAccount
          ),
          expandedPortfolioChainLists: parseEnabledScopes(value.expandedPortfolioChainLists),
          incognitoCardScopes: parseEnabledScopes(value.incognitoCardScopes),
          confidentialZecSendScopes: parseEnabledScopes(value.confidentialZecSendScopes, 512),
          importedAccountPreferences: parseEnabledScopes(value.importedAccountPreferences, 512),
          ledgerSigningTransportByWallet: parseLedgerSigningTransportByWallet(
            value.ledgerSigningTransportByWallet
          ),
          sidePanelMode: current.sidePanelMode,
          isSidePanelModeLoaded: current.isSidePanelModeLoaded,
          chainEndpointSettingsByNetwork,
          chainEndpointSettings
        }
      },
      onRehydrateStorage: () => state => {
        setActiveBlockExplorerPreferences(state?.blockExplorerPreferences)
        setActiveChainEndpointSettings(state?.chainEndpointSettings)
      },
      partialize: state => ({
        networkMode: state.networkMode,
        chainEndpointSettingsByNetwork: state.chainEndpointSettingsByNetwork,
        autoLockMs: state.autoLockMs,
        taskPauseAfterMs: state.taskPauseAfterMs,
        blockExplorerPreferences: state.blockExplorerPreferences,
        chainEndpointSettings: state.chainEndpointSettings,
        zeroIndexerEnabled: state.zeroIndexerEnabled,
        feeTier: state.feeTier,
        balancesHidden: state.balancesHidden,
        gasStationPriorityUseScopes: state.gasStationPriorityUseScopes,
        portfolioViewMode: state.portfolioViewMode,
        portfolioChainSelectionByAccount: state.portfolioChainSelectionByAccount,
        expandedPortfolioChainLists: state.expandedPortfolioChainLists,
        incognitoCardScopes: state.incognitoCardScopes,
        confidentialZecSendScopes: state.confidentialZecSendScopes,
        importedAccountPreferences: state.importedAccountPreferences,
        ledgerSigningTransportByWallet: state.ledgerSigningTransportByWallet
      })
    }
  )
)

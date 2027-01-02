import type { Network } from '@/types'
import { BUILD_DEFAULT_NETWORK } from '@/config/networks'
import {
  SETTINGS_STORAGE_KEY,
  resolvePersistedNetworkMode
} from '@/infrastructure/persistence/wallet-settings-storage'

/** The active network is fixed for the lifetime of an extension context. */
export let DEFAULT_NETWORK: Network = BUILD_DEFAULT_NETWORK

let runtimeNetworkReady: Promise<Network> | null = null
let runtimeNetworkInitialized = false

export function initializeRuntimeNetwork(): Promise<Network> {
  if (runtimeNetworkReady) return runtimeNetworkReady
  runtimeNetworkReady = chrome.storage.local
    .get(SETTINGS_STORAGE_KEY)
    .catch(() => chrome.storage.local.get(SETTINGS_STORAGE_KEY))
    .then(settings => {
      DEFAULT_NETWORK = resolvePersistedNetworkMode(
        settings[SETTINGS_STORAGE_KEY],
        BUILD_DEFAULT_NETWORK
      )
      runtimeNetworkInitialized = true
      return DEFAULT_NETWORK
    })
    .catch(error => {
      runtimeNetworkReady = null
      throw error
    })
  return runtimeNetworkReady
}

export function isRuntimeNetworkInitialized(): boolean {
  return runtimeNetworkInitialized
}

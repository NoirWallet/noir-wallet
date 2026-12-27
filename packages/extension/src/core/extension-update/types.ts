export const EXTENSION_UPDATE_STORAGE_KEY = 'extension_update_notice'

export interface ProductReleaseNotes {
  version: string
  changes: string[]
}

export interface ProductRelease extends ProductReleaseNotes {
  notifyUpdate: boolean
}

export interface ExtensionUpdateState {
  status: 'available'
  version: string
  detectedAt: number
  releaseNotes?: ProductReleaseNotes[]
}

export type ExtensionUpdateMessage =
  | { type: 'REFRESH_EXTENSION_UPDATE' }
  | { type: 'CHECK_EXTENSION_UPDATE' }
  | { type: 'APPLY_EXTENSION_UPDATE'; version: string }

export interface ExtensionUpdateCheckResult {
  status: 'current' | 'waiting' | 'preparing' | 'throttled' | 'failed' | 'ready'
}

export interface ExtensionUpdateApplyResult {
  status: 'restarting' | 'unavailable' | 'failed'
}

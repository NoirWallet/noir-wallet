export const NEAR_ACCESS_KEY_SCHEMES = ['ml-dsa-65', 'ed25519'] as const
export type NearAccessKeyScheme = (typeof NEAR_ACCESS_KEY_SCHEMES)[number]

export const NEAR_ACCESS_KEY_BADGES = ['primary', 'not-added', 'not-on-device'] as const
export type NearAccessKeyBadge = (typeof NEAR_ACCESS_KEY_BADGES)[number]

export const NEAR_KEY_ADD_SOURCES = ['wallet-seed', 'new-mnemonic'] as const
export type NearKeyAddSource = (typeof NEAR_KEY_ADD_SOURCES)[number]

export const NEAR_KEY_OP_PHASES = ['adding', 'confirming'] as const
export type NearKeyOpPhase = (typeof NEAR_KEY_OP_PHASES)[number]

export const NEAR_KEY_SECURITY_STATES = [
  'classical',
  'quantum-ready',
  'post-quantum-protected'
] as const
export type NearKeySecurityState = (typeof NEAR_KEY_SECURITY_STATES)[number]

export const NEAR_KEY_SHEET_ACTIONS = ['set-primary', 'export', 'revoke'] as const
export type NearKeySheetActionId = (typeof NEAR_KEY_SHEET_ACTIONS)[number]

export interface NearKeySheetAction {
  readonly id: NearKeySheetActionId
  readonly disabled?: boolean
  readonly onSelect: () => void
}

export interface NearKeyTypeOption {
  readonly scheme: NearAccessKeyScheme
  readonly source: NearKeyAddSource
}

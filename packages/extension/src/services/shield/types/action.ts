export type ShieldAction = 'shield' | 'unshield' | 'send' | 'receive' | 'swap'
export type ShieldOperationKind = Exclude<ShieldAction, 'receive'>
export type ShieldNavigationAction = 'send' | 'receive' | 'swap'

export type ShieldUnavailableReason =
  | 'network-unsupported'
  | 'feature-disabled'
  | 'signer-unsupported'
  | 'funding-source-unsupported'
  | 'identity-unavailable'
  | 'chain-not-enabled'
  | 'no-account'

export type ShieldActionAvailability =
  | Readonly<{ available: true }>
  | Readonly<{ available: false; reason: ShieldUnavailableReason }>

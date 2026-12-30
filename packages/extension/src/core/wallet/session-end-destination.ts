export type ActiveWalletPresence = {
  readonly hasWallet: boolean
  readonly wiping: boolean
}

export type SessionEndDestination = 'wait' | 'onboarding' | 'unlock' | 'close' | 'stay'

export function sessionEndDestination(input: {
  readonly wiping: boolean
  readonly hasWallet: boolean
  readonly isDApp: boolean
  readonly pathname: string
}): SessionEndDestination {
  if (input.wiping) return 'wait'
  if (input.isDApp) return 'close'
  if (!input.hasWallet) return 'onboarding'
  if (input.pathname === '/unlock') return 'stay'
  return 'unlock'
}

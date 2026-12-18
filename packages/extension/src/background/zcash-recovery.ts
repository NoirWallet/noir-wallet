import type { Network } from '@/types'

export type RecoveryScope = {
  network: Network
  walletId: string
  accountId: string
  signal: AbortSignal
  isCurrent: () => boolean
  assertCurrent: () => Promise<void>
}

const activeRecoveries = new Set<string>()

export class WalletRecoveryBusyError extends Error {
  constructor() {
    super('Zcash recovery is already running.')
  }
}

export async function withWalletRecovery<Result>(
  network: Network,
  walletId: string,
  recover: () => Promise<Result>
) {
  const key = JSON.stringify([network, walletId])
  if (activeRecoveries.has(key)) throw new WalletRecoveryBusyError()
  activeRecoveries.add(key)
  try {
    return await recover()
  } finally {
    activeRecoveries.delete(key)
  }
}

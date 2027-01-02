export type SendOriginHistory = {
  readonly originPath?: unknown
  readonly network?: unknown
  readonly walletId?: unknown
  readonly accountId?: unknown
  readonly entryKey?: unknown
  readonly sendKey?: unknown
}

export function readSendOriginHistory(state: unknown): SendOriginHistory | undefined {
  if (!state || typeof state !== 'object') return undefined
  return (state as { sendOriginHistory?: SendOriginHistory }).sendOriginHistory
}

export function shouldReturnToPreviousSendEntry(input: {
  readonly dataType: 'zcash' | 'swap'
  readonly path: string
  readonly returnPath: string
  readonly sendOriginHistory: SendOriginHistory | undefined
  readonly currentNetwork: string
  readonly currentWalletId: string | null
  readonly currentAccountId: string | null
}): boolean {
  const { sendOriginHistory } = input
  return (
    input.dataType === 'zcash' &&
    input.path === input.returnPath &&
    sendOriginHistory?.originPath === input.returnPath &&
    sendOriginHistory.network === input.currentNetwork &&
    sendOriginHistory.walletId === input.currentWalletId &&
    sendOriginHistory.accountId === input.currentAccountId &&
    typeof sendOriginHistory.entryKey === 'string' &&
    sendOriginHistory.entryKey.length > 0 &&
    typeof sendOriginHistory.sendKey === 'string' &&
    sendOriginHistory.sendKey.length > 0
  )
}

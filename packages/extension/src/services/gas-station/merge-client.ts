import type { GasStationBalance } from '@/core/gas-station/catalog-types'

type SourceBalanceResult = { mergeable: false } | { mergeable: true; balance: GasStationBalance }

export async function readGasStationSourceBalance(
  walletId: string,
  mainWalletId: string
): Promise<SourceBalanceResult> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'GAS_STATION_SOURCE_BALANCE',
    walletId,
    mainWalletId
  })
  if (
    !response ||
    typeof response !== 'object' ||
    !('result' in response) ||
    !response.result ||
    typeof response.result !== 'object'
  ) {
    throw new Error('Gas Station merge unavailable')
  }
  const result = response.result as SourceBalanceResult
  if (result.mergeable === false) return { mergeable: false }
  if (result.mergeable === true && result.balance && typeof result.balance.balance === 'string') {
    return result
  }
  throw new Error('Gas Station merge unavailable')
}

export class GasStationMergeCommandError extends Error {
  constructor(
    message: string,
    readonly code: string | number | null
  ) {
    super(message)
  }
}

export async function mergeGasStationBalance(
  walletId: string,
  mainWalletId: string,
  idempotencyKey: string
): Promise<{ status?: string; error?: string | null }> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'GAS_STATION_MERGE',
    walletId,
    mainWalletId,
    idempotency_key: idempotencyKey
  })
  if (!response || typeof response !== 'object' || !('result' in response)) {
    const code =
      response && typeof response === 'object' && 'code' in response
        ? (response.code as string | number | null)
        : null
    throw new GasStationMergeCommandError(
      response &&
        typeof response === 'object' &&
        'error' in response &&
        typeof response.error === 'string'
        ? response.error
        : 'Unable to merge this balance. Try again.',
      code
    )
  }
  return response.result as { status?: string; error?: string | null }
}

import { english, type Translator } from '@/i18n/translator'
import {
  formatInsufficientBalance,
  formatInsufficientNativeAndGasStationBalance
} from '@/lib/format'
import { exceedsGasStationBalance } from '@/services/gas-station/fee-display'
import { EvmWalletClientError } from '@/services/chains/evm/evm-wallet-client'

export function resolveEvmSendNetworkFeeNotice(
  input: {
    readonly nativeFeeError: string | null
    readonly nativeSymbol?: string
    readonly gasStationSupported: boolean
    readonly stationAvailable: string | null
    readonly stationFreezeUsd: string | null
  },
  t: Translator = english
): string | null {
  if (!input.nativeFeeError) return null
  if (
    input.gasStationSupported &&
    input.stationAvailable !== null &&
    (input.stationAvailable === '0' ||
      (input.stationFreezeUsd !== null &&
        exceedsGasStationBalance(input.stationFreezeUsd, input.stationAvailable)))
  ) {
    return formatInsufficientNativeAndGasStationBalance(input.nativeSymbol, t)
  }
  return input.nativeFeeError
}

export function getEvmSendPrepareError(error: unknown, nativeSymbol?: string): string {
  if (!(error instanceof EvmWalletClientError)) {
    return 'The transfer could not be prepared. Please try again.'
  }
  if (error.code === 'network-unavailable') {
    return 'The network is unavailable. Check your connection and try again.'
  }
  if (error.code === 'nonce-queue-unavailable') {
    return 'Check your pending transactions in Activity before sending.'
  }
  if (error.code === 'account-unavailable') return 'This wallet does not have an EVM account.'
  if (error.code === 'expired') return 'The review expired. Prepare the transfer again.'
  if (error.code === 'review-unavailable') {
    return 'This review is no longer available. Check Activity before preparing another transfer.'
  }
  if (error.code === 'asset-unavailable') return 'This asset is unavailable for sending.'
  if (error.code === 'invalid-request') return 'Check the amount and recipient address.'
  if (error.code === 'insufficient-funds') {
    return formatInsufficientBalance(nativeSymbol)
  }
  return 'The transfer could not be prepared. Please try again.'
}

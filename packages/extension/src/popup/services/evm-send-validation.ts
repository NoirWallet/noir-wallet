import { english, type Translator } from '@/i18n/translator'
import {
  formatInsufficientBalance,
  formatInsufficientNativeAndGasStationBalance
} from '@/lib/format'
import { InsufficientBalanceError } from '@/lib/errors'
import { exceedsGasStationBalance } from '@/popup/pages/gas-station/gas-panel/fee-display'
import { assertRoutableAssetId } from './send-transfer-model'
import { EvmWalletClientError } from './evm-wallet-client'
import { signingFailureMessage } from './signing-error'
import { USER_REJECTED_SIGNATURE_MESSAGE } from '@/lib/signing-rejection'

export type EvmSendSourceMode = 'main' | 'private'

function appendTransferAmount(
  query: URLSearchParams,
  amount: string | undefined,
  maximum = false
): void {
  if (amount === undefined) return
  if (!/^\d+(?:\.\d+)?$/.test(amount)) throw new Error('Invalid EVM transfer amount route')
  query.set('amount', amount)
  query.set('review', '1')
  if (maximum) query.set('maximum', '1')
}

export function buildAddToPrivateEvmPath(input: {
  readonly assetId: string
  readonly chainId: string
  readonly amount?: string
  readonly maximum?: boolean
}): string {
  assertRoutableAssetId(input.assetId)
  const chainMatch = /^eip155:([1-9][0-9]*)$/.exec(input.chainId)
  if (!chainMatch) throw new Error('Invalid EVM chain route')
  const query = new URLSearchParams({
    privateDestination: '1',
    balanceTransfer: '1',
    destinationChain: chainMatch[1],
    destinationAsset: input.assetId,
    source: input.assetId
  })
  appendTransferAmount(query, input.amount, input.maximum)
  return `/swap?${query.toString()}`
}

export function buildMoveToMainEvmPath(input: {
  readonly assetId: string
  readonly mainAddress: string
  readonly amount?: string
  readonly maximum?: boolean
}): string {
  assertRoutableAssetId(input.assetId)
  if (!/^0x[0-9a-fA-F]{40}$/.test(input.mainAddress)) {
    throw new Error('Invalid Main EVM address route')
  }
  const query = new URLSearchParams({
    privateTransfer: '1',
    balanceTransfer: '1',
    source: input.assetId,
    recipient: input.mainAddress
  })
  appendTransferAmount(query, input.amount, input.maximum)
  return `/swap?${query.toString()}`
}

export function buildPrivateGasFundingPath(input: {
  readonly chainId: string
  readonly nativeAssetId: string
  readonly requestId: string
  readonly minimumOutputRaw: string
  readonly suggestedOutputRaw: string
}): string {
  if (
    !/^eip155:[1-9][0-9]*$/.test(input.chainId) ||
    !input.nativeAssetId.startsWith(`${input.chainId}/slip44:`) ||
    !/^eip155:[1-9][0-9]*\/slip44:[0-9]+$/.test(input.nativeAssetId) ||
    !/^[a-zA-Z0-9:_-]{1,160}$/.test(input.requestId) ||
    [input.minimumOutputRaw, input.suggestedOutputRaw].some(
      raw => raw.length > 512 || !/^[0-9]+$/.test(raw) || BigInt(raw) <= 0n
    ) ||
    BigInt(input.suggestedOutputRaw) < BigInt(input.minimumOutputRaw)
  ) {
    throw new Error('Invalid same-chain gas funding route')
  }
  const path = buildAddToPrivateEvmPath({ assetId: input.nativeAssetId, chainId: input.chainId })
  const query = new URLSearchParams(path.slice(path.indexOf('?') + 1))
  query.set('privateFundingRequestId', input.requestId)
  query.set('minimumOutputRaw', input.minimumOutputRaw)
  query.set('suggestedOutputRaw', input.suggestedOutputRaw)
  query.set('review', '1')
  return `/swap?${query.toString()}`
}

export function buildPrivateEvmTransferPath(input: {
  readonly assetId: string
  readonly recipient: string
  readonly amount: string
  readonly maximum?: boolean
}): string {
  if (
    !input.assetId ||
    !/^0x[0-9a-fA-F]{40}$/.test(input.recipient) ||
    !/^\d+(?:\.\d+)?$/.test(input.amount)
  ) {
    throw new Error('Invalid Confidential EVM transfer route')
  }
  assertRoutableAssetId(input.assetId)
  const query = new URLSearchParams({
    privateTransfer: '1',
    source: input.assetId,
    recipient: input.recipient,
    amount: input.amount,
    review: '1'
  })
  if (input.maximum) query.set('maximum', '1')
  return `/swap?${query.toString()}`
}

export function getEvmTokenFeeBalanceError(
  assetKind: 'native' | 'token',
  nativeAvailableRaw: string | undefined,
  nativeSymbol?: string
): string | null {
  if (
    assetKind !== 'token' ||
    (nativeAvailableRaw !== undefined && BigInt(nativeAvailableRaw) > 0n)
  ) {
    return null
  }
  return formatInsufficientBalance(nativeSymbol)
}

export function getEvmTransferBalanceError(input: {
  readonly assetKind: 'native' | 'token'
  readonly transferAmountRaw: string
  readonly maximumFeeRaw: string
  readonly assetAvailableRaw: string
  readonly nativeAvailableRaw: string
  readonly nativeSymbol?: string
}): string | null {
  if (
    input.assetKind === 'native' &&
    BigInt(input.transferAmountRaw) + BigInt(input.maximumFeeRaw) > BigInt(input.assetAvailableRaw)
  ) {
    return formatInsufficientBalance(input.nativeSymbol)
  }
  if (
    input.assetKind === 'token' &&
    BigInt(input.nativeAvailableRaw) < BigInt(input.maximumFeeRaw)
  ) {
    return formatInsufficientBalance(input.nativeSymbol)
  }
  return null
}

/** Token sends pay gas from the native asset, so a fee shortfall is not a send-asset error. */
export function getEvmSendNativeFeeError(input: {
  readonly assetKind: 'native' | 'token'
  readonly payer: 'token' | 'station'
  readonly tokenFeeBalanceError: string | null
  readonly previewBalanceError: string | null
}): string | null {
  if (input.assetKind !== 'token' || input.payer === 'station') return null
  return input.tokenFeeBalanceError ?? input.previewBalanceError
}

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
  if (!input.gasStationSupported) return input.nativeFeeError
  const stationInsufficient =
    input.stationAvailable === '0' ||
    (input.stationAvailable !== null &&
      input.stationFreezeUsd !== null &&
      exceedsGasStationBalance(input.stationFreezeUsd, input.stationAvailable))
  if (!stationInsufficient) return null
  return formatInsufficientNativeAndGasStationBalance(input.nativeSymbol, t)
}

export function resolveEvmNativeMaximumAmount(
  availableRaw: string,
  maximumFeeRaw: string,
  nativeSymbol?: string
): string {
  if (!/^(0|[1-9][0-9]*)$/.test(availableRaw) || !/^(0|[1-9][0-9]*)$/.test(maximumFeeRaw)) {
    throw new Error('Invalid EVM maximum amount input')
  }
  const maximum = BigInt(availableRaw) - BigInt(maximumFeeRaw)
  if (maximum <= 0n) throw new InsufficientBalanceError(nativeSymbol)
  return maximum.toString()
}
export function getEvmSendPrepareError(error: unknown, nativeSymbol?: string): string {
  if (signingFailureMessage(error) === USER_REJECTED_SIGNATURE_MESSAGE) {
    return USER_REJECTED_SIGNATURE_MESSAGE
  }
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

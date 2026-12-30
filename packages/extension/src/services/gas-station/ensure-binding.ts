import { isMainWalletWithdrawalAccount } from '@/core/gas-station/withdrawal-eligibility'
import { useGasStationBindingStore } from '@/store/gas-station-store'
import {
  normalizeGasStationBindingAddress,
  type GasStationBindingFamily
} from '@/core/gas-station/supported-chains'
import type { GasStationApi } from './api/endpoints'
import { GasStationBindingError } from './binding-error'
import {
  parseGasStationBindingFailureCode,
  type GasStationBindingFailureCode
} from '@/core/gas-station/binding-failure'

/** English text doubles as the lookup key for `localizeGasStationMessage`. */
const BINDING_FAILURE_MESSAGES: Readonly<
  Record<Exclude<GasStationBindingFailureCode, 'unavailable'>, string>
> = {
  'account-changed': 'Active account changed during binding',
  'near-account-inactive':
    'This NEAR account is not active yet. Receive NEAR to activate it, then try again.',
  'near-key-unavailable':
    'This wallet has no full-access key for the NEAR account. Add one and try again.',
  'near-rpc-unavailable':
    'Unable to reach the NEAR network. Check your connection or RPC settings and try again.',
  'service-unavailable': 'Gas Station is temporarily unavailable. Try again later.',
  'service-rejected': 'Gas Station rejected this address binding. Try again or contact support.',
  unverified: 'Address binding could not be verified'
}

/** Unclassified failures keep the caller's message. */
export function gasStationBindingFailureMessage(response: unknown, fallback: string): string {
  const code = parseGasStationBindingFailureCode(
    response && typeof response === 'object' && 'code' in response ? response.code : null
  )
  return code === 'unavailable' ? fallback : BINDING_FAILURE_MESSAGES[code]
}

function isGasStationZecBindingAddress(address: string): boolean {
  return /^(?:02|03)[0-9a-f]{64}$/.test(address)
}

async function readGasStationZecAddress(primary: boolean): Promise<string> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'GAS_STATION_ZEC_ADDRESS',
    ...(primary ? { primary: true } : {})
  })
  if (
    !response ||
    typeof response !== 'object' ||
    !('result' in response) ||
    !response.result ||
    typeof response.result !== 'object' ||
    !('family' in response.result) ||
    response.result.family !== 'zec' ||
    !('address' in response.result) ||
    typeof response.result.address !== 'string'
  ) {
    throw new GasStationBindingError('ZEC Gas Station address unavailable')
  }
  const address = normalizeGasStationBindingAddress('zec', response.result.address)
  if (!isGasStationZecBindingAddress(address)) {
    throw new GasStationBindingError('ZEC Gas Station address unavailable')
  }
  return address
}

/** Resolve the index-0 compressed ZEC pubkey used as the Gas Station bind identity. */
export async function resolveGasStationZecBindingAddress(): Promise<string> {
  return readGasStationZecAddress(false)
}

/** Resolve the Gas Station signing wallet's account/token ZEC identity for deposit credit. */
export async function resolveGasStationPrimaryZecCreditAddress(): Promise<string> {
  return readGasStationZecAddress(true)
}

/** Resolve the 1Click owner for a Legacy or Shield ZEC deposit quote. */
export async function resolveGasStationZcashQuoteViewer(input: {
  readonly fundingSource: 'transparent' | 'shielded'
  readonly refundTo: string
}): Promise<{
  readonly chainFamily: 'zcash'
  readonly walletAddress: string
  readonly signingMode: 'transparent' | 'derived'
}> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'GAS_STATION_ZEC_QUOTE_VIEWER',
    fundingSource: input.fundingSource,
    refundTo: input.refundTo
  })
  if (
    !response ||
    typeof response !== 'object' ||
    !('result' in response) ||
    !response.result ||
    typeof response.result !== 'object' ||
    !('chainFamily' in response.result) ||
    response.result.chainFamily !== 'zcash' ||
    !('walletAddress' in response.result) ||
    typeof response.result.walletAddress !== 'string' ||
    !('signingMode' in response.result) ||
    (response.result.signingMode !== 'transparent' && response.result.signingMode !== 'derived')
  ) {
    throw new GasStationBindingError('ZEC Gas Station quote viewer unavailable')
  }
  if (
    (input.fundingSource === 'transparent' && response.result.signingMode !== 'transparent') ||
    (input.fundingSource === 'shielded' && response.result.signingMode !== 'derived')
  ) {
    throw new GasStationBindingError('ZEC Gas Station quote viewer unavailable')
  }
  return {
    chainFamily: 'zcash',
    walletAddress: response.result.walletAddress,
    signingMode: response.result.signingMode
  }
}

function isBoundAddress(
  family: GasStationBindingFamily,
  address: string,
  item: { chain_family: string; address: string; bound: boolean }
): boolean {
  return (
    item.bound &&
    item.chain_family === family &&
    normalizeGasStationBindingAddress(family, item.address) === address
  )
}

async function bindGasStationAddress(
  family: GasStationBindingFamily,
  address: string,
  failureMessage: string,
  primary: boolean
): Promise<void> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'GAS_STATION_BIND_ADDRESS',
    family,
    address,
    ...(primary ? { primary: true } : {})
  })
  if (
    !response ||
    typeof response !== 'object' ||
    !('result' in response) ||
    !response.result ||
    typeof response.result !== 'object' ||
    !('bound' in response.result) ||
    response.result.bound !== true
  ) {
    throw new GasStationBindingError(gasStationBindingFailureMessage(response, failureMessage))
  }
}

interface BindingContext {
  readonly scope: string
  readonly api: Pick<GasStationApi, 'bindings'>
  readonly signal?: AbortSignal
  readonly isCurrent?: () => boolean
  readonly bindFailureMessage?: string
  readonly bindAddress?: (
    family: GasStationBindingFamily,
    address: string,
    failureMessage: string,
    primary: boolean
  ) => Promise<void>
}

interface BindingAddress {
  readonly family: GasStationBindingFamily
  readonly address: string
}

export async function ensureGasStationAddressBound(
  input: BindingContext & BindingAddress & { readonly primary?: boolean }
): Promise<string> {
  const address = normalizeGasStationBindingAddress(input.family, input.address)
  if (!address) throw new GasStationBindingError('Gas Station address is unavailable')
  if (input.family === 'zec' && !isGasStationZecBindingAddress(address)) {
    throw new GasStationBindingError('ZEC Gas Station address unavailable')
  }
  const failureMessage =
    input.bindFailureMessage ??
    'Unable to bind this address. Verify the active account and try again.'
  const assertCurrent = () => {
    if (input.signal?.aborted) {
      throw input.signal.reason instanceof Error
        ? input.signal.reason
        : new DOMException('The operation was aborted.', 'AbortError')
    }
    if (input.isCurrent && !input.isCurrent()) {
      throw new GasStationBindingError('Active account changed during binding verification')
    }
  }
  assertCurrent()
  const store = useGasStationBindingStore.getState()
  if (store.hasVerifiedBinding(input.scope, input.family, address)) return address
  const bindings = await input.api.bindings([`${input.family}:${address}`], input.signal)
  assertCurrent()
  if (!bindings.items.some(item => isBoundAddress(input.family, address, item))) {
    await (input.bindAddress ?? bindGasStationAddress)(
      input.family,
      address,
      failureMessage,
      input.primary === true
    )
    assertCurrent()
  }
  store.setVerifiedBinding(input.scope, input.family, address)
  return address
}

export async function ensureGasStationDepositBindings(
  input: BindingContext & {
    readonly mainKeyDomainId: string | null | undefined
    readonly keyDomainId: string
    readonly refund: BindingAddress | null
    readonly credit: BindingAddress
  }
): Promise<void> {
  const { mainKeyDomainId, keyDomainId, refund, credit, ...context } = input
  if (refund && isMainWalletWithdrawalAccount({ mainKeyDomainId, keyDomainId })) {
    await ensureGasStationAddressBound({ ...context, ...refund })
  }
  await ensureGasStationAddressBound({ ...context, ...credit, primary: true })
}

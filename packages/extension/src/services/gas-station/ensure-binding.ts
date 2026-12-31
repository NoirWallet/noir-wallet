import { isMainWalletWithdrawalAccount } from '@/core/gas-station/withdrawal-eligibility'
import { useGasStationBindingStore } from '@/store/gas-station-store'
import {
  normalizeGasStationBindingAddress,
  type GasStationBindingFamily
} from '@/core/gas-station/supported-chains'
import type { GasStationApi } from './api/endpoints'
import { GasStationError, type GasStationMessageKey } from './errors'
import {
  parseGasStationBindingFailureCode,
  type GasStationBindingFailureCode
} from '@/core/gas-station/binding-failure'

const bindingFailureKeys: Readonly<
  Record<Exclude<GasStationBindingFailureCode, 'unavailable'>, GasStationMessageKey>
> = {
  'account-changed': 'gasStation.accountChangedDuringBinding',
  'near-account-inactive': 'gasStation.bindNearAccountInactive',
  'near-key-unavailable': 'gasStation.bindNearKeyUnavailable',
  'near-rpc-unavailable': 'gasStation.bindNearRpcUnavailable',
  'service-unavailable': 'gasStation.bindServiceUnavailable',
  'service-rejected': 'gasStation.bindServiceRejected',
  unverified: 'gasStation.bindingUnverified'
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
    throw new GasStationError(
      'gasStation.addressUnavailable',
      'ZEC Gas Station address unavailable'
    )
  }
  const address = normalizeGasStationBindingAddress('zec', response.result.address)
  if (!isGasStationZecBindingAddress(address)) {
    throw new GasStationError(
      'gasStation.addressUnavailable',
      'ZEC Gas Station address unavailable'
    )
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
    throw new GasStationError('gasStation.depositQuoteUnavailable')
  }
  if (
    (input.fundingSource === 'transparent' && response.result.signingMode !== 'transparent') ||
    (input.fundingSource === 'shielded' && response.result.signingMode !== 'derived')
  ) {
    throw new GasStationError('gasStation.depositQuoteUnavailable')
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
  failureKey: GasStationMessageKey,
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
    const code = parseGasStationBindingFailureCode(
      response && typeof response === 'object' && 'code' in response ? response.code : null
    )
    throw new GasStationError(code === 'unavailable' ? failureKey : bindingFailureKeys[code])
  }
}

interface BindingContext {
  readonly scope: string
  readonly api: Pick<GasStationApi, 'bindings'>
  readonly signal?: AbortSignal
  readonly isCurrent?: () => boolean
  readonly bindFailureKey?: GasStationMessageKey
  readonly bindAddress?: (
    family: GasStationBindingFamily,
    address: string,
    failureKey: GasStationMessageKey,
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
  if (!address) throw new GasStationError('gasStation.addressUnavailable')
  if (input.family === 'zec' && !isGasStationZecBindingAddress(address)) {
    throw new GasStationError(
      'gasStation.addressUnavailable',
      'ZEC Gas Station address unavailable'
    )
  }
  const assertCurrent = () => {
    if (input.signal?.aborted) {
      throw input.signal.reason instanceof Error
        ? input.signal.reason
        : new DOMException('The operation was aborted.', 'AbortError')
    }
    if (input.isCurrent && !input.isCurrent()) {
      throw new GasStationError('gasStation.accountChangedBinding')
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
      input.bindFailureKey ?? 'gasStation.bindAddress',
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
    await ensureGasStationAddressBound({
      ...context,
      ...refund,
      bindFailureKey: 'gasStation.bindRefundAddress'
    })
  }
  await ensureGasStationAddressBound({ ...context, ...credit, primary: true })
}

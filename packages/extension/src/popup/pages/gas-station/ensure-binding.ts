import { isMainWalletWithdrawalAccount } from '@/lib/gas-station-withdrawal-eligibility'
import { useGasStationBindingStore } from '@/store/gas-station-store'
import type { ChainFamily, GasStationApi } from './api/endpoints'

export type GasStationBindFamily = Exclude<ChainFamily, 'zec'>

export class GasStationBindingError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'GasStationBindingError'
  }
}

export function normalizeGasStationBindingAddress(
  family: GasStationBindFamily,
  address: string
): string {
  return family === 'solana' ? address : address.toLowerCase()
}

function isBoundAddress(
  family: GasStationBindFamily,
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
  family: GasStationBindFamily,
  address: string,
  failureMessage: string
): Promise<void> {
  const response: unknown = await chrome.runtime.sendMessage({
    type: 'GAS_STATION_BIND_ADDRESS',
    family,
    address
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
    throw new GasStationBindingError(failureMessage)
  }
}

/** Reuse a verified popup-session binding, otherwise query and bind the active address. */
export async function ensureGasStationAddressBound(input: {
  readonly scope: string
  readonly family: GasStationBindFamily
  readonly address: string
  readonly api: Pick<GasStationApi, 'bindings'>
  readonly signal?: AbortSignal
  readonly isCurrent?: () => boolean
  readonly bindFailureMessage?: string
  readonly bindAddress?: (
    family: GasStationBindFamily,
    address: string,
    failureMessage: string
  ) => Promise<void>
}): Promise<string> {
  const address = normalizeGasStationBindingAddress(input.family, input.address)
  if (!address) throw new GasStationBindingError('Gas Station address is unavailable')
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
    await (input.bindAddress ?? bindGasStationAddress)(input.family, address, failureMessage)
    assertCurrent()
  }
  store.setVerifiedBinding(input.scope, input.family, address)
  return address
}

/** Main-account deposits must bind the refund address; other accounts skip the check. */
export async function ensureGasStationDepositRefundBound(input: {
  readonly mainKeyDomainId: string | null | undefined
  readonly keyDomainId: string
  readonly accountIndex: number
  readonly scope: string
  readonly family: GasStationBindFamily
  readonly address: string
  readonly api: Pick<GasStationApi, 'bindings'>
  readonly signal?: AbortSignal
  readonly isCurrent?: () => boolean
  readonly bindFailureMessage?: string
  readonly bindAddress?: (
    family: GasStationBindFamily,
    address: string,
    failureMessage: string
  ) => Promise<void>
}): Promise<void> {
  if (
    !isMainWalletWithdrawalAccount({
      mainKeyDomainId: input.mainKeyDomainId,
      keyDomainId: input.keyDomainId,
      accountIndex: input.accountIndex
    })
  ) {
    return
  }
  await ensureGasStationAddressBound(input)
}

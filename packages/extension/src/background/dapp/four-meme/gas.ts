import { fourMemeGasIdempotencyKey } from './gas-key'
import { GasStationApi } from '@/services/gas-station/api/endpoints'
import { NoirApiError } from '@/services/api/noir-api-client'
import { GAS_REQUEST_TERMINAL, gasRequestPollDelay } from '@/services/gas-station/request-gas'
import { getNoirAccountToken } from '../../wallet/noir-account-token'
import { signGasStationGasRequest } from '../../gas-station/gas-station-signer'
import type { Network } from '@/types'
import type { FourMemeDirection } from '@/core/dapp/four-meme/params'

function apiFor(scope: { network: Network; keyDomainId: string }): GasStationApi {
  return new GasStationApi({
    tokenProvider: () => getNoirAccountToken(scope.keyDomainId, scope.network)
  })
}

export { fourMemeGasIdempotencyKey }

export async function fundFourMemeReceivingAddress(input: {
  readonly network: Network
  readonly keyDomainId: string
  readonly address: string
  readonly amount: string
  readonly direction: FourMemeDirection
  readonly referenceId: string
  readonly requestId?: string
  readonly stage: 'mca' | 'execute'
  readonly onStatus: (status: string) => void
}): Promise<void> {
  const api = apiFor(input)
  try {
    await api.quote('bnb', input.amount)
  } catch (error) {
    if (error instanceof NoirApiError && error.code === 600004) {
      throw new Error('Gas Station balance is unavailable. Deposit to continue.')
    }
    throw error
  }
  const idempotencyKey = await fourMemeGasIdempotencyKey(
    input.direction,
    input.referenceId,
    input.stage,
    input.requestId,
    input.amount
  )
  const recipient = input.address.toLowerCase()
  const signed = await signGasStationGasRequest({
    network: input.network,
    idempotency_key: idempotencyKey,
    chain: 'bnb',
    amount: input.amount,
    recipient
  })
  const created = await api.createGasRequest({
    idempotency_key: idempotencyKey,
    chain: 'bnb',
    recipient,
    amount: input.amount,
    ...signed
  })
  let status = created.status
  input.onStatus(status)
  const startedAt = Date.now()
  while (!GAS_REQUEST_TERMINAL.has(status)) {
    await new Promise(resolve => setTimeout(resolve, gasRequestPollDelay(startedAt)))
    const detail = await api.gasRequest(created.id)
    status = detail.status
    input.onStatus(status)
  }
  if (status !== 'SETTLED') {
    throw new Error('The gas request was not completed.')
  }
}

export function isGasStationBalanceError(error: unknown): boolean {
  return (
    (error instanceof Error && /Gas Station balance is unavailable/i.test(error.message)) ||
    (error instanceof NoirApiError && error.code === 600004)
  )
}

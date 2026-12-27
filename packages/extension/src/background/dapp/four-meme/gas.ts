import { requestFourMemeGas } from '@/services/dapp/four-meme/gas'
import { GasStationApi } from '@/services/gas-station/api/endpoints'
import { getNoirAccountToken } from '../../wallet/noir-account-token'
import { signGasStationGasRequest } from '../../gas-station/gas-station-signer'
import type { Network } from '@/types'
import type { FourMemeDirection } from '@/core/dapp/four-meme/params'

function apiFor(scope: { network: Network; keyDomainId: string }): GasStationApi {
  return new GasStationApi({
    tokenProvider: () => getNoirAccountToken(scope.keyDomainId, scope.network)
  })
}

export function fourMemeGasFunding(input: {
  readonly network: Network
  readonly keyDomainId: string
  readonly address: string
  readonly direction: FourMemeDirection
  readonly referenceId: string
  readonly requestId?: string
}): (amount: string) => Promise<void> {
  const api = apiFor(input)
  return amount =>
    requestFourMemeGas({
      ...input,
      amount,
      stage: 'execute',
      api,
      sign: request => signGasStationGasRequest({ ...request, network: input.network })
    })
}

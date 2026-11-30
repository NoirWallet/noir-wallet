import type { Network } from '@/types'
import { getLightdInfo } from './zcash-lightwalletd-client'

export interface AttestZcashLightwalletdEndpointInput {
  readonly network: Network
  readonly baseUrl: string
  readonly signal?: AbortSignal
}

export async function attestZcashLightwalletdEndpoint(
  input: AttestZcashLightwalletdEndpointInput
): Promise<void> {
  const { chainName } = await getLightdInfo(input.baseUrl, input.signal)
  const expected = input.network === 'mainnet' ? 'main' : 'test'
  if (chainName !== expected) throw new Error('Lightwalletd endpoint network does not match')
}

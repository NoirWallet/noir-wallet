import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@/lib/bytes'
import { fourMemeGasIdempotencyKey } from './gas-key'
import { GasStationApi } from '@/popup/pages/gas-station/api/endpoints'
import { NoirApiError } from '@/services/noir-api-client'
import {
  GAS_REQUEST_TERMINAL,
  gasRequestPollDelay
} from '@/popup/pages/gas-station/gas-panel/request-gas'
import { getNoirAccountToken } from '../noir-account-token'
import { credentialSession } from '../credential-session'
import { forwardKeyringRpcToOffscreen } from '@/core/worker/client'
import type { RPCSchema } from '@/core/worker/types'
import { signFourMemeReceivingPayload } from './keyring'
import type { Network } from '@/types'
import type { FourMemeDirection } from './store'

function apiFor(scope: { network: Network; keyDomainId: string }): GasStationApi {
  return new GasStationApi({
    tokenProvider: () => getNoirAccountToken(scope.keyDomainId, scope.network)
  })
}

export { fourMemeGasIdempotencyKey }

export async function bindFourMemeReceivingAddress(input: {
  readonly network: Network
  readonly keyDomainId: string
  readonly accountIndex: number
  readonly addressIndex: number
  readonly address: string
}): Promise<void> {
  const api = apiFor(input)
  const address = input.address.toLowerCase()
  const existing = await api.bindings([`evm:${address}`])
  if (existing.items.some(item => item.address === address && item.bound)) return
  const epoch = (await credentialSession.getCredentialBinding(input.keyDomainId)).globalUnlockEpoch
  const time = Date.now()
  const itemsHash = bytesToHex(sha256(new TextEncoder().encode(`evm:${address}`)))
  const proof = await forwardKeyringRpcToOffscreen<RPCSchema['noir-identity.sign']['response']>(
    'noir-identity.sign',
    {
      walletId: input.keyDomainId,
      network: input.network,
      globalUnlockEpoch: epoch,
      intent: { kind: 'binding', time, itemsHash }
    }
  )
  const ownMessage = `Noir Gas Station Bind\nVersion: 1\nBase: ${proof.address.toLowerCase()}\nFamily: evm\nAddress: ${address}\nTime: ${time}`
  const signed = await signFourMemeReceivingPayload({
    keyDomainId: input.keyDomainId,
    accountIndex: input.accountIndex,
    addressIndex: input.addressIndex,
    kind: 'message',
    message: ownMessage
  })
  if (!signed.signature) throw new Error('Four.meme Gas Station binding signature unavailable')
  await api.bind({
    time,
    base_signature: proof.signature,
    items: [{ chain_family: 'evm', address, time, signature: signed.signature }]
  })
}

export async function fundFourMemeReceivingAddress(input: {
  readonly network: Network
  readonly keyDomainId: string
  readonly accountIndex: number
  readonly addressIndex: number
  readonly address: string
  readonly amount: string
  readonly direction: FourMemeDirection
  readonly referenceId: string
  readonly requestId?: string
  readonly stage: 'mca' | 'execute'
  readonly onStatus: (status: string) => void
}): Promise<void> {
  await bindFourMemeReceivingAddress(input)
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
  const created = await api.createGasRequest({
    idempotency_key: idempotencyKey,
    chain: 'bnb',
    recipient: input.address.toLowerCase(),
    amount: input.amount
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

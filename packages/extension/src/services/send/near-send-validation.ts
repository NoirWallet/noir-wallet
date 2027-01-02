import { NearWalletClientError } from '@/services/chains/near/near-wallet-client'
import { signingFailureMessage } from '@/services/hardware/signing-error'
import { formatInsufficientBalance } from '@/lib/format'

export type NearSendPrepareNotice =
  | { readonly kind: 'literal'; readonly message: string }
  | {
      readonly kind: 'catalog'
      readonly messageKey: 'nearAddFullAccessKey' | 'nearAccountUnavailable'
      readonly manageKeys: boolean
    }

export function describeNearSendPrepareError(
  error: unknown,
  networkName: string
): NearSendPrepareNotice {
  if (!(error instanceof NearWalletClientError)) {
    return literal('The transfer could not be prepared. Please try again.')
  }
  if (error.code === 'network-unavailable') {
    return literal(`${networkName} is unavailable. Check your connection and try again.`)
  }
  if (error.code === 'access-key-unavailable') {
    return { kind: 'catalog', messageKey: 'nearAddFullAccessKey', manageKeys: true }
  }
  if (error.code === 'account-unavailable') {
    return { kind: 'catalog', messageKey: 'nearAccountUnavailable', manageKeys: false }
  }
  if (error.code === 'insufficient-fee-reserve') {
    return literal('Not enough NEAR left for the reserved network fee and account storage.')
  }
  if (error.code === 'insufficient-funds') return literal(formatInsufficientBalance('NEAR'))
  if (error.code === 'invalid-request') {
    return literal('Check the amount and ensure the recipient account already exists.')
  }
  if (error.code === 'expired') return literal('The review expired. Prepare the transfer again.')
  return literal('The transfer could not be prepared. Please try again.')
}

function literal(message: string): NearSendPrepareNotice {
  return { kind: 'literal', message }
}

export function getNearSendApprovalError(error: unknown): string {
  const signing = signingFailureMessage(error)
  if (signing) return signing
  if (error instanceof NearWalletClientError && error.code === 'expired') {
    return 'The NEAR review expired. Prepare the transfer again.'
  }
  return 'The transaction could not be signed. Prepare the transfer again and retry.'
}

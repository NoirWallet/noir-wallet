import type { DelegationState } from './protocol'

export type SponsoredDelegationDecision =
  | {
      readonly available: true
      readonly authorizationRequired: boolean
      /** EOA latest nonce. Bundlers submit the authorization, so this is not latest + 1. */
      readonly authorizationNonce?: bigint
    }
  | {
      readonly available: false
      readonly reason: 'contract' | 'pending-eoa'
    }

/**
 * A new 7702 authorization consumes the EOA nonce, so it cannot be published
 * while an EOA transaction is pending. An account already delegated to our
 * contract does not spend that nonce and can run beside pending EOA transactions.
 */
export function assessSponsoredDelegation(input: {
  readonly state: DelegationState
  readonly latestNonce: bigint
  readonly pendingNonce: bigint
}): SponsoredDelegationDecision {
  if (input.latestNonce < 0n || input.pendingNonce < 0n) {
    throw new Error('Invalid EOA nonce')
  }
  if (input.state === 'contract') {
    return Object.freeze({ available: false, reason: 'contract' })
  }
  if (input.state === 'ours') {
    return Object.freeze({ available: true, authorizationRequired: false })
  }
  if (input.latestNonce !== input.pendingNonce) {
    return Object.freeze({ available: false, reason: 'pending-eoa' })
  }
  return Object.freeze({
    available: true,
    authorizationRequired: true,
    authorizationNonce: input.latestNonce
  })
}

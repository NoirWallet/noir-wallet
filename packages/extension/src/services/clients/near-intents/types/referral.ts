import type {
  NOIR_MOVE_REFERRAL,
  NOIR_PRIVATELY_REFERRAL,
  NOIR_RECEIVE_REFERRAL,
  NOIR_SEND_REFERRAL,
  NOIR_SWAP_REFERRAL
} from '../constants'

export type NoirPublicConfidentialTransferReferral =
  | typeof NOIR_PRIVATELY_REFERRAL
  | typeof NOIR_MOVE_REFERRAL

export type NoirIntentsReferral =
  | typeof NOIR_SWAP_REFERRAL
  | typeof NOIR_SEND_REFERRAL
  | typeof NOIR_RECEIVE_REFERRAL
  | NoirPublicConfidentialTransferReferral

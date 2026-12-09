import type {
  IntentsAppFee,
  NoirIntentsReferral,
  OneClickViewer
} from '@/services/clients/near-intents/types'

export interface OneClickQuoteRequest {
  readonly dry: boolean
  readonly swapType: 'EXACT_INPUT' | 'EXACT_OUTPUT' | 'FLEX_INPUT'
  readonly slippageTolerance: number
  readonly originAsset: string
  readonly depositType: 'ORIGIN_CHAIN' | 'CONFIDENTIAL_INTENTS'
  readonly destinationAsset: string
  readonly amount: string
  readonly refundTo: string
  readonly refundType: 'ORIGIN_CHAIN' | 'CONFIDENTIAL_INTENTS'
  readonly recipient: string
  readonly recipientType: 'DESTINATION_CHAIN' | 'CONFIDENTIAL_INTENTS'
  readonly referral: NoirIntentsReferral
  readonly confidentiality?: 'basic'
  readonly depositMode?: 'SIMPLE'
  readonly appFees?: readonly IntentsAppFee[]
  readonly deadline: string
  readonly quoteWaitingTimeMs: number
}

export interface OneClickQuoteOptions {
  readonly viewer: OneClickViewer | null
  readonly signal?: AbortSignal
}

export interface OneClickChallenge {
  readonly id: string
  readonly message: string
  readonly expiresAt: number
  readonly near?: { readonly recipient: string; readonly nonce: Uint8Array<ArrayBuffer> }
}

import type { ShieldProviderId } from './provider'
import type { ShieldAssetRef, ShieldScope } from './context'

export type ShieldAmount =
  | Readonly<{ kind: 'exact'; raw: string }>
  | Readonly<{ kind: 'max' }>
  | Readonly<{ kind: 'all-shieldable' }>

interface ShieldIntentBase {
  readonly provider: ShieldProviderId
  readonly scope: ShieldScope
  readonly source: ShieldAssetRef
  readonly amount: ShieldAmount
}

export type ShieldIntent =
  | (ShieldIntentBase & Readonly<{ kind: 'shield' }>)
  | (ShieldIntentBase &
      Readonly<{
        kind: 'unshield'
        destination: ShieldAssetRef
        recipient: string
      }>)
  | (ShieldIntentBase &
      Readonly<{
        kind: 'send'
        recipient: string
        destination?: ShieldAssetRef
        memo?: string
      }>)
  | (ShieldIntentBase &
      Readonly<{
        kind: 'swap'
        destination: ShieldAssetRef
        slippageBps: number
      }>)

export interface ShieldEstimate {
  readonly fees: readonly Readonly<{ assetId: string; raw: string }>[]
  readonly receiveRaw: string
  readonly minReceiveRaw?: string
  readonly maxSpendableRaw?: string
  readonly expiresAt?: number
}

export interface ShieldReview {
  readonly reviewId: string
  readonly provider: ShieldProviderId
  readonly intent: ShieldIntent
  readonly estimate: ShieldEstimate
  readonly payloadFingerprint: string
  readonly signer: 'software' | 'hardware'
  readonly expiresAt: number
}

export type ShieldSubmitResult =
  | Readonly<{ status: 'submitted'; operationId: string; transaction?: unknown }>
  | Readonly<{
      status: 'hardware-signature-required'
      operationId: string
      signRequestId: string
    }>

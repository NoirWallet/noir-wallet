import type { ShieldOperationKind } from './action'
import type { ShieldAssetRef, ShieldScope } from './context'
import type { ShieldProviderId } from './provider'

export interface ShieldBalance {
  readonly asset: ShieldAssetRef
  readonly totalRaw: string | null
  readonly spendableRaw: string | null
  readonly pendingRaw?: string
}

export type ShieldReceiveTarget =
  | Readonly<{ kind: 'address'; asset: ShieldAssetRef; address: string }>
  | Readonly<{
      kind: 'deposit'
      asset: ShieldAssetRef
      depositId: string
      depositAddress: string
      expiresAt?: number
    }>

export type ShieldOperationPhase =
  | 'pending'
  | 'submitted'
  | 'processing'
  | 'succeeded'
  | 'failed'
  | 'refunded'
  | 'cancelled'

export interface ShieldOperation {
  readonly operationId: string
  readonly provider: ShieldProviderId
  readonly kind: ShieldOperationKind
  readonly scope: ShieldScope
  readonly phase: ShieldOperationPhase
  readonly txHashes: readonly string[]
  readonly updatedAt: number
  readonly failureCode?: string
}

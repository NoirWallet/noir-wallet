import type { ChainDefinition } from '@/core/chains/registry'
import type { ActivityItem } from '@/core/activity'
import type { PortfolioAssetView, PortfolioChainView } from '@/core/portfolio'
import type { Network } from '@/types'
import type {
  QuickShieldFacts,
  ShieldAction,
  ShieldActionAvailability,
  ShieldAssetRef,
  ShieldBalance,
  ShieldContext,
  ShieldEstimate,
  ShieldIntent,
  ShieldOperation,
  ShieldProviderId,
  ShieldReceiveTarget,
  ShieldReview,
  ShieldScope,
  ShieldSubmitResult
} from './types'

export interface ShieldProviderDefinition<P extends ShieldProviderId = ShieldProviderId> {
  readonly id: P
  /** Display and default-selection order. Lower wins ties. */
  readonly order: number
  readonly availability: Readonly<{
    networks: readonly Network[]
    dappExposed: boolean
  }>
  readonly features: Readonly<{
    shieldAmount: 'exact' | 'all-shieldable'
    memo: boolean
    rotatableReceiveAddress: boolean
    requiresSession: boolean
    hardwareSigning: 'pczt' | 'message' | 'none'
    balanceSource: 'portfolio-domain' | 'remote-holdings'
    activityFilter: 'confidential-intents' | 'native-chain'
  }>
  actionAvailability(action: ShieldAction, ctx: ShieldContext): ShieldActionAvailability
  supportedChains(ctx: ShieldContext): readonly ChainDefinition[]
  includedInGroup(chain: PortfolioChainView, input: Readonly<{ nearEnabled: boolean }>): boolean
  ownsAsset(asset: PortfolioAssetView): boolean
  ownsChain(chainId: string): boolean
  claimsFundingRecord(item: ActivityItem): boolean
  claimsFundingSource(source: string): boolean
  claimsAccountMode(mode: string): boolean
  quickShieldSpendableRaw(asset: PortfolioAssetView, nativeZec: boolean): string | null
  claimsQuickShield(facts: QuickShieldFacts): boolean
  /** Higher wins when several providers can handle the same action and asset. */
  preference(
    action: ShieldAction,
    input: Readonly<{
      assetId?: string | null
      zcashAssetId?: string | null
      nativeAvailable?: boolean
      nativeFunded?: boolean
      confidentialFunded?: boolean
    }>
  ): number
  routeParams?(
    action: ShieldAction,
    input: Readonly<{ assetId?: string | null }>
  ): Readonly<Record<string, string>>
  matchesActivity(item: ActivityItem): boolean
  activityChainIds?(network: Network): readonly string[]
}

export interface ShieldProviderAdapter {
  balances(
    scope: ShieldScope,
    options?: Readonly<{ force?: boolean }>
  ): Promise<readonly ShieldBalance[]>
  receiveTargets(
    scope: ShieldScope,
    asset?: ShieldAssetRef
  ): Promise<readonly ShieldReceiveTarget[]>
  estimate(intent: ShieldIntent, request?: unknown): Promise<ShieldEstimate>
  prepare(intent: ShieldIntent, request?: unknown): Promise<ShieldReview>
  confirm(reviewId: string, payloadFingerprint: string): Promise<ShieldSubmitResult>
  getOperation(operationId: string): Promise<ShieldOperation | null>
  cancel(id: string): Promise<void>
  resume(): Promise<number>
  extension(method: string, params: unknown): Promise<unknown>
}

export interface ZcashShieldExecutionRequest {
  readonly accountKey: string
  readonly transaction: Readonly<Record<string, unknown>>
  readonly execute: Readonly<Record<string, unknown>>
}

export interface ZcashShieldExtension {
  rotateReceiveAddress(scope: ShieldScope): Promise<unknown>
  selectReceiveAddress(scope: ShieldScope, address: string): Promise<unknown>
  submit(intent: ShieldIntent, execution: ZcashShieldExecutionRequest): Promise<ShieldSubmitResult>
}

export interface NearConfidentialExtension {
  preview(request: unknown, clusterFeeOnly?: boolean): Promise<unknown>
  checkSubmission(planId: string): Promise<unknown>
  ensureDepositOrderStatus(planId: string): Promise<unknown>
  createExternalDeposit(request: unknown): Promise<unknown>
  getExternalDeposit(depositId: string): Promise<unknown>
  listExternalDeposits(scope: unknown): Promise<unknown>
  refreshExternalDeposit(depositId: string, force: boolean): Promise<unknown>
}

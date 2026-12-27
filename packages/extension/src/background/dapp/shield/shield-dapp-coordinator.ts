import type { Network } from '@/types'
import { NOIR_RECEIVE_REFERRAL, NOIR_SEND_REFERRAL } from '@/config/intents'
import { parseZcashAddress } from '@/core/address-book/address-book'
import { parseDappSiteKey } from '@/core/dapp/site-scope'
import { getZcashChainId, parseChainId } from '@/core/chains/registry'
import { ShieldDappCatalog } from '@/services/shield/dapp/catalog'
import {
  buildShieldDepositFunding,
  buildShieldReceiveRoute,
  buildShieldTransferRoute,
  parseShieldAmount,
  type ShieldReceiveRequest,
  type ShieldTransferRequest
} from '@/services/shield/dapp/routes'
import {
  buildShieldDepositReview,
  buildShieldPlanReview,
  buildShieldTransferReview,
  type ShieldReceiveReview,
  type ShieldTransferReview
} from '@/services/shield/dapp/review'
import {
  assertConfidentialQuoteBinding,
  fingerprintConfidentialValue,
  type ConfidentialFundingPlan,
  type ConfidentialFundingReview,
  type ConfidentialQuote,
  type CreateExternalShieldDepositInput,
  type ExternalShieldDeposit
} from '@/services/confidential'
import {
  buildConfidentialPortfolioView,
  filterConfidentialPortfolioMappings
} from '@/services/confidential/confidential-funding-portfolio'
import {
  projectShieldDappBalances,
  projectShieldDappDepositStatus,
  projectShieldDappOperationDetails,
  projectShieldDappPlanStatus,
  projectShieldDappQuote,
  shieldDappOperationReport,
  shieldDappPlanAction,
  unknownShieldDappOperation,
  type ShieldDappBalance,
  type ShieldDappOperationDetails,
  type ShieldDappOperationReport
} from '@/services/confidential/shield-dapp-projection'
import type { ConfidentialSigningIdentity } from '../../confidential/confidential-funding-signer'
import type { OneClickViewer } from '@/core/transactions/one-click-order'
import type {
  ConfidentialFundingCoordinatorOptions,
  PrepareConfidentialFundingInput
} from '../../confidential/confidential-funding-coordinator'

type ShieldAccountScope = Readonly<{
  network: Network
  keyDomainId: string
  accountId: string
}>

export interface ShieldDappCoordinatorOptions extends Pick<
  ConfidentialFundingCoordinatorOptions,
  | 'network'
  | 'api'
  | 'store'
  | 'signer'
  | 'assets'
  | 'evmNetworks'
  | 'assetMappings'
  | 'protocolTokens'
  | 'getProtocolTokens'
  | 'getNativeZecActiveAccount'
> {
  readonly now: () => number
  readonly resolveShieldAccountIdentity: () => Promise<ConfidentialSigningIdentity>
  readonly resolveShieldDepositViewer: (
    scope: ShieldAccountScope,
    identity: ConfidentialSigningIdentity
  ) => Promise<OneClickViewer>
  readonly prepare: (
    siteFingerprint: string,
    value: PrepareConfidentialFundingInput
  ) => Promise<ConfidentialFundingReview>
  readonly createExternalDeposit: (
    siteFingerprint: string,
    value: CreateExternalShieldDepositInput
  ) => Promise<ExternalShieldDeposit>
  readonly refreshBalances: (
    scope: ShieldAccountScope,
    authorize: boolean
  ) => Promise<readonly Readonly<{ tokenId: string; available: string; source: string }>[]>
  readonly refreshExternalDeposit: (depositId: string) => Promise<ExternalShieldDeposit>
  readonly continuePlan: (planId: string) => Promise<ConfidentialFundingPlan>
  readonly updatePlan: (
    plan: ConfidentialFundingPlan,
    changes: Partial<ConfidentialFundingPlan>
  ) => Promise<ConfidentialFundingPlan>
  readonly readUsableSessionForPlan: (plan: ConfidentialFundingPlan) => Promise<unknown>
  readonly finishArrivedShieldDeposit: (
    plan: ConfidentialFundingPlan
  ) => Promise<ConfidentialFundingPlan | null>
  readonly isIdleShieldPlan: (plan: ConfidentialFundingPlan) => boolean
}

export function shieldDappSiteFingerprint(origin: string): Promise<string> {
  parseDappSiteKey(origin)
  return fingerprintConfidentialValue(origin)
}

function quoteDeadline(quote: ConfidentialQuote): number {
  const value = Date.parse(quote.quote.deadline)
  if (!Number.isSafeInteger(value)) throw new Error('Confidential quote deadline is invalid')
  return value
}

/**
 * A Zcash origin-chain deposit refunds to a transparent address.
 * The confidential signer is an EVM account, which the quote service rejects as refundTo.
 */
export function selectOwnedTransparentZcashRefundAddress(input: {
  readonly network: Network
  readonly scope: ShieldAccountScope
  readonly account:
    | Awaited<ReturnType<NonNullable<ShieldDappCoordinatorOptions['getNativeZecActiveAccount']>>>
    | undefined
}): string {
  const refundTo = input.account?.refundAddresses.find(address => {
    try {
      return parseZcashAddress(address, input.network).scheme.startsWith('zcash-transparent-')
    } catch {
      return false
    }
  })
  if (
    !input.account ||
    input.account.network !== input.network ||
    input.account.network !== input.scope.network ||
    input.account.walletId !== input.scope.keyDomainId ||
    input.account.accountId !== input.scope.accountId ||
    !refundTo
  ) {
    throw new Error('Shield quote refund address is invalid.')
  }
  return refundTo
}

export class ShieldDappCoordinator {
  private readonly catalog: ShieldDappCatalog

  constructor(private readonly options: ShieldDappCoordinatorOptions) {
    this.catalog = new ShieldDappCatalog(options)
  }

  listShieldDappCatalog() {
    return this.catalog.list()
  }

  async quoteShieldDapp(input: {
    readonly scope: ShieldAccountScope
    readonly action: 'receive' | 'transfer'
    readonly amount: string
    readonly swapType?: 'EXACT_INPUT' | 'EXACT_OUTPUT' | 'FLEX_INPUT'
    readonly source: Readonly<{ chainId: string; assetId: string }>
    readonly destination?:
      | Readonly<{ kind: 'public'; chainId: string; address: string }>
      | Readonly<{ kind: 'confidential'; accountId: string; chainId?: string }>
  }) {
    if (input.scope.network !== this.options.network)
      throw new Error('Confidential network changed')
    if (input.action === 'transfer' && !input.destination) {
      throw new Error('Shield destination chain is invalid.')
    }
    const swapType = input.swapType ?? 'EXACT_INPUT'
    const source = this.catalog.resolveToken(input.source.chainId, input.source.assetId)
    const signingChain = source.chainId.startsWith('eip155:')
      ? source.chainId
      : this.options.evmNetworks.find(network => network.chainId.startsWith('eip155:'))?.chainId
    if (!signingChain) throw new Error('Confidential EVM network is unavailable')
    const identity = await this.options.resolveShieldAccountIdentity()
    if (
      identity.context.chainAccount.scope.keyDomainId !== input.scope.keyDomainId ||
      identity.context.chainAccount.scope.accountId !== input.scope.accountId
    ) {
      throw new Error('Active Wallet Account changed')
    }
    const confidentialDestination =
      input.destination?.kind === 'confidential' ? input.destination : undefined
    const publicDestination = input.destination?.kind === 'public' ? input.destination : undefined
    const destination = this.catalog.resolveTransferDestinationToken(
      source,
      input.destination?.chainId
    )
    const amountRaw = parseShieldAmount(
      input.amount,
      swapType === 'EXACT_OUTPUT' ? destination.decimals : source.decimals
    )
    // A different destination chain may credit the connected account. The same chain cannot.
    if (
      confidentialDestination &&
      confidentialDestination.accountId.toLowerCase() === identity.address.toLowerCase() &&
      destination.chainId === source.chainId
    ) {
      throw new Error('Shield recipient account is invalid.')
    }
    const recipient = confidentialDestination
      ? confidentialDestination.accountId
      : publicDestination
        ? this.catalog.publicRecipient(publicDestination.chainId, publicDestination.address)
        : identity.address
    const zcashReceiveRefundTo =
      input.action === 'receive' && source.chainId === getZcashChainId(this.options.network)
        ? selectOwnedTransparentZcashRefundAddress({
            network: this.options.network,
            scope: input.scope,
            account: await this.options.getNativeZecActiveAccount?.()
          })
        : undefined
    const evmReceiveRefundTo =
      input.action === 'receive' && source.chainId.startsWith('eip155:')
        ? (await this.options.signer.resolveIdentity(parseChainId(source.chainId).id)).address
        : undefined
    const receiveRefundTo = zcashReceiveRefundTo ?? evmReceiveRefundTo
    const binding = Object.freeze({
      originAsset: source.protocolAssetId,
      destinationAsset: destination.protocolAssetId,
      amountRaw,
      signerId: identity.address,
      swapType,
      slippageBps: 50
    })
    const quote =
      input.action === 'receive'
        ? await this.options.api.quote({
            ...binding,
            ...(receiveRefundTo ? { refundTo: receiveRefundTo } : {}),
            recipient: identity.address,
            depositType: 'ORIGIN_CHAIN',
            refundType: 'ORIGIN_CHAIN',
            recipientType: 'CONFIDENTIAL_INTENTS',
            referral: NOIR_RECEIVE_REFERRAL,
            dry: false,
            viewer: await this.options.resolveShieldDepositViewer(input.scope, identity)
          })
        : await this.options.api.quote({
            ...binding,
            recipient,
            depositType: 'CONFIDENTIAL_INTENTS',
            refundType: 'CONFIDENTIAL_INTENTS',
            recipientType: confidentialDestination ? 'CONFIDENTIAL_INTENTS' : 'DESTINATION_CHAIN',
            referral: NOIR_SEND_REFERRAL,
            dry: false
          })
    assertConfidentialQuoteBinding(
      quote,
      input.action === 'receive'
        ? {
            ...binding,
            ...(receiveRefundTo ? { refundTo: receiveRefundTo } : {}),
            recipient: identity.address,
            depositType: 'ORIGIN_CHAIN',
            refundType: 'ORIGIN_CHAIN',
            recipientType: 'CONFIDENTIAL_INTENTS'
          }
        : {
            ...binding,
            recipient,
            depositType: 'CONFIDENTIAL_INTENTS',
            refundType: 'CONFIDENTIAL_INTENTS',
            recipientType: confidentialDestination ? 'CONFIDENTIAL_INTENTS' : 'DESTINATION_CHAIN'
          },
      this.options.now()
    )
    let projected
    try {
      projected = projectShieldDappQuote({
        action: input.action,
        swapType,
        amountRaw,
        amountInRaw: quote.quote.amountIn,
        amountOutRaw: quote.quote.amountOut,
        ...(quote.quote.minAmountIn ? { minAmountInRaw: quote.quote.minAmountIn } : {}),
        minAmountOutRaw: quote.quote.minAmountOut,
        depositAddress: quote.quote.depositAddress,
        sourceDecimals: source.decimals,
        destinationDecimals: destination.decimals,
        sameAsset: source.protocolAssetId === destination.protocolAssetId,
        expiresAt: quoteDeadline(quote),
        source: { chainId: source.chainId, assetId: source.assetId, symbol: source.symbol },
        destination: {
          chainId: destination.chainId,
          assetId: destination.assetId,
          symbol: destination.symbol
        }
      })
    } catch {
      throw new Error('Shield quote is invalid.')
    }
    return projected
  }

  async prepareShieldDappReceive(
    input: ShieldReceiveRequest & { readonly origin: string; readonly scope: ShieldAccountScope }
  ): Promise<ShieldReceiveReview> {
    if (input.scope.network !== this.options.network)
      throw new Error('Active Wallet Account changed')
    const route = buildShieldReceiveRoute(this.catalog, input)
    if (route.kind === 'zcash') {
      const refundAddress = selectOwnedTransparentZcashRefundAddress({
        network: this.options.network,
        scope: input.scope,
        account: await this.options.getNativeZecActiveAccount?.()
      })
      // Each Receive click is its own deposit. A stable fingerprint would return an
      // earlier quote for the same amount, including one that is still unpaid.
      const funding = buildShieldDepositFunding(
        this.catalog,
        route,
        refundAddress,
        crypto.randomUUID()
      )
      const siteFingerprint = await shieldDappSiteFingerprint(input.origin)
      const deposit = await this.options.createExternalDeposit(siteFingerprint, funding)
      return buildShieldDepositReview(route, deposit, funding)
    }
    const siteFingerprint = await shieldDappSiteFingerprint(input.origin)
    const review = await this.options.prepare(siteFingerprint, route.funding)
    return buildShieldPlanReview(route, review)
  }

  async prepareShieldDappTransfer(
    input: ShieldTransferRequest & { readonly origin: string; readonly scope: ShieldAccountScope }
  ): Promise<ShieldTransferReview> {
    if (input.scope.network !== this.options.network)
      throw new Error('Active Wallet Account changed')
    const source = this.catalog.resolveToken(input.token.chainId, input.token.assetId)
    const siteFingerprint = await shieldDappSiteFingerprint(input.origin)
    const route = buildShieldTransferRoute(this.catalog, input, source)
    const review = await this.options.prepare(siteFingerprint, route.funding)
    return buildShieldTransferReview(route, review)
  }

  async refreshShieldDappBalances(
    scope: ShieldAccountScope
  ): Promise<readonly ShieldDappBalance[]> {
    const balances = await this.options.refreshBalances(scope, true)
    const { tokens, managedAssets, chains } = this.catalog.inputs()
    const view = buildConfidentialPortfolioView(
      balances,
      tokens,
      managedAssets,
      filterConfidentialPortfolioMappings(this.options.assetMappings, this.options.network),
      this.options.assets
    )
    return projectShieldDappBalances(view, chainId => {
      try {
        return chains.resolve(chainId).displayName
      } catch {
        return chainId
      }
    })
  }

  reportStoredShieldDappPlan(plan: ConfidentialFundingPlan): ShieldDappOperationReport {
    return shieldDappOperationReport(
      plan.planId,
      shieldDappPlanAction(plan),
      projectShieldDappPlanStatus(plan),
      this.shieldDappPlanDetails(plan)
    )
  }

  async readShieldDappStatus(input: {
    readonly origin: string
    readonly scope: ShieldAccountScope
    readonly operationId: string
  }): Promise<ShieldDappOperationReport> {
    if (input.scope.network !== this.options.network)
      throw new Error('Confidential network changed')
    const siteFingerprint = await shieldDappSiteFingerprint(input.origin)
    const inScope = (record: ConfidentialFundingPlan | ExternalShieldDeposit) =>
      record.dappSiteFingerprint === siteFingerprint &&
      record.network === input.scope.network &&
      record.keyDomainId === input.scope.keyDomainId &&
      record.accountId === input.scope.accountId &&
      ('planId' in record ? record.planId : record.depositId) === input.operationId
    const plan = await this.options.store.getPlan(input.operationId).catch(() => null)
    if (plan) {
      if (!inScope(plan)) return unknownShieldDappOperation(input.operationId)
      const current = await this.observeShieldPlan(plan)
      if (!inScope(current)) return unknownShieldDappOperation(input.operationId)
      return this.reportStoredShieldDappPlan(current)
    }
    const deposit = await this.options.store.getExternalDeposit(input.operationId).catch(() => null)
    if (!deposit || !inScope(deposit)) {
      return unknownShieldDappOperation(input.operationId)
    }
    let current = deposit
    try {
      current = await this.options.refreshExternalDeposit(deposit.depositId)
    } catch {
      current =
        (await this.options.store.getExternalDeposit(deposit.depositId).catch(() => null)) ??
        deposit
    }
    if (!inScope(current)) return unknownShieldDappOperation(input.operationId)
    return shieldDappOperationReport(
      current.depositId,
      'receive',
      projectShieldDappDepositStatus(current),
      this.shieldDappDepositDetails(current)
    )
  }

  private shieldCatalogTokenDisplay(
    chainId: string,
    assetId: string
  ): Readonly<{ symbol?: string; decimals?: number }> {
    try {
      const token = this.listShieldDappCatalog().tokens.find(
        candidate => candidate.chainId === chainId && candidate.assetId === assetId
      )
      return token ? { symbol: token.symbol, decimals: token.decimals } : {}
    } catch {
      return {}
    }
  }

  private shieldDappPlanDetails(plan: ConfidentialFundingPlan): ShieldDappOperationDetails {
    const hashes: string[] = []
    const depositHash = plan.preparedDeposit?.transactionHash
    if (typeof depositHash === 'string') hashes.push(depositHash)
    for (const row of plan.withdraws ?? []) {
      if (typeof row?.transactionHash === 'string') hashes.push(row.transactionHash)
    }
    return projectShieldDappOperationDetails({
      ...(plan.source
        ? {
            source: {
              chainId: plan.source.chainId,
              assetId: plan.source.assetId,
              amountRaw: plan.source.amountRaw,
              ...this.shieldCatalogTokenDisplay(plan.source.chainId, plan.source.assetId)
            }
          }
        : {}),
      ...(plan.destination
        ? {
            destination: {
              chainId: plan.destination.chainId,
              assetId: plan.destination.assetId,
              amountRaw: plan.expectedOutputRaw,
              ...this.shieldCatalogTokenDisplay(plan.destination.chainId, plan.destination.assetId)
            }
          }
        : {}),
      transactionHashes: hashes,
      ...(typeof plan.orderId === 'string' ? { orderId: plan.orderId } : {})
    })
  }

  private shieldDappDepositDetails(record: {
    readonly source?: Readonly<{ chainId?: string; assetId?: string; amountRaw?: string }>
    readonly amountRaw?: string
    readonly sourceSymbol?: string
    readonly sourceDecimals?: number
    readonly depositAddress?: string
    readonly depositMemo?: string
  }): ShieldDappOperationDetails {
    const depositAddress =
      typeof record.depositAddress === 'string' &&
      record.depositAddress.length > 0 &&
      record.depositAddress.length <= 256
        ? record.depositAddress
        : undefined
    const depositMemo =
      typeof record.depositMemo === 'string' &&
      record.depositMemo.length > 0 &&
      record.depositMemo.length <= 256
        ? record.depositMemo
        : undefined
    if (!record.source) {
      return Object.freeze({
        ...(depositAddress ? { depositAddress } : {}),
        ...(depositMemo ? { depositMemo } : {})
      })
    }
    return Object.freeze({
      ...projectShieldDappOperationDetails({
        source: {
          chainId: record.source.chainId,
          assetId: record.source.assetId,
          amountRaw: record.amountRaw ?? record.source.amountRaw,
          ...(typeof record.sourceSymbol === 'string' ? { symbol: record.sourceSymbol } : {}),
          ...(typeof record.sourceDecimals === 'number' ? { decimals: record.sourceDecimals } : {})
        }
      }),
      ...(depositAddress ? { depositAddress } : {}),
      ...(depositMemo ? { depositMemo } : {})
    })
  }

  private async observeShieldPlan(plan: ConfidentialFundingPlan): Promise<ConfidentialFundingPlan> {
    if (plan.phase === 'needs-auth') {
      const settled = await this.options.finishArrivedShieldDeposit(plan).catch(() => null)
      if (settled) return settled
      if (plan.resumePhase !== 'deposit-confirming' && plan.resumePhase !== 'deposit-signed') {
        return plan
      }
      const session = await this.options.readUsableSessionForPlan(plan).catch(() => null)
      if (!session) return plan
      const resumed = await this.options.updatePlan(plan, {
        phase: plan.resumePhase,
        resumePhase: undefined
      })
      try {
        return await this.options.continuePlan(resumed.planId)
      } catch {
        return (await this.options.store.getPlan(plan.planId).catch(() => null)) ?? resumed
      }
    }
    if (this.options.isIdleShieldPlan(plan)) return plan
    const settled = await this.options.finishArrivedShieldDeposit(plan).catch(() => null)
    if (settled) return settled
    try {
      return await this.options.continuePlan(plan.planId)
    } catch {
      return (await this.options.store.getPlan(plan.planId).catch(() => null)) ?? plan
    }
  }
}

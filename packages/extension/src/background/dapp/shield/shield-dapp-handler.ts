import type { Network } from '@/types'
import { shieldApprovalSummary, shieldDepositFee } from '@/services/shield/dapp/summary'
import {
  NEAR_CONFIDENTIAL_LAYER,
  readParams,
  readShieldQuoteRequest,
  readShieldReceiveRequest,
  readShieldTransferRequest
} from '@/services/shield/dapp/requests'
import { ZcashFeeQuoteExpiredError } from '@/core/zcash/transfer-result'
import type { ExternalShieldDepositScope as ShieldScope } from '@/services/shield/funding/external-deposit'
import type { ConfidentialFundingCoordinator } from '../../confidential/confidential-funding-coordinator'
import { ShieldProviderError } from '@/core/dapp/shield-provider'
import { parseDappSiteKey } from '@/core/dapp/site-scope'
import type { ShieldDappOperationReport } from '@/services/shield/dapp/projection'
import {
  hasFourMemeExecutionScope,
  hasFourMemeQuoteScope,
  isFourMemeMcaMethod,
  isFourMemeQueryMethod
} from '@/core/dapp/four-meme/params'
import {
  approveFourMemeShield,
  executeApprovedFourMemeMcaFunding,
  getFourMemePayer,
  getFourMemeMcaFunding,
  setFourMemeSetupStatus,
  signFourMemeMessage
} from '../four-meme/mca-channel'
import {
  executeFourMemeShield,
  getFourMemeBalance,
  getFourMemeReceivingAddress,
  getFourMemeShieldStatus,
  readFourMemeApprove,
  readFourMemeExecution,
  readFourMemeMcaFunding,
  readFourMemeMcaSetupQuote,
  readFourMemeMcaSetupStatus,
  readFourMemeQuery,
  readFourMemeQuote,
  readFourMemeSignMessage,
  readFourMemeStatusUpdate,
  readReusableFourMemeExecution,
  requireMainnet,
  requireOrigin,
  requireSoftwareAccount
} from '../four-meme/shield'
import { fourMemeQuoteWallet } from '../four-meme/quote-wallet'
import { quoteFourMeme, buildFourMemeExecution } from '@/services/dapp/four-meme/quote'
import {
  quoteFourMemeMcaSetupPayment,
  readFourMemeMcaSetupPaymentStatus
} from '@/services/dapp/four-meme/one-click'

const CATALOG_KEYS = new Set([
  'layer',
  'action',
  'destinationKind',
  'sourceChainId',
  'destinationChainId'
])

/**
 * Imported private-key accounts live in Storage V2 and clear the retained
 * wallet-store pointer. Prefer that active account, and keep the retained
 * pointer only when Storage V2 has not selected one.
 */
export function resolveShieldDappScope(input: {
  readonly network: Network
  readonly activeAccount: Readonly<{ walletId: string; accountId: string }> | null
  readonly retainedWalletId: string | null
  readonly retainedAccountId: string | null
}): ShieldScope | null {
  const retained =
    input.retainedWalletId && input.retainedAccountId
      ? { walletId: input.retainedWalletId, accountId: input.retainedAccountId }
      : null
  const selected =
    input.activeAccount?.walletId && input.activeAccount.accountId ? input.activeAccount : retained
  if (!selected) return null
  return Object.freeze({
    network: input.network,
    keyDomainId: selected.walletId,
    accountId: selected.accountId
  })
}

function requireBalanceRefreshParams(params: unknown): void {
  const record = readParams(params)
  const keys = Object.keys(record)
  if (keys.length !== 1 || record.layer !== NEAR_CONFIDENTIAL_LAYER) {
    throw new ShieldProviderError(
      -32602,
      'Shield balance refresh requires layer "near-confidential".'
    )
  }
}

const SHIELD_OPERATION_ID = /^[a-zA-Z0-9:_-]{1,128}$/

function readShieldOperationId(params: unknown): string {
  const record = readParams(params)
  const keys = Object.keys(record)
  if (
    keys.length !== 2 ||
    keys.some(key => key !== 'layer' && key !== 'operationId') ||
    record.layer !== NEAR_CONFIDENTIAL_LAYER
  ) {
    throw new ShieldProviderError(-32602, 'Shield status query requires layer "near-confidential".')
  }
  const operationId = record.operationId
  if (typeof operationId !== 'string' || !SHIELD_OPERATION_ID.test(operationId)) {
    throw new ShieldProviderError(-32602, 'Shield operation id is invalid.')
  }
  return operationId
}

function requireCatalogQuery(params: unknown): void {
  const record = readParams(params)
  const keys = Object.keys(record)
  if (
    keys.length === 0 ||
    keys.some(key => !CATALOG_KEYS.has(key)) ||
    record.layer !== NEAR_CONFIDENTIAL_LAYER
  ) {
    throw new ShieldProviderError(-32602, 'Shield catalog requires layer "near-confidential".')
  }
  if (record.action !== 'receive' && record.action !== 'transfer') {
    throw new ShieldProviderError(-32602, 'Shield catalog requires action "receive" or "transfer".')
  }
  if (
    Object.prototype.hasOwnProperty.call(record, 'destinationKind') &&
    record.destinationKind !== 'public' &&
    record.destinationKind !== 'confidential'
  ) {
    throw new ShieldProviderError(-32602, 'Shield destination kind is invalid.')
  }
}

type ShieldApprovalAction = 'shieldReceive' | 'shieldTransfer'

export interface ShieldDepositApproval {
  refresh(): Promise<ReturnType<typeof shieldDepositFee>>
  confirm(
    displayedFee: string,
    assertActive: () => void
  ): Promise<ReturnType<typeof shieldDepositFee> | undefined>
}

function requireShieldOrigin(origin = ''): string {
  try {
    parseDappSiteKey(origin)
    return origin
  } catch {
    throw new ShieldProviderError(4100, 'This site is not authorized for Shield.')
  }
}

function sameShieldScope(left: ShieldScope, right: ShieldScope): boolean {
  return (
    left.network === right.network &&
    left.keyDomainId === right.keyDomainId &&
    left.accountId === right.accountId
  )
}

async function readAuthorizedShieldScope(input: {
  readonly readScope?: () => Promise<ShieldScope | null>
}): Promise<ShieldScope> {
  if (!input.readScope) {
    throw new ShieldProviderError(4900, 'Shield approval is unavailable.')
  }
  const scope = await input.readScope()
  if (!scope) {
    throw new ShieldProviderError(4100, 'Select an active account before using Shield.')
  }
  return scope
}

async function requireConnectedShieldSite(input: {
  readonly origin?: string
  readonly scope: ShieldScope
  readonly readScope?: () => Promise<ShieldScope | null>
  readonly walletConnected?: (origin: string, scope: ShieldScope) => Promise<boolean>
}): Promise<Readonly<{ origin: string; scope: ShieldScope }>> {
  const origin = requireShieldOrigin(input.origin)
  const scope = await readAuthorizedShieldScope(input)
  if (!sameShieldScope(scope, input.scope)) {
    throw new ShieldProviderError(
      4100,
      'This site authorization changed. Review the request again.'
    )
  }
  if (!input.walletConnected) {
    throw new ShieldProviderError(4900, 'Shield authorization is unavailable.')
  }
  if (!(await input.walletConnected(origin, scope))) {
    throw new ShieldProviderError(4100, 'This site is not authorized for the active account.')
  }
  return Object.freeze({ origin, scope })
}

export async function handleShieldDAppRequest(input: {
  readonly method: string
  readonly params: unknown
  readonly coordinator: ConfidentialFundingCoordinator | null
  readonly origin?: string
  readonly scope: ShieldScope | null
  readonly readScope?: () => Promise<ShieldScope | null>
  readonly walletConnected?: (origin: string, scope: ShieldScope) => Promise<boolean>
  readonly requestApproval?: ShieldOperationRequest['requestApproval']
}): Promise<unknown> {
  if (!input.scope) {
    throw new ShieldProviderError(4100, 'Select an active account before using Shield.')
  }
  const site = {
    origin: input.origin,
    scope: input.scope,
    readScope: input.readScope,
    walletConnected: input.walletConnected
  }
  const fourMemeRequest =
    isFourMemeQueryMethod(input.method) ||
    isFourMemeMcaMethod(input.method) ||
    hasFourMemeExecutionScope(input.method, input.params) ||
    hasFourMemeQuoteScope(input.method, input.params)
  if (fourMemeRequest) {
    const { origin, scope } = await requireConnectedShieldSite(site)
    if (hasFourMemeQuoteScope(input.method, input.params)) {
      const quote = readFourMemeQuote(input.params)
      requireMainnet()
      requireOrigin(origin)
      await requireSoftwareAccount(scope)
      return quoteFourMeme({
        wallet: fourMemeQuoteWallet,
        origin,
        scope,
        direction: quote.direction,
        amount: quote.amount,
        params: quote.params
      })
    }
    if (isFourMemeQueryMethod(input.method)) {
      const query = readFourMemeQuery(input.method, input.params)
      if (input.method === 'shield_getReceivingAddress') {
        return getFourMemeReceivingAddress({ origin, scope, fourMeme: query.params })
      }
      if (input.method === 'shield_getBalance') {
        return getFourMemeBalance({ origin, scope, fourMeme: query.params })
      }
      if (input.method === 'shield_getFourMemePayer') {
        return getFourMemePayer({ origin, scope })
      }
      if (input.method === 'shield_getFourMemeMcaFunding') {
        return getFourMemeMcaFunding({
          origin,
          scope,
          direction: query.direction,
          params: query.params
        })
      }
      return getFourMemeShieldStatus({
        origin,
        scope,
        direction: query.direction,
        params: query.params
      })
    }
    if (input.method === 'shield_approveFourMeme') {
      const approval = readFourMemeApprove(input.params)
      return approveFourMemeShield({
        origin,
        scope,
        direction: approval.direction,
        amount: approval.amount,
        params: approval.params,
        quoteId: approval.quoteId,
        review: approval.review,
        requestApproval: input.requestApproval,
        verifySite: async () => {
          await requireConnectedShieldSite(site)
        }
      })
    }
    if (input.method === 'shield_signFourMemeMessage') {
      const signing = readFourMemeSignMessage(input.params)
      return signFourMemeMessage({
        origin,
        scope,
        direction: signing.direction,
        amount: signing.amount,
        params: signing.params,
        message: signing.message
      })
    }
    if (input.method === 'shield_executeFourMemeMcaFunding') {
      const funding = readFourMemeMcaFunding(input.params)
      return executeApprovedFourMemeMcaFunding({
        origin,
        scope,
        direction: funding.direction,
        amount: funding.amount,
        params: funding.params,
        nativeTransfer: funding.nativeTransfer
      })
    }
    if (input.method === 'shield_setFourMemeStatus') {
      const update = readFourMemeStatusUpdate(input.params)
      return setFourMemeSetupStatus({
        origin,
        scope,
        direction: update.direction,
        amount: update.amount,
        params: update.params
      })
    }
    if (input.method === 'shield_quoteFourMemeMcaSetup') {
      const setup = readFourMemeMcaSetupQuote(input.params)
      requireMainnet()
      requireOrigin(origin)
      await requireSoftwareAccount(scope)
      return quoteFourMemeMcaSetupPayment({
        dry: setup.dry,
        amount: setup.paymentAmount,
        refundTo: setup.refundTo,
        customRecipientMsg: setup.customRecipientMsg
      })
    }
    if (input.method === 'shield_getFourMemeMcaSetupStatus') {
      const setup = readFourMemeMcaSetupStatus(input.params)
      requireMainnet()
      requireOrigin(origin)
      await requireSoftwareAccount(scope)
      return Object.freeze({
        status: await readFourMemeMcaSetupPaymentStatus(setup.depositAddress)
      })
    }
    const direction = input.method === 'shield_transfer' ? 'unshield' : 'shield'
    const execution = readFourMemeExecution(input.params, direction)
    const reusable = await readReusableFourMemeExecution({
      origin,
      scope,
      direction,
      params: execution.params,
      requestId: execution.requestId
    })
    if (reusable) return reusable
    const prepared = await buildFourMemeExecution({
      wallet: fourMemeQuoteWallet,
      origin,
      scope,
      direction,
      amount: execution.amount,
      params: execution.params
    })
    return executeFourMemeShield({
      origin,
      scope,
      direction,
      amount: execution.amount,
      params: execution.params,
      requestId: execution.requestId,
      quoteId: prepared.quote.quoteId,
      build: prepared.build,
      review: prepared.review,
      requestApproval: input.requestApproval,
      verifySite: async () => {
        await requireConnectedShieldSite(site)
      }
    })
  }
  if (!input.coordinator) {
    throw new ShieldProviderError(4200, 'Shield is unavailable in this wallet build.')
  }
  if (input.method === 'shield_getQuote') {
    const { scope } = await requireConnectedShieldSite(site)
    return input.coordinator.shieldDapp.quoteShieldDapp({
      scope,
      ...readShieldQuoteRequest(input.params)
    })
  }
  if (input.method === 'shield_refreshBalances') {
    requireBalanceRefreshParams(input.params)
    const { scope } = await requireConnectedShieldSite(site)
    // Connect no longer creates the confidential session, so the first balance read does.
    const balances = await input.coordinator.shieldDapp.refreshShieldDappBalances(scope)
    return Object.freeze({ layer: NEAR_CONFIDENTIAL_LAYER, balances })
  }
  if (
    input.method === 'shield_getSupportedChains' ||
    input.method === 'shield_getSupportedTokens'
  ) {
    requireCatalogQuery(input.params)
    const catalog = input.coordinator.shieldDapp.listShieldDappCatalog()
    return input.method === 'shield_getSupportedChains'
      ? Object.freeze({ layer: NEAR_CONFIDENTIAL_LAYER, chains: catalog.chains })
      : Object.freeze({ layer: NEAR_CONFIDENTIAL_LAYER, tokens: catalog.tokens })
  }
  if (input.method === 'shield_getTransactionStatus') {
    const { origin, scope } = await requireConnectedShieldSite(site)
    return input.coordinator.shieldDapp.readShieldDappStatus({
      origin,
      scope,
      operationId: readShieldOperationId(input.params)
    })
  }
  if (input.method === 'shield_receive' || input.method === 'shield_transfer') {
    const { origin, scope } = await requireConnectedShieldSite(site)
    const request = {
      params: input.params,
      coordinator: input.coordinator,
      origin,
      scope,
      requestApproval: input.requestApproval,
      verifySite: async () => {
        await requireConnectedShieldSite(site)
      }
    }
    return input.method === 'shield_receive' ? receiveShield(request) : transferShield(request)
  }
  throw new ShieldProviderError(4200, 'The requested Shield method is not supported.')
}

interface ShieldOperationRequest {
  readonly params: unknown
  readonly coordinator: ConfidentialFundingCoordinator
  readonly origin: string
  readonly scope: ShieldScope
  readonly requestApproval?: (
    action: ShieldApprovalAction,
    summary: Readonly<Record<string, string>>,
    options?: { readonly shieldDeposit?: ShieldDepositApproval }
  ) => Promise<boolean>
  readonly verifySite: () => Promise<void>
}

async function approveShieldPlan(
  input: ShieldOperationRequest,
  action: ShieldApprovalAction,
  prepared: Readonly<{ planId: string; payloadFingerprint: string; phase: string }>
): Promise<ShieldDappOperationReport> {
  if (prepared.phase !== 'prepared' && prepared.phase !== 'needs-auth') {
    return input.coordinator.shieldDapp.reportStoredShieldDappPlan(
      await input.coordinator.getPlan(prepared.planId)
    )
  }
  const rejectPrepared = async () => {
    await input.coordinator.cancel(prepared.planId).catch(() => undefined)
  }
  if (!input.requestApproval) {
    await rejectPrepared()
    throw new ShieldProviderError(4900, 'Shield approval is unavailable.')
  }
  let approved: boolean
  try {
    approved = await input.requestApproval(action, shieldApprovalSummary(prepared))
  } catch {
    await rejectPrepared()
    throw new ShieldProviderError(4900, 'Shield approval is unavailable.')
  }
  if (!approved) {
    await rejectPrepared()
    const operation = action === 'shieldReceive' ? 'receive' : 'transfer'
    throw new ShieldProviderError(4001, `The Shield ${operation} was rejected.`)
  }
  try {
    await input.verifySite()
  } catch (error) {
    await rejectPrepared()
    throw error
  }
  const plan = await input.coordinator.confirm(prepared.planId, prepared.payloadFingerprint)
  return input.coordinator.shieldDapp.reportStoredShieldDappPlan(plan)
}

async function approveExternalShieldReceive(
  input: ShieldOperationRequest,
  prepared: Readonly<{ planId: string; payloadFingerprint: string }>
): Promise<ShieldDappOperationReport> {
  if (!input.requestApproval) {
    throw new ShieldProviderError(4900, 'Shield approval is unavailable.')
  }
  const order = {
    origin: input.origin,
    scope: input.scope,
    operationId: prepared.planId,
    payloadFingerprint: prepared.payloadFingerprint
  }
  const initial = await input.coordinator.quoteShieldDappZcashReceive(order)
  let open = true
  let submission: Promise<ShieldDappOperationReport> | undefined
  const verify = async (assertActive?: () => void) => {
    await input.verifySite()
    if (!open) throw new ShieldProviderError(4001, 'The Shield receive was rejected.')
    assertActive?.()
  }
  const renew = async (assertActive?: () => void) => {
    await verify(assertActive)
    const payment = await input.coordinator.quoteShieldDappZcashReceive(order, initial)
    await verify(assertActive)
    return payment
  }
  const shieldDeposit: ShieldDepositApproval = {
    refresh: async () => shieldDepositFee(await renew()),
    confirm: async (displayedFee, assertActive) => {
      const verifySite = () => verify(assertActive)
      await verifySite()
      if (!submission) {
        const payment = await renew(assertActive)
        const fee = shieldDepositFee(payment)
        if (fee.networkFee !== displayedFee) return fee
        submission ??= input.coordinator.submitShieldDappZcashReceive({
          origin: input.origin,
          payment,
          verifySite
        })
      }
      const attempt = submission
      try {
        await attempt
        return undefined
      } catch (error) {
        if (!(error instanceof ZcashFeeQuoteExpiredError)) throw error
        if (submission === attempt) submission = undefined
        return shieldDepositFee(await renew(assertActive))
      }
    }
  }
  await verify()
  try {
    const approved = await input.requestApproval(
      'shieldReceive',
      shieldApprovalSummary({ ...prepared, ...shieldDepositFee(initial), networkFeeSymbol: 'ZEC' }),
      { shieldDeposit }
    )
    if (!approved) throw new ShieldProviderError(4001, 'The Shield receive was rejected.')
    if (!submission) throw new ShieldProviderError(4900, 'Shield approval is unavailable.')
    return await submission
  } finally {
    open = false
  }
}

async function receiveShield(input: ShieldOperationRequest): Promise<ShieldDappOperationReport> {
  const prepared = await input.coordinator.shieldDapp.prepareShieldDappReceive({
    origin: input.origin,
    scope: input.scope,
    ...readShieldReceiveRequest(input.params)
  })
  if (prepared.phase === 'awaiting-payment') {
    return approveExternalShieldReceive(input, prepared)
  }
  if (
    prepared.phase === 'processing' ||
    prepared.phase === 'ready' ||
    prepared.phase === 'refunded' ||
    prepared.phase === 'failed'
  ) {
    return input.coordinator.shieldDapp.readShieldDappStatus({
      origin: input.origin,
      scope: input.scope,
      operationId: prepared.planId
    })
  }
  return approveShieldPlan(input, 'shieldReceive', prepared)
}

async function transferShield(input: ShieldOperationRequest): Promise<ShieldDappOperationReport> {
  const prepared = await input.coordinator.shieldDapp.prepareShieldDappTransfer({
    origin: input.origin,
    scope: input.scope,
    ...readShieldTransferRequest(input.params)
  })
  return approveShieldPlan(input, 'shieldTransfer', prepared)
}

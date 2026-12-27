import type { Network } from '@/types'
import { ZEC_DECIMALS } from '@/config/wallet'
import { formatBaseUnitDecimalAmount } from '@/lib/number-format'
import { ZcashFeeQuoteExpiredError } from '@/core/zcash/transfer-result'
import type {
  ExternalShieldDepositScope as ShieldScope,
  ReviewedShieldZcashDeposit
} from '@/services/confidential/confidential-external-deposit'
import { isAddress } from 'viem'
import type { ConfidentialFundingCoordinator } from '../../confidential/confidential-funding-coordinator'
import { ShieldProviderError } from '@/core/dapp/shield-provider'
import { parseDappSiteKey } from '@/core/dapp/site-scope'
import type { ShieldDappOperationReport } from '@/services/confidential/shield-dapp-projection'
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

const NEAR_CONFIDENTIAL_LAYER = 'near-confidential'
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

function readParams(params: unknown): Record<string, unknown> {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) {
    throw new ShieldProviderError(-32602, 'Shield request params must be an object.')
  }
  return params as Record<string, unknown>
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

const DECIMAL_CHAIN = /^[1-9]\d*$/
const CAIP2 = /^[-a-z0-9]{3,8}:[-_a-zA-Z0-9]{1,32}$/

function normalizeShieldChainId(value: unknown): string {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new ShieldProviderError(-32602, 'Shield chain ID is invalid.')
    }
    return `eip155:${value}`
  }
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value !== value.trim() ||
    value.length > 128
  ) {
    throw new ShieldProviderError(-32602, 'Shield chain ID is invalid.')
  }
  if (DECIMAL_CHAIN.test(value) || value.startsWith('eip155:') || /^0x[0-9a-fA-F]+$/.test(value)) {
    const reference = DECIMAL_CHAIN.test(value)
      ? value
      : value.startsWith('eip155:')
        ? value.slice('eip155:'.length)
        : String(Number.parseInt(value.slice(2), 16))
    if (value.startsWith('0x') || value.startsWith('0X')) {
      const body = value.slice(2)
      if (body.length > 1 && body.startsWith('0')) {
        throw new ShieldProviderError(-32602, 'Shield chain ID is invalid.')
      }
      const parsed = Number.parseInt(body, 16)
      if (
        !Number.isSafeInteger(parsed) ||
        parsed <= 0 ||
        body.toLowerCase() !== parsed.toString(16)
      ) {
        throw new ShieldProviderError(-32602, 'Shield chain ID is invalid.')
      }
      return `eip155:${parsed}`
    }
    if (!DECIMAL_CHAIN.test(reference)) {
      throw new ShieldProviderError(-32602, 'Shield chain ID is invalid.')
    }
    const parsed = Number(reference)
    if (!Number.isSafeInteger(parsed) || String(parsed) !== reference) {
      throw new ShieldProviderError(-32602, 'Shield chain ID is invalid.')
    }
    return `eip155:${parsed}`
  }
  if (!CAIP2.test(value)) {
    throw new ShieldProviderError(-32602, 'Shield chain ID is invalid.')
  }
  return value
}

function readTokenRef(
  value: unknown,
  label: string
): Readonly<{ chainId: string; assetId: string }> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ShieldProviderError(-32602, `${label} is invalid.`)
  }
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (
    keys.length === 0 ||
    keys.some(key => key !== 'chainId' && key !== 'assetId' && key !== 'symbol') ||
    !Object.prototype.hasOwnProperty.call(record, 'chainId') ||
    !Object.prototype.hasOwnProperty.call(record, 'assetId')
  ) {
    throw new ShieldProviderError(-32602, `${label} is invalid.`)
  }
  const chainId = normalizeShieldChainId(record.chainId)
  const assetId = record.assetId
  if (
    typeof assetId !== 'string' ||
    assetId.length === 0 ||
    assetId.length > 256 ||
    assetId !== assetId.trim() ||
    !assetId.startsWith(`${chainId}/`)
  ) {
    throw new ShieldProviderError(-32602, `${label} does not match its chain.`)
  }
  return Object.freeze({ chainId, assetId })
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

function readQuoteAmount(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 128 ||
    value !== value.trim()
  ) {
    throw new ShieldProviderError(-32602, 'Shield amount is invalid.')
  }
  return value
}

function readOptionalSwapType(
  record: Record<string, unknown>
): 'EXACT_INPUT' | 'EXACT_OUTPUT' | 'FLEX_INPUT' | undefined {
  if (!Object.prototype.hasOwnProperty.call(record, 'swapType')) return undefined
  const value = record.swapType
  if (value !== 'EXACT_INPUT' && value !== 'EXACT_OUTPUT' && value !== 'FLEX_INPUT') {
    throw new ShieldProviderError(-32602, 'Shield swap type is invalid.')
  }
  return value
}

type ShieldTransferDestination =
  | Readonly<{ kind: 'public'; chainId: string; address: string }>
  | Readonly<{ kind: 'confidential'; accountId: string; chainId?: string }>

function readTransferDestination(value: unknown): ShieldTransferDestination {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ShieldProviderError(-32602, 'Shield destination is invalid.')
  }
  const record = value as Record<string, unknown>
  if (
    Object.prototype.hasOwnProperty.call(record, 'assetId') ||
    Object.prototype.hasOwnProperty.call(record, 'symbol')
  ) {
    throw new ShieldProviderError(-32602, 'Shield destination token cannot be selected.')
  }
  if (record.kind === 'confidential') {
    const keys = Object.keys(record)
    if (keys.length < 2 || keys.some(key => !['kind', 'accountId', 'chainId'].includes(key))) {
      throw new ShieldProviderError(-32602, 'Shield destination is invalid.')
    }
    const accountId = record.accountId
    if (typeof accountId !== 'string' || !isAddress(accountId) || /^0x0{40}$/i.test(accountId)) {
      throw new ShieldProviderError(-32602, 'Confidential recipient account ID is invalid.')
    }
    const chainId = Object.prototype.hasOwnProperty.call(record, 'chainId')
      ? normalizeShieldChainId(record.chainId)
      : undefined
    return Object.freeze({
      kind: 'confidential',
      accountId,
      ...(chainId !== undefined ? { chainId } : {})
    })
  }
  if (record.kind !== 'public') {
    throw new ShieldProviderError(-32602, 'Shield destination is invalid.')
  }
  const keys = Object.keys(record)
  if (keys.length !== 3 || keys.some(key => !['kind', 'chainId', 'address'].includes(key))) {
    throw new ShieldProviderError(-32602, 'Shield destination is invalid.')
  }
  const chainId = normalizeShieldChainId(record.chainId)
  const address = record.address
  if (
    typeof address !== 'string' ||
    address.length === 0 ||
    address.length > 256 ||
    address !== address.trim() ||
    /[\u0000-\u001f\u007f]/.test(address)
  ) {
    throw new ShieldProviderError(-32602, 'Shield destination address is invalid.')
  }
  return Object.freeze({ kind: 'public', chainId, address })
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

function shieldDepositFee(payment: ReviewedShieldZcashDeposit) {
  return {
    networkFee: formatBaseUnitDecimalAmount(payment.feeZats, ZEC_DECIMALS),
    networkFeeExpiresAt: String(payment.submissionDeadline)
  }
}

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
    const record = readParams(input.params)
    const keys = Object.keys(record)
    if (record.layer !== NEAR_CONFIDENTIAL_LAYER) {
      throw new ShieldProviderError(-32602, 'Shield quote requires layer "near-confidential".')
    }
    const amount = readQuoteAmount(record.amount)
    const quoteKeys = ['layer', 'action', 'amount', 'swapType']
    if (record.action === 'receive') {
      if (
        keys.length < 4 ||
        keys.length > 5 ||
        keys.some(key => !['source', ...quoteKeys].includes(key))
      ) {
        throw new ShieldProviderError(-32602, 'Shield receive quote is invalid.')
      }
      const swapType = readOptionalSwapType(record)
      if (keys.length !== (swapType ? 5 : 4)) {
        throw new ShieldProviderError(-32602, 'Shield receive quote is invalid.')
      }
      return input.coordinator.quoteShieldDapp({
        scope,
        action: 'receive',
        amount,
        ...(swapType ? { swapType } : {}),
        source: readTokenRef(record.source, 'Shield source')
      })
    }
    if (record.action === 'transfer') {
      if (
        keys.length < 5 ||
        keys.length > 6 ||
        keys.some(key => !['token', 'destination', ...quoteKeys].includes(key))
      ) {
        throw new ShieldProviderError(-32602, 'Shield transfer quote is invalid.')
      }
      const swapType = readOptionalSwapType(record)
      if (keys.length !== (swapType ? 6 : 5)) {
        throw new ShieldProviderError(-32602, 'Shield transfer quote is invalid.')
      }
      return input.coordinator.quoteShieldDapp({
        scope,
        action: 'transfer',
        amount,
        ...(swapType ? { swapType } : {}),
        source: readTokenRef(record.token, 'Shield token'),
        destination: readTransferDestination(record.destination)
      })
    }
    throw new ShieldProviderError(-32602, 'Shield quote requires action "receive" or "transfer".')
  }
  if (input.method === 'shield_refreshBalances') {
    requireBalanceRefreshParams(input.params)
    const { scope } = await requireConnectedShieldSite(site)
    // Connect no longer creates the confidential session, so the first balance read does.
    const balances = await input.coordinator.refreshShieldDappBalances(scope)
    return Object.freeze({ layer: NEAR_CONFIDENTIAL_LAYER, balances })
  }
  if (
    input.method === 'shield_getSupportedChains' ||
    input.method === 'shield_getSupportedTokens'
  ) {
    requireCatalogQuery(input.params)
    const catalog = input.coordinator.listShieldDappCatalog()
    return input.method === 'shield_getSupportedChains'
      ? Object.freeze({ layer: NEAR_CONFIDENTIAL_LAYER, chains: catalog.chains })
      : Object.freeze({ layer: NEAR_CONFIDENTIAL_LAYER, tokens: catalog.tokens })
  }
  if (input.method === 'shield_getTransactionStatus') {
    const { origin, scope } = await requireConnectedShieldSite(site)
    return input.coordinator.readShieldDappStatus({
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

const SHIELD_APPROVAL_FIELDS = [
  'amount',
  'symbol',
  'chainName',
  'assetId',
  'sourceAddress',
  'expectedReceive',
  'expectedSymbol',
  'quoteDifference',
  'feeSourceAmountRaw',
  'feeSourceDecimals',
  'feeBps',
  'networkFee',
  'networkFeeSymbol',
  'networkFeeExpiresAt',
  'destinationAddress',
  'destinationChainName',
  'destinationSymbol',
  'destinationAssetId'
] as const

function shieldApprovalSummary(prepared: object): Readonly<Record<string, string>> {
  const record = prepared as Record<string, unknown>
  const summary: Record<string, string> = { layer: NEAR_CONFIDENTIAL_LAYER }
  for (const key of SHIELD_APPROVAL_FIELDS) {
    const value = record[key]
    if (typeof value === 'string' && value.length > 0) summary[key] = value
  }
  return Object.freeze(summary)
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
    return input.coordinator.reportStoredShieldDappPlan(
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
  return input.coordinator.reportStoredShieldDappPlan(plan)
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
  const record = readParams(input.params)
  const keys = Object.keys(record)
  if (
    keys.length !== 3 ||
    keys.some(key => !['layer', 'source', 'amount'].includes(key)) ||
    record.layer !== NEAR_CONFIDENTIAL_LAYER
  ) {
    throw new ShieldProviderError(-32602, 'Shield receive is invalid.')
  }
  const prepared = await input.coordinator.prepareShieldDappReceive({
    origin: input.origin,
    scope: input.scope,
    amount: readQuoteAmount(record.amount),
    source: readTokenRef(record.source, 'Shield source')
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
    return input.coordinator.readShieldDappStatus({
      origin: input.origin,
      scope: input.scope,
      operationId: prepared.planId
    })
  }
  return approveShieldPlan(input, 'shieldReceive', prepared)
}

async function transferShield(input: ShieldOperationRequest): Promise<ShieldDappOperationReport> {
  const record = readParams(input.params)
  const keys = Object.keys(record)
  if (
    keys.length !== 4 ||
    keys.some(key => !['layer', 'token', 'amount', 'destination'].includes(key)) ||
    record.layer !== NEAR_CONFIDENTIAL_LAYER
  ) {
    throw new ShieldProviderError(-32602, 'Shield transfer is invalid.')
  }
  const prepared = await input.coordinator.prepareShieldDappTransfer({
    origin: input.origin,
    scope: input.scope,
    amount: readQuoteAmount(record.amount),
    token: readTokenRef(record.token, 'Shield token'),
    destination: readTransferDestination(record.destination)
  })
  return approveShieldPlan(input, 'shieldTransfer', prepared)
}

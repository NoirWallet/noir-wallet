import { parseNearAccountId } from '@/core/chains/near/identifiers'
import { nearConfidentialDepositFeeAttachedYocto } from '@/core/chains/near/near-intents-deposit-actions'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/solana-near-runtime-config'
import { shareInFlight } from '@/lib/async-utils'
import { getOwnExtensionSenderContext } from '@/lib/runtime-message-security'
import {
  createConfiguredNearRpcClient,
  parsePreparedNearConfidentialDeposit
} from '@/infrastructure/chains/near'
import { calculateNearGasFunding } from '@/popup/pages/gas-station/gas-panel/requirement'
import type { Network } from '@/types'
import type { QuoteRequest } from '@/core/services/rhea-swap/rhea-swap-protocol'
import type { ConfidentialFundingPlan } from '@/core/services/confidential-funding'

const NATIVE_AMOUNT = /^(0|[1-9]\d*)$/
const QUOTE_HANDLE = /^rhea-quote:[0-9A-Za-z:_-]{1,128}$/
const SHORT_ID = /^[\w:.-]{1,160}$/

export type NearGasStationFundingAction =
  | Readonly<{ kind: 'rhea-swap'; quoteHandle: string }>
  | Readonly<{ kind: 'near-transfer'; transactionId: string }>
  | Readonly<{ kind: 'confidential-plan'; planId: string }>

export interface NearGasStationFundingResult {
  readonly amountRaw: string
  readonly sourceAddress: string
}

interface NearTransferPrincipalDebit {
  readonly attachedDepositsRaw: string
  readonly wrapAmountRaw?: string
}

interface NearGasStationFundingDependencies {
  readonly network: Network
  readonly isUnavailable: () => boolean
  readonly readQuote: (quoteHandle: string) => Promise<Readonly<{ request: QuoteRequest }>>
  readonly readPendingSwapDeposits: (quoteHandle: string) => Promise<string | null>
  readonly readPendingNearTransfer: (transactionId: string) => Promise<{
    readonly graph: {
      readonly root: {
        readonly intent?: {
          readonly sender?: { readonly address?: string }
          readonly primaryAmount?: { readonly assetId?: string; readonly amountRaw?: string }
        }
      }
    }
    readonly debit: NearTransferPrincipalDebit
  } | null>
  readonly readConfidentialPlan: (planId: string) => Promise<ConfidentialFundingPlan>
  readonly readEndpointSettings?: () => Promise<unknown>
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNativeAmount(value: unknown): value is string {
  return typeof value === 'string' && NATIVE_AMOUNT.test(value)
}

function isNativeNearAsset(chainId: string, assetId: string, protocolAssetId: string): boolean {
  return (
    chainId.startsWith('near:') &&
    (protocolAssetId === 'native' || protocolAssetId === 'near' || assetId.endsWith('/slip44:397'))
  )
}

function isNativeNearQuote(request: QuoteRequest): boolean {
  return (
    request.fromChain === 'near' &&
    (request.tokenIn.isNative === true ||
      request.tokenIn.address === 'near' ||
      request.tokenIn.address === 'native')
  )
}

export function parseNearGasStationFundingAction(value: unknown): NearGasStationFundingAction {
  if (!isRecord(value) || typeof value.kind !== 'string') {
    throw new Error('NEAR Gas Station funding action is invalid')
  }
  if (value.kind === 'rhea-swap') {
    if (typeof value.quoteHandle !== 'string' || !QUOTE_HANDLE.test(value.quoteHandle)) {
      throw new Error('NEAR Gas Station funding action is invalid')
    }
    return Object.freeze({ kind: 'rhea-swap', quoteHandle: value.quoteHandle })
  }
  if (value.kind === 'near-transfer') {
    if (typeof value.transactionId !== 'string' || !SHORT_ID.test(value.transactionId)) {
      throw new Error('NEAR Gas Station funding action is invalid')
    }
    return Object.freeze({ kind: 'near-transfer', transactionId: value.transactionId })
  }
  if (value.kind === 'confidential-plan') {
    if (typeof value.planId !== 'string' || !SHORT_ID.test(value.planId)) {
      throw new Error('NEAR Gas Station funding action is invalid')
    }
    return Object.freeze({ kind: 'confidential-plan', planId: value.planId })
  }
  throw new Error('NEAR Gas Station funding action is invalid')
}

/** Native NEAR the sender must provide: the amount or wrap, plus registration and other deposits. */
export function nearTransferNativePrincipalRaw(
  assetId: string,
  amountRaw: string,
  debit: NearTransferPrincipalDebit
): string {
  const principal = assetId.endsWith('/slip44:397') ? amountRaw : (debit.wrapAmountRaw ?? '0')
  if (!isNativeAmount(principal) || !isNativeAmount(debit.attachedDepositsRaw)) {
    throw new Error('NEAR transfer review is unavailable')
  }
  return (BigInt(principal) + BigInt(debit.attachedDepositsRaw)).toString()
}

/** Native NEAR a Shield plan spends: the wrapped amount plus storage and transfer deposits. */
export function confidentialPlanNativePrincipalRaw(
  plan: Pick<ConfidentialFundingPlan, 'source' | 'preparedDeposit'>
): string {
  if (!plan.preparedDeposit) {
    const { chainId, assetId, protocolAssetId, amountRaw } = plan.source
    return isNativeNearAsset(chainId, assetId, protocolAssetId) ? amountRaw : '0'
  }
  const prepared = parsePreparedNearConfidentialDeposit(plan.preparedDeposit.preparedTransfer)
  const wrapped = prepared.kind === 'intents-deposit' ? BigInt(prepared.wrapAmountYocto) : 0n
  return (
    wrapped + nearConfidentialDepositFeeAttachedYocto(BigInt(prepared.storageFeeYocto))
  ).toString()
}

async function resolveActionPrincipal(
  action: NearGasStationFundingAction,
  dependencies: NearGasStationFundingDependencies
): Promise<{ sender: string; nativePrincipal: string }> {
  if (action.kind === 'rhea-swap') {
    const { request } = await dependencies.readQuote(action.quoteHandle)
    if (request.fromChain !== 'near') throw new Error('NEAR Gas Station quote is unavailable')
    // Before a batch is prepared only the quoted amount is known. Funding re-reads the prepared batch.
    const deposits = await dependencies.readPendingSwapDeposits(action.quoteHandle)
    return {
      sender: parseNearAccountId(request.sender),
      nativePrincipal: deposits ?? (isNativeNearQuote(request) ? request.amountIn : '0')
    }
  }
  if (action.kind === 'near-transfer') {
    const pending = await dependencies.readPendingNearTransfer(action.transactionId)
    const intent = pending?.graph.root.intent
    const sender = intent?.sender?.address
    const assetId = intent?.primaryAmount?.assetId
    const amountRaw = intent?.primaryAmount?.amountRaw
    if (!pending || !sender || !assetId || !amountRaw || !isNativeAmount(amountRaw)) {
      throw new Error('NEAR transfer review is unavailable')
    }
    return {
      sender: parseNearAccountId(sender),
      nativePrincipal: nearTransferNativePrincipalRaw(assetId, amountRaw, pending.debit)
    }
  }
  const plan = await dependencies.readConfidentialPlan(action.planId)
  if (!plan.source.chainId.startsWith('near:')) {
    throw new Error('NEAR Gas Station plan is unavailable')
  }
  return {
    sender: parseNearAccountId(plan.source.address),
    nativePrincipal: confidentialPlanNativePrincipalRaw(plan)
  }
}

export async function readNearGasStationFunding(
  action: NearGasStationFundingAction,
  dependencies: NearGasStationFundingDependencies
): Promise<NearGasStationFundingResult> {
  const { sender, nativePrincipal } = await resolveActionPrincipal(action, dependencies)
  const settings = dependencies.readEndpointSettings
    ? await dependencies.readEndpointSettings()
    : undefined
  const network = resolveNearRuntimeNetworkConfig(dependencies.network, settings)
  const rpc = createConfiguredNearRpcClient({ chainId: network.chainId, rpcUrl: network.rpcUrl })
  const [account, gasPriceYocto, costs] = await Promise.all([
    rpc.getAccount(sender),
    rpc.getGasPrice(),
    rpc.getNativeTransferCostConfig()
  ])
  if (!account) throw new Error('NEAR account is unavailable')
  return Object.freeze({
    sourceAddress: sender,
    amountRaw: calculateNearGasFunding({
      nativeBalance: account.amountRaw,
      nativePrincipal,
      gasPriceYocto,
      minimumGasPurchasePriceYocto: costs.minGasPurchasePriceRaw
    })
  })
}

export function handleNearGasStationFundingMessage(
  message: Record<string, unknown>,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: { result: NearGasStationFundingResult } | { error: string }) => void,
  dependencies: NearGasStationFundingDependencies
): void {
  if (
    getOwnExtensionSenderContext(sender, chrome.runtime.id) !== 'extension-page' ||
    dependencies.isUnavailable()
  ) {
    sendResponse({ error: 'NEAR Gas Station funding is unavailable' })
    return
  }
  let action: NearGasStationFundingAction
  try {
    action = parseNearGasStationFundingAction(message.action)
  } catch (cause) {
    sendResponse({
      error: cause instanceof Error ? cause.message : 'NEAR Gas Station funding is unavailable'
    })
    return
  }
  const key = JSON.stringify(['near-gas-station-funding', dependencies.network, action])
  void shareInFlight(key, () => readNearGasStationFunding(action, dependencies))
    .then(result => sendResponse({ result }))
    .catch(cause =>
      sendResponse({
        error: cause instanceof Error ? cause.message : 'NEAR Gas Station funding is unavailable'
      })
    )
}

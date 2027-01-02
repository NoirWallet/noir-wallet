import { nearPublicKeyFromImplicitAccountId, parseNearAccountId } from '@/core/chains/near'
import { nearConfidentialDepositFeeAttachedYocto } from '@/core/chains/near/near-intents-deposit-actions'
import { resolveNearRuntimeNetworkConfig } from '@/core/chains/near/runtime-config'
import { shareInFlight, waitForDelayOrAbort } from '@/lib/async-utils'
import { getOwnExtensionSenderContext } from '@/lib/runtime-sender'
import {
  createConfiguredNearRpcClient,
  parsePreparedNearConfidentialDeposit,
  type NearReadRpc
} from '@/infrastructure/chains/near'
import {
  calculateNearActivationFunding,
  calculateNearDAppGasFunding,
  calculateNearGasFunding,
  nearDAppGasBudgetYocto,
  nearTransactionGasYocto
} from '@/services/gas-station/requirement'
import { rheaFeePurpose, type PrivateQuotePurpose } from '@/services/swap/rhea/rhea-swap-model'
import type { Network } from '@/types'
import type { QuoteRequest } from '@/services/clients/crosschain-dex/protocol'
import type { ConfidentialFundingPlan } from '@/services/shield/funding/model'

import type {
  NearGasStationFundingAction,
  NearGasStationFundingResult
} from '@/core/gas-station/funding-task'

const NATIVE_AMOUNT = /^(0|[1-9]\d*)$/
const QUOTE_HANDLE = /^rhea-quote:[0-9A-Za-z:_-]{1,128}$/
const SHORT_ID = /^[\w:.-]{1,160}$/

interface NearTransferPrincipalDebit {
  readonly attachedDepositsRaw: string
  readonly wrapAmountRaw?: string
}

interface ActionPrincipal {
  readonly sender: string
  /** Native amount or wrap, plus attached deposits. */
  readonly nativePrincipal: string
  readonly spendsNative: boolean
  readonly transactionGas: string
  /** Missing until the transaction is prepared. */
  readonly maximumFee?: string
}

interface NearGasStationFundingDependencies {
  readonly network: Network
  readonly isUnavailable: () => boolean
  readonly readQuote: (quoteHandle: string) => Promise<
    Readonly<{
      request: QuoteRequest
      scope: Readonly<{ purpose?: PrivateQuotePurpose }> | null | undefined
    }>
  >
  readonly readPendingSwapFunding: (quoteHandle: string) => Promise<{
    readonly depositsRaw: string
    readonly transactionCount: number
    readonly inactiveSenderFeeRaw?: string
  } | null>
  readonly readPendingNearTransfer: (transactionId: string) => Promise<{
    readonly graph: {
      readonly root: {
        readonly intent?: {
          readonly sender?: { readonly address?: string }
          readonly primaryAmount?: { readonly assetId?: string; readonly amountRaw?: string }
        }
      }
    }
    readonly debit: NearTransferPrincipalDebit & { readonly maximumFeeRaw: string }
  } | null>
  readonly readConfidentialPlan: (planId: string) => Promise<ConfidentialFundingPlan>
  /** Reads the reviewed dApp batch fee from its still-pending approval; the page never sets it. */
  readonly readPendingDAppFunding?: (requestId: string) => Promise<{
    readonly signerId: string
    readonly depositsRaw: string
    readonly storageReserveRaw: string
    readonly maximumFeeRaw: string
    readonly gasUnits: string
    readonly requiredNativeRaw: string
  } | null>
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
  if (value.kind === 'dapp-transaction') {
    if (typeof value.requestId !== 'string' || !SHORT_ID.test(value.requestId)) {
      throw new Error('NEAR Gas Station funding action is invalid')
    }
    return Object.freeze({ kind: 'dapp-transaction', requestId: value.requestId })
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
): Promise<ActionPrincipal> {
  if (action.kind === 'rhea-swap') {
    const { request, scope } = await dependencies.readQuote(action.quoteHandle)
    if (request.fromChain !== 'near') throw new Error('NEAR Gas Station quote is unavailable')
    // Before a batch is prepared only the quoted amount is known. Funding re-reads the prepared batch.
    const pending = await dependencies.readPendingSwapFunding(action.quoteHandle)
    const spendsNative = isNativeNearQuote(request)
    return {
      sender: parseNearAccountId(request.sender),
      nativePrincipal: pending?.depositsRaw ?? (spendsNative ? request.amountIn : '0'),
      spendsNative,
      // Deposits, withdrawals and sends also use swap quotes; only the purpose tells them apart.
      transactionGas: nearTransactionGasYocto(
        rheaFeePurpose(scope?.purpose) === 'swap' ? 'swap' : 'transfer',
        pending?.transactionCount
      ),
      maximumFee: pending?.inactiveSenderFeeRaw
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
      nativePrincipal: nearTransferNativePrincipalRaw(assetId, amountRaw, pending.debit),
      spendsNative:
        assetId.endsWith('/slip44:397') || BigInt(pending.debit.wrapAmountRaw ?? '0') > 0n,
      transactionGas: nearTransactionGasYocto('transfer'),
      maximumFee: pending.debit.maximumFeeRaw
    }
  }
  if (action.kind !== 'confidential-plan') {
    // dApp transactions resolve their numbers before this helper runs.
    throw new Error('NEAR Gas Station funding is unavailable')
  }
  const plan = await dependencies.readConfidentialPlan(action.planId)
  if (!plan.source.chainId.startsWith('near:')) {
    throw new Error('NEAR Gas Station plan is unavailable')
  }
  const prepared = plan.preparedDeposit
    ? parsePreparedNearConfidentialDeposit(plan.preparedDeposit.preparedTransfer)
    : null
  const { chainId, assetId, protocolAssetId } = plan.source
  return {
    sender: parseNearAccountId(plan.source.address),
    nativePrincipal: confidentialPlanNativePrincipalRaw(plan),
    spendsNative: prepared
      ? prepared.kind === 'intents-deposit' && BigInt(prepared.wrapAmountYocto) > 0n
      : isNativeNearAsset(chainId, assetId, protocolAssetId),
    transactionGas: nearTransactionGasYocto('transfer'),
    maximumFee: prepared?.maximumFeeYocto
  }
}

export async function readNearGasStationFunding(
  action: NearGasStationFundingAction,
  dependencies: NearGasStationFundingDependencies
): Promise<NearGasStationFundingResult> {
  const settings = dependencies.readEndpointSettings
    ? await dependencies.readEndpointSettings()
    : undefined
  const network = resolveNearRuntimeNetworkConfig(dependencies.network, settings)
  const rpc = createConfiguredNearRpcClient({ chainId: network.chainId, rpcUrl: network.rpcUrl })
  if (action.kind === 'dapp-transaction') {
    // The batch numbers come from the still-open approval the background prepared, never the page.
    const pending = await dependencies.readPendingDAppFunding?.(action.requestId)
    if (!pending) throw new Error('NEAR Gas Station funding is unavailable')
    const account = await rpc.getAccount(parseNearAccountId(pending.signerId))
    // dApp signers hold a full-access key, so the account exists; deposits are never funded.
    if (!account || BigInt(account.amountRaw) < BigInt(pending.depositsRaw)) {
      throw new Error('Insufficient native balance for transaction principal')
    }
    return Object.freeze({
      sourceAddress: pending.signerId,
      accountActive: true,
      // The token tab prices the dApp's gas-unit ceiling at the wallet's Gas Station rate.
      // The RPC-priced maximum remains authoritative for protocol prepayment checks.
      gasAmountRaw: nearDAppGasBudgetYocto(pending.gasUnits),
      amountRaw: calculateNearDAppGasFunding({
        nativeBalance: account.amountRaw,
        depositsRaw: pending.depositsRaw,
        gasUnits: pending.gasUnits,
        requiredNativeRaw: pending.requiredNativeRaw
      })
    })
  }
  const { sender, nativePrincipal, spendsNative, transactionGas, maximumFee } =
    await resolveActionPrincipal(action, dependencies)
  const account = await rpc.getAccount(sender)
  // Gas Station never funds the native amount or wrap a transaction spends, only attached deposits.
  if (account && spendsNative && BigInt(account.amountRaw) < BigInt(nativePrincipal)) {
    throw new Error('Insufficient native balance for transaction principal')
  }
  if (!account) {
    if (spendsNative) throw new Error('Insufficient native balance for transaction principal')
    return Object.freeze({
      sourceAddress: sender,
      accountActive: false,
      gasAmountRaw: transactionGas,
      amountRaw: calculateNearActivationFunding({
        attachedDeposits: nativePrincipal,
        maximumNetworkFee: maximumFee ?? '0',
        transactionGas
      })
    })
  }
  return Object.freeze({
    sourceAddress: sender,
    accountActive: true,
    gasAmountRaw: transactionGas,
    amountRaw: calculateNearGasFunding({
      nativeBalance: account.amountRaw,
      nativePrincipal,
      transactionGas
    })
  })
}

const ACTIVATION_TIMEOUT_MS = 60_000
const ACTIVATION_POLL_MS = 1_500

/**
 * Settlement can be reported before the RPC serves the account it created, and the account can be
 * visible before its key. A new account holds only its implicit key, so any other listed key means
 * an established account that replaced it.
 */
export async function waitForNearAccount(
  accountIdValue: string,
  rpc: Pick<NearReadRpc, 'getAccount' | 'getAccessKey' | 'listAccessKeys'>,
  options: Readonly<{
    now?: () => number
    delay?: (ms: number) => Promise<void>
  }> = {}
): Promise<void> {
  const accountId = parseNearAccountId(accountIdValue)
  if (!/^[0-9a-f]{64}$/.test(accountId)) return
  const { now = Date.now, delay = waitForDelayOrAbort } = options
  const publicKey = nearPublicKeyFromImplicitAccountId(accountId)
  const deadline = now() + ACTIVATION_TIMEOUT_MS
  for (;;) {
    try {
      if (await rpc.getAccount(accountId)) {
        if (await rpc.getAccessKey(accountId, publicKey)) return
        const { keys } = await rpc.listAccessKeys(accountId)
        if (keys.length > 0 && keys.every(key => key.publicKey !== publicKey)) return
      }
    } catch {
      // A failed read says nothing about activation, so keep polling until the deadline.
    }
    if (now() >= deadline) {
      throw new Error('The NEAR account is not active yet. Review the transaction again.')
    }
    await delay(ACTIVATION_POLL_MS)
  }
}

export async function waitForConfiguredNearAccount(
  accountId: string,
  network: Network,
  readEndpointSettings: () => Promise<unknown>
): Promise<void> {
  const config = resolveNearRuntimeNetworkConfig(network, await readEndpointSettings())
  return waitForNearAccount(
    accountId,
    createConfiguredNearRpcClient({ chainId: config.chainId, rpcUrl: config.rpcUrl })
  )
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

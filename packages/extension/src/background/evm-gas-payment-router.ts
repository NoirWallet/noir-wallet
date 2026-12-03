import { getActiveChainEndpointSettings } from '@/core/chains/chain-endpoint-settings'
import { resolveEvmNetworkCatalog } from '@/core/chains/evm-runtime-config'
import { parseChainId } from '@/core/chains/registry'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { getEvmNetworkConfig } from '@/config/networks'
import {
  createConfiguredEvmRpcClient,
  loadActiveEvmPortfolioContext,
  parseEvmAccountBinding
} from '@/infrastructure/chains/evm'
import { EvmGasPaymentError } from '@/infrastructure/chains/evm/gas-payment/errors'
import {
  configuredEvmGasApiOrigin,
  EvmGasWorkerClient
} from '@/infrastructure/chains/evm/gas-payment/gas-worker-client'
import { ChromeSessionSponsoredReviewStore } from '@/infrastructure/chains/evm/gas-payment/review-store'
import { SponsoredTransferOrchestrator } from '@/infrastructure/chains/evm/gas-payment/sponsored-transfer-orchestrator'
import { createSponsoredGasWorker } from '@/infrastructure/chains/evm/gas-payment/worker-api'
import { signEvm7702Authorization } from '@/infrastructure/keyring/multichain/evm-7702-authorization'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import {
  IndexedDbStorageV2Repository,
  IndexedDbTransactionRepository
} from '@/infrastructure/persistence/repositories'
import { appendDiagnosticLog } from '@/lib/diagnostic-log-store'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { isTrustedRuntimeMessageSender } from '@/lib/runtime-message-security'
import type { Hex } from 'viem'
import { credentialSession } from './credential-session'
import { EVM_TRANSACTION_MONITOR_ALARM } from './evm-transaction-monitor'
import { createBackgroundEvmTransferAssetRegistry } from './evm-transfer-assets'

const MESSAGE_TYPES = new Set([
  'ESTIMATE_EVM_GAS_PAYMENT_QUOTE',
  'PREPARE_EVM_SPONSORED_TRANSFER',
  'REFRESH_EVM_SPONSORED_TRANSFER',
  'APPROVE_EVM_SPONSORED_TRANSFER',
  'RESUME_EVM_SPONSORED_TRANSFER'
])

let workerOrigin = ''
let orchestrator: SponsoredTransferOrchestrator | null = null

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() === value && value.length > 0 ? value : undefined
}

function feeTier(message: Record<string, unknown>, intent: Record<string, unknown>) {
  const tier = message.feeTier ?? intent.feeTier
  if (tier === 'low' || tier === 'standard' || tier === 'fast') return tier
  const speed = message.speed ?? intent.speed
  if (speed === 'slow') return 'low' as const
  if (speed === 'fast') return 'fast' as const
  if (speed === 'standard') return 'standard' as const
  return 'standard' as const
}

function gasPaymentAvailable(): boolean {
  return configuredEvmGasApiOrigin().length > 0
}

function sponsoredOrchestrator(): SponsoredTransferOrchestrator {
  const origin = configuredEvmGasApiOrigin()
  if (!orchestrator || workerOrigin !== origin) {
    workerOrigin = origin
    const client = new EvmGasWorkerClient({ origin })
    const repository = new IndexedDbTransactionRepository()
    const store = new ChromeSessionSponsoredReviewStore()
    orchestrator = new SponsoredTransferOrchestrator({
      now: () => Date.now(),
      createId: () => crypto.randomUUID(),
      networkMode: DEFAULT_NETWORK,
      available: gasPaymentAvailable,
      loadAccount: async chainId => {
        const context = await loadActiveEvmPortfolioContext(
          new IndexedDbStorageV2Repository(),
          chainId
        )
        if (!context) return null
        const binding = parseEvmAccountBinding(
          context.chainAccount,
          context.chainAccount.scope.chainId
        )
        if (!/^0x[0-9a-fA-F]{40}$/.test(binding.address)) return null
        return {
          walletId: context.chainAccount.scope.keyDomainId,
          accountId: context.chainAccount.scope.accountId,
          address: binding.address as `0x${string}`,
          addressIndex: binding.addressIndex,
          keyDomainKind: context.keyDomainSource.kind
        }
      },
      chain: {
        assertChain: async (chainId, signal) => {
          await rpcFor(chainId).assertExpectedChain(signal)
        },
        getCode: (chainId, address, signal) => rpcFor(chainId).getCode(address, signal),
        getNonce: async (chainId, address, block, signal) =>
          BigInt(await rpcFor(chainId).getTransactionCount(address, block, signal)),
        getNativeBalance: async (chainId, address, signal) =>
          BigInt(await rpcFor(chainId).getNativeBalance(address, signal)),
        call: (chainId, to, data, signal) =>
          rpcFor(chainId).call({ to, valueRaw: '0', data }, 'latest', signal)
      },
      worker: createSponsoredGasWorker(client),
      store,
      repository,
      resolveAssets: () =>
        createBackgroundEvmTransferAssetRegistry(getEvmNetworkConfig(DEFAULT_NETWORK), []),
      signTypedData: async input => {
        const client = new EvmMultichainSigningClient({ credentials: credentialSession })
        const walletId = parseKeyDomainId(input.walletId)
        const prepared = await client.prepare(
          walletId,
          {
            kind: 'evm-typed-data',
            chainId: parseChainId(input.chainId).id,
            addressIndex: input.addressIndex,
            typedDataJson: input.typedDataJson
          },
          input.signal
        )
        if (prepared.execution.kind !== 'internal') {
          await client.cancel(walletId, prepared.commandId, input.signal)
          throw new EvmGasPaymentError(
            'account-rejected',
            'Sponsored fees are available for software accounts.'
          )
        }
        const signed = await client.confirm(walletId, prepared.commandId, input.signal)
        if (
          signed.kind !== 'signature' ||
          !signed.address ||
          signed.address.toLowerCase() !== input.address.toLowerCase()
        ) {
          throw new EvmGasPaymentError('account-rejected', 'The fee payment was rejected.')
        }
        return signed.signature.value as Hex
      },
      signAuthorization: (request, options) => signEvm7702Authorization(request, options),
      diagnostics: draft => {
        void appendDiagnosticLog(draft).catch(() => undefined)
      }
    })
  }
  return orchestrator
}

function rpcFor(chainId: string) {
  const network = resolveEvmNetworkCatalog(DEFAULT_NETWORK, getActiveChainEndpointSettings()).find(
    candidate => candidate.chainId === chainId
  )
  if (!network)
    throw new EvmGasPaymentError('gas-payment-unavailable', 'USDC fee payment is unavailable.')
  return createConfiguredEvmRpcClient(DEFAULT_NETWORK, network)
}

function readTransfer(message: Record<string, unknown>) {
  const intent = isRecord(message.intent) ? message.intent : {}
  const chainId = text(message.chainId) ?? text(intent.chainId)
  if (!chainId)
    throw new EvmGasPaymentError('gas-payment-unavailable', 'USDC fee payment is unavailable.')
  const executionMode = message.executionMode ?? intent.executionMode
  const mode: 'main' | 'private' | undefined =
    executionMode === 'main' || executionMode === 'private' ? executionMode : undefined
  const phase: 'prefetch' | 'quote' | undefined =
    message.phase === 'prefetch' || message.phase === 'quote' ? message.phase : undefined
  return {
    chainId,
    ...((text(message.assetId) ?? text(intent.assetId))
      ? { assetId: text(message.assetId) ?? text(intent.assetId) }
      : {}),
    ...((text(message.recipient) ?? text(intent.recipient))
      ? { recipient: text(message.recipient) ?? text(intent.recipient) }
      : {}),
    ...((text(message.amountRaw) ?? text(intent.amountRaw))
      ? { amountRaw: text(message.amountRaw) ?? text(intent.amountRaw) }
      : {}),
    ...((text(message.feeTokenAssetId) ?? text(intent.feeTokenAssetId))
      ? { feeTokenAssetId: text(message.feeTokenAssetId) ?? text(intent.feeTokenAssetId) }
      : {}),
    feeTier: feeTier(message, intent),
    ...(mode ? { executionMode: mode } : {}),
    ...(message.manualRetry === true ? { manualRetry: true } : {}),
    ...(phase ? { phase } : {}),
    source: 'extension' as const
  }
}

function reviewId(message: Record<string, unknown>): string {
  const id = text(message.transactionId) ?? text(message.pendingId)
  if (!id) throw new EvmGasPaymentError('review-changed', 'The transfer changed.')
  return id
}

function errorResponse(error: unknown) {
  const known = error instanceof EvmGasPaymentError ? error : null
  return {
    error: {
      code: known?.code ?? 'gas-quote-unavailable',
      message: known?.message ?? 'USDC fee quote unavailable.',
      retryable: known?.retryable ?? true,
      retriable: known?.retryable ?? true,
      ...(known?.review !== undefined ? { review: known.review } : {})
    }
  }
}

/**
 * Extension-page dispatch for sponsored EVM transfers.
 * Returns false when the message belongs to another handler.
 */
export function routeEvmGasPaymentMessage(
  message: { readonly type?: unknown },
  sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void
): boolean {
  if (typeof message.type !== 'string' || !MESSAGE_TYPES.has(message.type)) return false
  if (!isTrustedRuntimeMessageSender(message.type, sender, chrome.runtime.id)) {
    sendResponse(
      errorResponse(
        new EvmGasPaymentError(
          'account-rejected',
          'Sponsored fees are available for software accounts.'
        )
      )
    )
    return true
  }
  const body = message as Record<string, unknown>
  void handle(message.type, body)
    .then(result => {
      if (
        result &&
        typeof result === 'object' &&
        'status' in result &&
        (result.status === 'gas-fee-changed' || result.status === 'gas-quote-expired')
      ) {
        sendResponse({
          error: {
            code: result.code ?? result.status,
            message: result.message ?? 'The fee changed.',
            retryable: false,
            retriable: false,
            ...(result.review ? { review: result.review } : {})
          }
        })
        return
      }
      if (
        message.type === 'APPROVE_EVM_SPONSORED_TRANSFER' ||
        message.type === 'RESUME_EVM_SPONSORED_TRANSFER'
      ) {
        void chrome.alarms.create(EVM_TRANSACTION_MONITOR_ALARM, { when: Date.now() + 100 })
      }
      sendResponse({ result })
    })
    .catch(error => {
      sendResponse(errorResponse(error))
    })
  return true
}

async function handle(type: string, message: Record<string, unknown>) {
  const payment = sponsoredOrchestrator()
  if (type === 'ESTIMATE_EVM_GAS_PAYMENT_QUOTE') return payment.estimate(readTransfer(message))
  if (type === 'PREPARE_EVM_SPONSORED_TRANSFER') return payment.prepare(readTransfer(message))
  if (type === 'REFRESH_EVM_SPONSORED_TRANSFER') {
    return payment.refresh({
      id: reviewId(message),
      ...(typeof message.payloadFingerprint === 'string'
        ? { payloadFingerprint: message.payloadFingerprint }
        : {})
    })
  }
  if (type === 'APPROVE_EVM_SPONSORED_TRANSFER') {
    if (typeof message.payloadFingerprint !== 'string') {
      throw new EvmGasPaymentError('review-changed', 'The transfer changed.')
    }
    return payment.approve({
      id: reviewId(message),
      payloadFingerprint: message.payloadFingerprint
    })
  }
  return payment.resume({ id: reviewId(message) })
}

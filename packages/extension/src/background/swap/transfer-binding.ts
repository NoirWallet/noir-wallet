import type { ChainAccountScope } from '@/core/accounts/domain'
import { getEvmRouteAssetIdentity } from '@/core/chains/cross-chain-asset-group'
import { isEvmNativeQuoteAddress } from '@/core/transactions/rhea-swap-binding'
import { getRheaSwapQuoteDeadline } from '@/core/transactions/rhea-swap-quote-validity'
import {
  assertNearIntentsTransferBinding,
  parseNearIntentsTransactionBinding,
  parseRheaSwapTransactionBinding,
  type RheaSwapTransactionBinding,
  type TransactionGraph,
  type TransactionProtocolBinding
} from '@/core/transactions/domain'
import type { PeaEvmExecutionAccount } from '@/infrastructure/chains/evm'
import { getRheaSwapSessionCoordinator } from './rhea/rhea-swap'
import type { EvmContractCallIntent, EvmTransferIntent } from '@/core/chains/evm/runtime-contract'

export interface TransferBindingOptions {
  readonly validateRheaSwapQuote?: (
    quoteHandle: string,
    executionMode: 'main' | 'private' | undefined,
    binding: RheaSwapTransactionBinding,
    executionAccount?: PeaEvmExecutionAccount
  ) => Promise<RheaSwapTransactionBinding | undefined>
}

export function parseTransferBinding(deposit: unknown, execution: unknown) {
  if (deposit !== undefined && execution !== undefined)
    throw new Error('A transfer cannot bind multiple protocols')
  if (deposit !== undefined) return parseNearIntentsTransactionBinding(deposit)
  if (execution !== undefined) return parseRheaSwapTransactionBinding(execution)
}

function sameAddress(chain: string, left: string, right: string) {
  return chain.startsWith('eip155:') ? left.toLowerCase() === right.toLowerCase() : left === right
}

export async function readBoundSwapBuild(
  service: NonNullable<ReturnType<typeof getRheaSwapSessionCoordinator>>,
  binding: RheaSwapTransactionBinding
) {
  const { quoteHandle, origin, destination } = binding
  const [security, quote, build] = await Promise.all([
    service.readQuoteSecurityContext(quoteHandle),
    service.readQuoteView(quoteHandle),
    service.readPreparedBuild(quoteHandle)
  ])
  const { request, scope: owner } = security
  if (
    !owner ||
    origin.protocolChainId !== build.fromChain ||
    destination.protocolChainId !== build.toChain ||
    !sameAddress(origin.chainId, request.sender, binding.sender) ||
    !sameAddress(destination.chainId, request.recipient ?? '', destination.recipient) ||
    binding.executionId !== build.executionId ||
    binding.router !== build.router ||
    binding.originAmountRaw !== build.amountIn ||
    destination.expectedAmountRaw !== build.estimatedOut ||
    destination.minimumAmountRaw !== build.minAmountOut ||
    binding.isCrossChain !== (build.isCrossChain || request.confidentiality === 'basic') ||
    binding.expiresAt > getRheaSwapQuoteDeadline(quote) ||
    binding.expiresAt <= Date.now()
  )
    throw new Error('Swap transfer does not match the reviewed quote')
  return { request, owner, build }
}

async function authorizeQuote(
  binding: RheaSwapTransactionBinding,
  scope: ChainAccountScope,
  options: TransferBindingOptions,
  mode?: 'main' | 'private',
  account?: PeaEvmExecutionAccount
) {
  const { quoteHandle, origin } = binding
  const evm = scope.chainId.startsWith('eip155:')
  const verified = evm
    ? await options.validateRheaSwapQuote?.(quoteHandle, mode, binding, account)
    : binding
  if (!verified) throw new Error('Swap quote authorization is unavailable')
  const service = getRheaSwapSessionCoordinator()
  if (!service) throw new Error('Swap quote is unavailable')
  const { request, owner, build } = await readBoundSwapBuild(service, binding)
  if (
    owner.walletId !== scope.keyDomainId ||
    owner.accountId !== scope.accountId ||
    origin.chainId !== scope.chainId
  )
    throw new Error('Swap transfer does not match the reviewed account')
  const execution = build.execution
  if (evm) {
    const asset = getEvmRouteAssetIdentity(
      scope.chainId,
      request.tokenIn.address,
      isEvmNativeQuoteAddress(request.fromChain, request.tokenIn.address)
    )
    if (
      execution.kind !== 'evm-transaction' ||
      `eip155:${execution.tx.chainId}` !== scope.chainId ||
      `eip155:${build.fromChain}` !== scope.chainId ||
      !asset ||
      origin.assetId !== `${asset.chainId}/${asset.namespace}:${asset.reference}` ||
      !sameAddress(scope.chainId, execution.tx.to, binding.sourceTarget) ||
      (execution.tx.from && !sameAddress(scope.chainId, execution.tx.from, binding.sender))
    )
      throw new Error('Swap contract does not match the reviewed quote')
  } else if (
    execution.kind !== 'bitcoin-transfer' ||
    build.fromChain !== 'btc' ||
    (owner.purpose !== 'wallet-swap' && owner.purpose !== 'public-cross-chain-send') ||
    (owner.purpose === 'public-cross-chain-send' && binding.userAction !== 'transfer') ||
    execution.depositAddress !== binding.sourceTarget ||
    execution.amount !== binding.originAmountRaw
  )
    throw new Error('Swap deposit does not match the reviewed quote')
  return { verified, execution }
}

function assertPayment(
  binding: TransactionProtocolBinding,
  scope: ChainAccountScope,
  sender: string,
  payment: EvmTransferIntent
) {
  if (binding.provider === 'near-intents') {
    assertNearIntentsTransferBinding({
      binding,
      chainId: scope.chainId,
      ...payment,
      now: Date.now()
    })
    if (!sameAddress(scope.chainId, binding.refundAddress, sender))
      throw new Error('Transfer refund address does not match the selected account')
  } else if (
    !sameAddress(scope.chainId, binding.sender, sender) ||
    binding.sourceTarget !== payment.recipient ||
    binding.origin.assetId !== payment.assetId ||
    binding.originAmountRaw !== payment.amountRaw
  )
    throw new Error('Transfer does not match the reviewed payment')
}

export async function bindTransfer(
  binding: TransactionProtocolBinding,
  scope: ChainAccountScope,
  sender: string,
  intent: EvmTransferIntent | EvmContractCallIntent,
  options: TransferBindingOptions = {},
  mode?: 'main' | 'private',
  account?: PeaEvmExecutionAccount
) {
  if ('recipient' in intent) {
    assertPayment(binding, scope, sender, intent)
    if (binding.provider === 'near-intents') return { nearIntentsBinding: binding }
  }
  if (
    binding.provider !== 'rhea-cross-chain-dex' ||
    !sameAddress(scope.chainId, binding.sender, sender)
  )
    throw new Error('Transfer does not match the reviewed sender')
  const { verified, execution } = await authorizeQuote(binding, scope, options, mode, account)
  if (execution.kind === 'evm-transaction') {
    if ('calldata' in intent) {
      if (
        intent.valueRaw !== execution.tx.value ||
        intent.calldata.toLowerCase() !== execution.tx.data.toLowerCase() ||
        !sameAddress(scope.chainId, intent.contractAddress, execution.tx.to)
      )
        throw new Error('Contract call does not match the reviewed quote')
    } else if (
      !('recipient' in intent) ||
      execution.tx.data.toLowerCase() !== '0x' ||
      intent.amountRaw !== execution.tx.value ||
      !sameAddress(scope.chainId, intent.recipient, execution.tx.to)
    )
      throw new Error('Transfer does not match the reviewed quote')
  }
  return { rheaSwapBinding: verified }
}

export async function validateTransferBinding(
  binding: TransactionProtocolBinding,
  scope: ChainAccountScope,
  options: TransferBindingOptions,
  review?: TransactionGraph,
  publicSender?: string
) {
  if (binding.provider === 'rhea-cross-chain-dex') await authorizeQuote(binding, scope, options)
  if (!review) return
  const intent = review.root.intent
  if (
    !intent?.primaryAmount ||
    !intent.recipient ||
    intent.sender?.chainId !== scope.chainId ||
    intent.recipient.chainId !== scope.chainId ||
    (binding.provider === 'near-intents' &&
      publicSender &&
      !sameAddress(scope.chainId, intent.sender.address, publicSender))
  )
    throw new Error('Protocol transfer does not match the authorized account')
  assertPayment(binding, scope, intent.sender.address, {
    ...intent.primaryAmount,
    recipient: intent.recipient.address
  })
}

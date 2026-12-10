import {
  assertPrivateQuoteRoute,
  getPrivateWithdrawAsset,
  isPrivateWithdrawPurpose,
  parseRheaSwapQuoteRequest
} from '@/core/transactions/rhea-swap/rhea-swap-model'
import { isNoirPublicConfidentialTransferReferral } from '@/config/intents'
import { parseAssetId } from '@/core/chains/registry'
import { parseDisplayUnitAmount } from '@/lib/number-format'
import { toRheaSwapProtocolRequest } from '@/services/swap/providers/crosschain-dex/adapter'
import type { RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type { PeaEvmExecutionAccount } from '@/infrastructure/chains/evm'
import type { SwapApprovalContinuation } from '../approvals/swap-approval-continuation'
import type { AccountNetworksCoordinator } from '../wallet/account-networks'
import { accountContextTransition } from '../wallet/account-context-transition'
import type { RheaSwapService } from '@/services/swap/providers/rhea/background/service'
import type { ResolvePrivateWithdrawRefundAddress } from '@/services/swap/providers/one-click/public-confidential-transfer'

export function createSwapContinuationQuoteReader({
  requireCurrentPrivateSwapQuote,
  rheaSwapService
}: {
  requireCurrentPrivateSwapQuote: ReturnType<typeof createSwapQuoteVerifier>
  rheaSwapService: Pick<
    RheaSwapService,
    'readQuoteSecurityContext' | 'readEvmTransactionPlan' | 'readEvmSignaturePlan' | 'readQuoteView'
  > | null
}) {
  return async (record: SwapApprovalContinuation) => {
    const { quoteHandle, quoteRequestKey } = record
    if (!quoteHandle || !quoteRequestKey || !rheaSwapService) return null
    return accountContextTransition.runActiveOperation(async () => {
      try {
        await requireCurrentPrivateSwapQuote(quoteHandle, record.sourceMode)
        const { request, scope } = await rheaSwapService.readQuoteSecurityContext(quoteHandle)
        const requestKey: unknown = JSON.parse(quoteRequestKey)
        if (
          !Array.isArray(requestKey) ||
          requestKey.length !== 4 ||
          requestKey[0] !== record.sourceAssetId ||
          requestKey[1] !== record.destinationAssetId ||
          JSON.stringify(
            toRheaSwapProtocolRequest(
              parseRheaSwapQuoteRequest(requestKey[3]),
              isNoirPublicConfidentialTransferReferral(request.extensions?.referral)
                ? scope?.purpose
                : undefined
            )
          ) !== JSON.stringify(request)
        )
          return null
        const source = parseAssetId(record.sourceAssetId)
        if (
          typeof request.tokenIn.decimals !== 'number' ||
          request.fromChain !== record.chainId.slice('eip155:'.length) ||
          request.sender.toLowerCase() !== record.owner.toLowerCase() ||
          request.recipient?.toLowerCase() !== record.recipientAddress.toLowerCase() ||
          request.tokenIn.address.toLowerCase() !== record.token.toLowerCase() ||
          request.amountIn !== parseDisplayUnitAmount(record.amountIn, request.tokenIn.decimals) ||
          source.chainId !== record.chainId ||
          source.namespace !== 'erc20' ||
          source.reference.toLowerCase() !== record.token.toLowerCase()
        )
          return null
        let approval
        try {
          approval = (await rheaSwapService.readEvmTransactionPlan(quoteHandle)).approval
        } catch {
          approval = (await rheaSwapService.readEvmSignaturePlan(quoteHandle)).approval
        }
        if (
          !approval ||
          approval.transaction.to.toLowerCase() !== record.token.toLowerCase() ||
          approval.spender.toLowerCase() !== record.spender.toLowerCase() ||
          approval.amountRaw !== record.amountRaw
        )
          return null
        return rheaSwapService.readQuoteView(quoteHandle)
      } catch {
        return null
      }
    })
  }
}

export function createSwapQuoteVerifier(
  rheaSwapService: RheaSwapService | null,
  readCatalog: AccountNetworksCoordinator['readCatalog'],
  resolvePrivateWithdrawRefundAddress: ResolvePrivateWithdrawRefundAddress
) {
  return async function requireCurrentPrivateSwapQuote(
    quoteHandle: string,
    executionMode?: 'main' | 'private',
    binding?: RheaSwapTransactionBinding,
    executionAccount?: PeaEvmExecutionAccount
  ): Promise<RheaSwapTransactionBinding | undefined> {
    if (!rheaSwapService) throw new Error('RHEA Swap is unavailable')
    const quote = await rheaSwapService.readQuoteSecurityContext(quoteHandle)
    const catalog = await readCatalog()
    if (!catalog && /^[1-9]\d*$/.test(quote.request.fromChain)) {
      throw new Error('Wallet accounts are unavailable')
    }
    if (!quote.scope) {
      throw new Error('Swap quote needs to be refreshed before signing.')
    }
    const account = catalog?.accounts.find(candidate => candidate.active)
    assertPrivateQuoteRoute(
      quote.request,
      account ?? null,
      quote.scope.purpose ?? 'private-swap',
      quote.scope
    )
    const dappPrivateAccount =
      quote.scope.purpose === 'private-dapp-transfer' &&
      executionAccount?.kind === 'pea' &&
      executionAccount.address.toLowerCase() === quote.request.sender.toLowerCase()
    const expectedExecutionMode =
      quote.scope.purpose === 'public-private-send' ||
      quote.scope.purpose === 'wallet-swap' ||
      quote.scope.purpose === 'public-cross-chain-send' ||
      quote.scope.purpose === 'confidential-funding' ||
      quote.scope.purpose === 'public-private-move' ||
      dappPrivateAccount
        ? 'main'
        : 'private'
    if (
      executionMode &&
      (executionMode !== expectedExecutionMode ||
        (quote.scope.purpose === 'private-dapp-transfer' && !dappPrivateAccount))
    ) {
      throw new Error('Private quote execution mode changed. Get a new quote.')
    }
    if (binding) {
      const isCrossChainWithdraw = quote.scope.purpose === 'private-cross-chain-withdraw'
      const isSameChainWithdraw = quote.scope.purpose === 'private-transfer'
      const isWithdraw = isPrivateWithdrawPurpose(quote.scope.purpose)
      if (
        binding.quoteHandle !== quoteHandle ||
        binding.sender.toLowerCase() !== quote.request.sender.toLowerCase() ||
        binding.destination.recipient.toLowerCase() !== quote.request.recipient?.toLowerCase() ||
        (binding.balanceTransfer !== undefined && !isWithdraw) ||
        (isCrossChainWithdraw &&
          (!binding.isCrossChain ||
            binding.origin.protocolChainId !== quote.request.fromChain ||
            binding.destination.protocolChainId !== quote.request.toChain ||
            binding.origin.assetId !==
              getPrivateWithdrawAsset(quote.request.fromChain, quote.request.tokenIn)?.id ||
            binding.destination.assetId !==
              getPrivateWithdrawAsset(quote.request.toChain, quote.request.tokenOut)?.id)) ||
        (isSameChainWithdraw &&
          (binding.origin.protocolChainId !== quote.request.fromChain ||
            binding.destination.protocolChainId !== quote.request.toChain ||
            !binding.origin.chainId.startsWith('eip155:') ||
            binding.origin.chainId !== binding.destination.chainId ||
            binding.origin.assetId !== binding.destination.assetId ||
            binding.sender.toLowerCase() === binding.destination.recipient.toLowerCase())) ||
        ((isWithdraw ||
          quote.scope.purpose === 'private-cross-chain-send' ||
          quote.scope.purpose === 'private-dapp-transfer' ||
          quote.scope.purpose === 'public-private-send' ||
          quote.scope.purpose === 'public-cross-chain-send') &&
          binding.userAction !== 'transfer')
      ) {
        throw new Error('Private quote execution does not match its reviewed route.')
      }
      if (!isWithdraw) return binding
      const build = await rheaSwapService.readPreparedBuild(quoteHandle)
      const viewer = build.deposit?.viewer
      const refundAddress = await resolvePrivateWithdrawRefundAddress(quote.scope)
      if (
        build.executionId !== binding.executionId ||
        viewer?.chainFamily !== 'evm' ||
        viewer.signingMode !== 'public' ||
        viewer.walletAddress.toLowerCase() !== refundAddress.toLowerCase()
      ) {
        throw new Error('Withdraw refund account changed. Get a new quote.')
      }
      return Object.freeze({ ...binding, balanceTransfer: 'withdraw', refundDomain: 'shield' })
    }
  }
}

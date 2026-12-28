import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { isAccountScopeForNetwork, type AccountScope } from '@/core/wallet/account-scope'
import type { QuoteBinding } from '@/types'
import { resolveRheaSwapCanonicalAssetId } from '@/core/transactions/rhea-swap-asset-identity'
import { parseAssetId } from '@/core/chains/registry'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { parseAccountId } from '@/core/accounts/domain'
import {
  assertPrivateQuoteRoute,
  getPrivateWithdrawAsset,
  isPrivateWithdrawPurpose,
  samePrivateWithdrawAsset,
  sameQuotedAccount
} from '@/services/swap/rhea/rhea-swap-model'
import {
  isPrivateWithdrawWalletChainId,
  type RheaSwapTransactionBinding
} from '@/core/transactions/domain'
import type { PeaEvmExecutionAccount } from '@/infrastructure/chains/evm'
import { backgroundZcashWalletRuntime } from '../chains/zcash/zcash-wallet-runtime'
import { backgroundState } from '../bootstrap/runtime-state'
import { backgroundServices } from '../bootstrap/services'

export async function refreshLegacySwapReceipt(
  scope: AccountScope,
  binding: QuoteBinding,
  hash: string
): Promise<void> {
  if (
    backgroundState.networkRestartRequired ||
    !isAccountScopeForNetwork(scope, DEFAULT_NETWORK) ||
    !binding.recipient ||
    binding.recipientType === 'CONFIDENTIAL_INTENTS'
  ) {
    return
  }
  let chainId = binding.destinationChain?.includes(':') ? binding.destinationChain : undefined
  if (!chainId && binding.destinationAsset) {
    const assetId = resolveRheaSwapCanonicalAssetId(binding.destinationAsset, DEFAULT_NETWORK)
    if (assetId) chainId = parseAssetId(assetId).chainId
  }
  if (!chainId) return
  await backgroundState.activityCoordinator?.refreshSwapReceipt(
    { keyDomainId: parseKeyDomainId(scope.walletId), accountId: parseAccountId(scope.accountId) },
    chainId,
    binding.recipient,
    hash
  )
}

export async function readDirectoryNearPrivateExecutionAddress(
  keyDomainId: string,
  accountId: string,
  chainId: string
): Promise<string | null> {
  try {
    const catalog = await backgroundState.accountNetworksCoordinator.readCatalog({
      deriveMissingAddresses: true
    })
    const address = catalog?.accounts
      .find(item => item.walletId === keyDomainId && item.accountId === accountId)
      ?.networks.find(network => network.chainId === chainId)?.privateExecutionAddress
    return typeof address === 'string' && /^[0-9a-f]{64}$/.test(address) ? address : null
  } catch {
    return null
  }
}

export async function resolvePrivateWithdrawViewer(scope: {
  readonly walletId: string
  readonly accountId: string
}) {
  if (!backgroundState.confidentialFundingCoordinator) {
    throw new Error('Shield refund account is unavailable')
  }
  return backgroundState.confidentialFundingCoordinator.resolveShieldAccountViewer({
    keyDomainId: scope.walletId,
    accountId: scope.accountId
  })
}

export async function requireCurrentPrivateSwapQuote(
  quoteHandle: string,
  executionMode?: 'main' | 'private',
  binding?: RheaSwapTransactionBinding,
  executionAccount?: PeaEvmExecutionAccount
): Promise<RheaSwapTransactionBinding | undefined> {
  const rheaSwapSessions = backgroundServices.rheaSwapSessions
  if (!rheaSwapSessions) throw new Error('RHEA Swap is unavailable')
  const quote = await rheaSwapSessions.readQuoteSecurityContext(quoteHandle)
  const catalog = await backgroundState.accountNetworksCoordinator.readCatalog()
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
    quote.scope,
    backgroundZcashWalletRuntime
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
      !sameQuotedAccount(binding.sender, quote.request.sender, quote.request.fromChain) ||
      !sameQuotedAccount(
        binding.destination.recipient,
        quote.request.recipient,
        quote.request.toChain
      ) ||
      (binding.balanceTransfer !== undefined && !isWithdraw) ||
      (isCrossChainWithdraw &&
        (!binding.isCrossChain ||
          binding.origin.protocolChainId !== quote.request.fromChain ||
          binding.destination.protocolChainId !== quote.request.toChain ||
          !samePrivateWithdrawAsset(
            binding.origin.assetId,
            getPrivateWithdrawAsset(quote.request.fromChain, quote.request.tokenIn)?.id
          ) ||
          !samePrivateWithdrawAsset(
            binding.destination.assetId,
            getPrivateWithdrawAsset(quote.request.toChain, quote.request.tokenOut)?.id
          ))) ||
      (isSameChainWithdraw &&
        (binding.origin.protocolChainId !== quote.request.fromChain ||
          binding.destination.protocolChainId !== quote.request.toChain ||
          !isPrivateWithdrawWalletChainId(binding.origin.chainId) ||
          binding.origin.chainId !== binding.destination.chainId ||
          binding.origin.assetId !== binding.destination.assetId ||
          sameQuotedAccount(
            binding.sender,
            binding.destination.recipient,
            quote.request.fromChain
          ))) ||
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
    const build = await rheaSwapSessions.readPreparedBuild(quoteHandle)
    const viewer = build.deposit?.viewer
    const expectedViewer = await resolvePrivateWithdrawViewer(quote.scope)
    if (
      build.executionId !== binding.executionId ||
      viewer?.chainFamily !== expectedViewer.chainFamily ||
      viewer.signingMode !== expectedViewer.signingMode ||
      viewer.walletAddress !== expectedViewer.walletAddress
    ) {
      throw new Error('Withdraw refund account changed. Get a new quote.')
    }
    return Object.freeze({ ...binding, balanceTransfer: 'withdraw', refundDomain: 'shield' })
  }
}

import type { AccountNetworksCatalog } from '@/ports/runtime/account-context'
import type { SwapShieldRuntime } from '@/ports/runtime/swap-shield'
import { bindNearIntentsSigningRuntime } from '@/services/swap/providers/near-intents/background/status/signing'
import type { ResolvePrivateWithdrawRefundAddress } from '@/services/swap/providers/rhea/background/public-confidential-transfer'
import type { AccountScope } from '@/core/wallet/account-scope'
import { parseTransactionId, type RheaSwapTransactionBinding } from '@/core/transactions/domain'
import type { PeaEvmExecutionAccount } from '@/infrastructure/chains/evm'
import { EvmMultichainSigningClient } from '@/infrastructure/keyring/multichain/evm-signing-client'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { useWalletStore } from '@/store/wallet-store'
import type { BalanceStore } from '@/store/balance/background'
import {
  assertPrivateQuoteRoute,
  getPrivateWithdrawAsset,
  isPrivateWithdrawPurpose
} from '@/services/swap/providers/rhea/model'
import {
  createBackgroundRheaSwapEvmSignatureCoordinator,
  type RheaSwapEvmSignatureCoordinator
} from '@/services/swap/providers/rhea/background/evm-signature'
import {
  createBackgroundRheaSwapService,
  recoverRheaWithdrawActivity
} from '@/services/swap/providers/rhea/background/factory'
import type { RheaSwapService } from '@/services/swap/providers/rhea/background/service'
import { prepareRheaSwapZcashDestinationCatchUp } from '@/services/swap/providers/rhea/background/zcash-sync'
import { RheaSwapTransactionMonitor } from '@/services/swap/providers/rhea/background/transaction-monitor'
import { CombinedEvmSwap, COMBINED_EVM_SWAP_ALARM } from './combined-evm-swap'

export interface BackgroundSwapServiceDeps {
  readonly readActiveWalletScope: () => Promise<{
    readonly keyDomainId: string
    readonly accountId: string
  } | null>
  readonly networkRestartRequired: () => boolean
  readonly walletLockCleanupPending: () => boolean
  readonly readAccountCatalog: () => Promise<AccountNetworksCatalog | null>
  readonly resolvePrivateWithdrawRefundAddress: ResolvePrivateWithdrawRefundAddress
  readonly runtime: SwapShieldRuntime
  readonly balanceStore: Pick<BalanceStore, 'invalidate'>
  readonly getZcashAccountScopes: () => readonly AccountScope[]
  readonly revealSettledSwapDestinationAsset: (assetId: string) => Promise<void>
}

export interface BackgroundSwapService {
  readonly rheaSwapService: RheaSwapService | null
  readonly combinedEvmSwap: CombinedEvmSwap
  readonly rheaSwapTransactionMonitor: RheaSwapTransactionMonitor | null
  readonly rheaSwapEvmSignatureCoordinator: RheaSwapEvmSignatureCoordinator | null
  requireCurrentPrivateSwapQuote(
    quoteHandle: string,
    executionMode?: 'main' | 'private',
    binding?: RheaSwapTransactionBinding,
    executionAccount?: PeaEvmExecutionAccount
  ): Promise<RheaSwapTransactionBinding | undefined>
}

export function createBackgroundSwapService(
  deps: BackgroundSwapServiceDeps
): BackgroundSwapService {
  bindNearIntentsSigningRuntime(deps.runtime)
  const rheaSwapService =
    DEFAULT_NETWORK === 'mainnet'
      ? createBackgroundRheaSwapService(deps.resolvePrivateWithdrawRefundAddress)
      : null
  const requireCurrentPrivateSwapQuote = async (
    quoteHandle: string,
    executionMode?: 'main' | 'private',
    binding?: RheaSwapTransactionBinding,
    executionAccount?: PeaEvmExecutionAccount
  ): Promise<RheaSwapTransactionBinding | undefined> => {
    if (!rheaSwapService) throw new Error('RHEA Swap is unavailable')
    const quote = await rheaSwapService.readQuoteSecurityContext(quoteHandle)
    const catalog = await deps.readAccountCatalog()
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
      const refundAddress = await deps.resolvePrivateWithdrawRefundAddress(quote.scope)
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
  const combinedSwapRepository = new IndexedDbTransactionRepository()
  const combinedEvmSwap = new CombinedEvmSwap({
    router: () => deps.runtime.getEvmRouter(),
    quote: rheaSwapService,
    readAccount: async () => {
      const active = await deps.readActiveWalletScope()
      return {
        network: DEFAULT_NETWORK,
        walletId: active?.keyDomainId ?? null,
        accountId: active?.accountId ?? null,
        unlockEpoch:
          !active || deps.networkRestartRequired() || deps.walletLockCleanupPending()
            ? null
            : await deps.runtime.credentials.getUnlockEpoch()
      }
    },
    readGraph: (scope, id) => combinedSwapRepository.get(scope, parseTransactionId(id)),
    validateQuote: async (binding, executionMode) => {
      await requireCurrentPrivateSwapQuote(binding.quoteHandle, executionMode, binding)
    },
    checkApproval: async (scope, chainId) => {
      await deps.runtime.getEvmMonitor()?.pollApprovalScope(chainId, scope)
    },
    schedule: async () => {
      if (!(await chrome.alarms.get(COMBINED_EVM_SWAP_ALARM))) {
        await chrome.alarms.create(COMBINED_EVM_SWAP_ALARM, { delayInMinutes: 0.5 })
      }
    }
  })
  const rheaSwapTransactionMonitor = rheaSwapService
    ? new RheaSwapTransactionMonitor(rheaSwapService, {
        loadZcashAccountScopes: deps.getZcashAccountScopes,
        recoverWithdrawActivity: recoverRheaWithdrawActivity,
        recheckEvmTransactions: async () => {
          await deps.runtime.getEvmMonitor()?.init()
        },
        revealDestinationAsset: deps.revealSettledSwapDestinationAsset,
        prepareZcashDestinationCatchUp: scope =>
          prepareRheaSwapZcashDestinationCatchUp(scope, {
            getNetwork: () => deps.runtime.wallet.zcash.getNetwork(),
            accountExists: (walletId, accountId) =>
              Boolean(useWalletStore.getState().getAccount(walletId, accountId)),
            getActiveScope: () => {
              const state = useWalletStore.getState()
              return {
                network: state.currentNetwork,
                walletId: state.currentWalletId,
                accountId: state.currentAccountId
              }
            },
            markNeedsCatchUp: deps.runtime.wallet.markWalletNeedsCatchUp,
            catchUp: deps.runtime.wallet.catchUpAfterOnChainTx,
            onCatchUpError: error => {
              console.warn('[RHEA Swap Monitor] Zcash destination catch-up failed', {
                errorName: error instanceof Error ? error.name : 'UnknownError'
              })
            }
          }),
        refreshPortfolio: async ({ scope, chainIds }) => {
          await deps.balanceStore.invalidate({ network: DEFAULT_NETWORK, ...scope }, chainIds)
        },
        updateZcashTransaction: (accountKey, transactionId, updates) =>
          deps.runtime.wallet.transactions.updateTransaction(accountKey, transactionId, updates),
        analytics: deps.runtime.analytics
      })
    : null
  const rheaSwapEvmSignatureCoordinator = rheaSwapService
    ? createBackgroundRheaSwapEvmSignatureCoordinator(
        rheaSwapService,
        new EvmMultichainSigningClient({ credentials: deps.runtime.credentials }),
        deps.runtime.credentials,
        deps.runtime.ledger
      )
    : null
  return {
    rheaSwapService,
    combinedEvmSwap,
    rheaSwapTransactionMonitor,
    rheaSwapEvmSignatureCoordinator,
    requireCurrentPrivateSwapQuote
  }
}

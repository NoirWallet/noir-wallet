import { evmState } from '../chains/evm/runtime-state'
import { parseTransactionId } from '@/core/transactions/domain'
import { IndexedDbTransactionRepository } from '@/infrastructure/persistence/repositories'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { readActiveWalletScope } from '../account/active-scope'
import { backgroundState } from '../bootstrap/runtime-state'
import { backgroundServices } from '../bootstrap/services'
import { credentialSession } from '../wallet/credential-session'
import { COMBINED_EVM_SWAP_ALARM, CombinedEvmSwap } from './combined-evm-swap'
import { requireCurrentPrivateSwapQuote } from './swap-runtime'

export function createCombinedEvmSwap(): CombinedEvmSwap {
  const combinedSwapRepository = new IndexedDbTransactionRepository()
  return new CombinedEvmSwap({
    router: () => evmState.router,
    quote: backgroundServices.rheaSwapSessions,
    readAccount: async () => {
      const active = await readActiveWalletScope()
      return {
        network: DEFAULT_NETWORK,
        walletId: active?.keyDomainId ?? null,
        accountId: active?.accountId ?? null,
        unlockEpoch:
          !active ||
          backgroundState.networkRestartRequired ||
          backgroundState.walletLockCleanupPending
            ? null
            : await credentialSession.getUnlockEpoch()
      }
    },
    readGraph: (scope, id) => combinedSwapRepository.get(scope, parseTransactionId(id)),
    validateQuote: async (binding, executionMode) => {
      await requireCurrentPrivateSwapQuote(binding.quoteHandle, executionMode, binding)
    },
    checkApproval: async (scope, chainId) => {
      await evmState.monitor?.pollApprovalScope(chainId, scope)
    },
    schedule: async () => {
      if (!(await chrome.alarms.get(COMBINED_EVM_SWAP_ALARM))) {
        await chrome.alarms.create(COMBINED_EVM_SWAP_ALARM, { delayInMinutes: 0.5 })
      }
    }
  })
}

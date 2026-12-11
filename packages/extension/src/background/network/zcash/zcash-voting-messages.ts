import { hasExactRuntimeKeys } from '@/lib/runtime-message-security'
import { accountContextTransition } from '../../account/account-context-transition'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import { assertActiveBackgroundAccountScope } from './zcash-account-operations'
import { getZcashChainId } from '@/core/chains/registry'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { backgroundZcashWalletRuntime } from './zcash-wallet-runtime'
import { credentialSession } from '../../wallet/session/credential-session'
import { validateVotingDecisions } from '@/lib/voting'
import { withTxSyncPause } from './sync-scheduler'
import type { MessageHandlers } from '../../message-dispatch'
import type { BackgroundMultichainRuntime } from '../shared/multichain-runtime'
import type { createZcashAccountOperations } from './zcash-account-operations'

type Dependencies = Pick<
  ReturnType<typeof createZcashAccountOperations>,
  'prepareWalletCoreForTx'
> & {
  multichainRuntime: Pick<BackgroundMultichainRuntime, 'accountNetworksCoordinator'>
}

export function createZcashVotingHandlers({
  multichainRuntime,
  prepareWalletCoreForTx
}: Dependencies) {
  return {
    'network/voting|run|zcash'(message, _sender, sendResponse) {
      const action = message.action
      const actions = new Set([
        'discoverRounds',
        'checkEligibility',
        'roundStatus',
        'prepareRound',
        'roundProposals',
        'submitDelegation',
        'submitBallot',
        'resumeRound',
        'clearRound'
      ])
      const readActions = new Set(['discoverRounds', 'roundStatus', 'roundProposals'])
      const roundActions = new Set([...actions].filter(value => value !== 'discoverRounds'))
      const expectedKeys =
        action === 'discoverRounds'
          ? ['type', 'action', 'walletId', 'accountId']
          : action === 'submitBallot'
            ? ['type', 'action', 'walletId', 'accountId', 'roundId', 'decisions']
            : ['type', 'action', 'walletId', 'accountId', 'roundId']
      if (
        typeof action !== 'string' ||
        !actions.has(action) ||
        !hasExactRuntimeKeys(message, expectedKeys) ||
        typeof message.walletId !== 'string' ||
        message.walletId.length === 0 ||
        typeof message.accountId !== 'string' ||
        message.accountId.length === 0 ||
        (roundActions.has(action) &&
          (typeof message.roundId !== 'string' ||
            message.roundId.length === 0 ||
            message.roundId.length > 256 ||
            /[\u0000-\u001f\u007f-\u009f]/.test(message.roundId)))
      ) {
        sendResponse({ success: false, error: 'Invalid Zcash voting request' })
        return true
      }

      void accountContextTransition
        .runActiveOperation(async () => {
          await rehydrateWalletStore()
          const state = useWalletStore.getState()
          const walletId = state.currentWalletId
          const accountId = state.currentAccountId
          if (!walletId || !accountId) throw new Error('Select an active Zcash account')
          if (message.walletId !== walletId || message.accountId !== accountId) {
            throw new Error('Active account changed. Review this action again.')
          }
          const wallet = state.getWallet(walletId)
          if (!wallet || isZcashHardwareKeySource(wallet.keySource)) {
            throw new Error('Voting requires a software wallet')
          }
          await assertActiveBackgroundAccountScope(walletId, accountId)
          const account = wallet.accounts.find(candidate => candidate.id === accountId)
          if (!account) throw new Error('Active Zcash account is unavailable')
          const catalog = await multichainRuntime.accountNetworksCoordinator.readCatalog()
          const activeAccount = catalog?.accounts.find(
            candidate => candidate.active && candidate.accountId === accountId
          )
          if (
            !activeAccount ||
            activeAccount.walletId !== walletId ||
            activeAccount.walletSource.kind !== 'software' ||
            !activeAccount.networks.some(
              network => network.chainId === getZcashChainId(DEFAULT_NETWORK)
            )
          ) {
            throw new Error('The active account does not support Zcash voting')
          }

          const readyReadCore = readActions.has(action)
            ? backgroundZcashWalletRuntime.getReadyAccountCore(walletId, accountId)
            : null
          const execute = async () => {
            const core = readyReadCore ?? (await prepareWalletCoreForTx(walletId, accountId))
            switch (action) {
              case 'discoverRounds':
                return core.discoverVotingRounds()
              case 'checkEligibility':
                return core.checkVotingEligibility(message.roundId as string)
              case 'roundStatus':
                return core.getVotingRoundStatus(message.roundId as string)
              case 'prepareRound':
                return core.prepareVotingRound(message.roundId as string)
              case 'roundProposals':
                return core.getVotingRoundProposals(message.roundId as string)
              case 'submitDelegation': {
                const binding = await credentialSession.getCredentialBinding(walletId)
                return core.submitVotingDelegation(message.roundId as string, {
                  credentialGenerationId: binding.credentialGenerationId,
                  globalUnlockEpoch: binding.globalUnlockEpoch
                })
              }
              case 'submitBallot':
                return core
                  .getVotingRoundProposals(message.roundId as string)
                  .then(proposals =>
                    core.submitVotingBallot(
                      message.roundId as string,
                      validateVotingDecisions(proposals, message.decisions)
                    )
                  )
              case 'resumeRound':
                return core.resumeVotingRound(message.roundId as string)
              case 'clearRound':
                return core.clearVotingRound(message.roundId as string)
            }
          }
          if (readyReadCore) {
            if (!(await credentialSession.hasUnlockSession())) {
              throw new Error('Wallet locked and no attested credential session is available')
            }
            return execute()
          }
          return withTxSyncPause(walletId, execute)
        })
        .then(result => sendResponse({ success: true, result }))
        .catch(error =>
          sendResponse({
            success: false,
            error: error instanceof Error ? error.message : 'Zcash voting request failed'
          })
        )
      return true
    }
  } satisfies MessageHandlers
}

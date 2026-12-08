import { getZcashChainId } from '@/core/chains/registry'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import type { ZcashWalletCore } from '@/core/zcash/wallet-core'
import { TimeoutError } from '@/lib/async-utils'
import { hasExactRuntimeKeys } from '@/lib/runtime-message-security'
import { DEFAULT_NETWORK } from '@/lib/runtime-network'
import { getVotingErrorCode, isVotingProgressId, validateVotingDecisions } from '@/lib/voting'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { accountContextTransition } from './account-context-transition'
import type { AccountNetworksCoordinator } from './account-networks'
import { credentialSession } from './credential-session'
import { WalletSyncNotIdleError, withTxSyncPause } from './sync-scheduler'
import { backgroundZcashWalletRuntime } from './zcash-wallet-runtime'

interface VotingMessageContext {
  accountNetworksCoordinator: Pick<AccountNetworksCoordinator, 'readCatalog'>
  assertActiveBackgroundAccountScope: (walletId: string, accountId: string) => Promise<void>
  prepareWalletCoreForTx: (walletId: string, accountId: string) => Promise<ZcashWalletCore>
}

function parseVotingRequest(message: Record<string, unknown>) {
  const { action, walletId, accountId, roundId, progressId } = message
  if (
    typeof walletId !== 'string' ||
    walletId.length === 0 ||
    typeof accountId !== 'string' ||
    accountId.length === 0
  ) {
    return null
  }
  const scope = { walletId, accountId }
  const keys = ['type', 'action', 'walletId', 'accountId']
  if (action === 'discoverRounds') {
    const discovery = { ...scope, action } satisfies typeof scope & { action: 'discoverRounds' }
    return hasExactRuntimeKeys(message, keys) ? discovery : null
  }
  if (
    typeof roundId !== 'string' ||
    roundId.length === 0 ||
    roundId.length > 256 ||
    /[\u0000-\u001f\u007f-\u009f]/.test(roundId)
  ) {
    return null
  }
  keys.push('roundId')
  const round = { ...scope, roundId }
  switch (action) {
    case 'checkEligibility':
    case 'roundStatus':
    case 'prepareRound':
    case 'roundProposals':
    case 'clearRound':
      return hasExactRuntimeKeys(message, keys) ? { ...round, action } : null
    case 'submitDelegation':
    case 'submitBallot':
    case 'resumeRound': {
      if (progressId !== undefined) {
        if (!isVotingProgressId(progressId)) return null
        keys.push('progressId')
      }
      if (action === 'submitBallot') {
        keys.push('decisions')
        return hasExactRuntimeKeys(message, keys)
          ? { ...round, action, progressId, decisions: message.decisions }
          : null
      }
      return hasExactRuntimeKeys(message, keys) ? { ...round, action, progressId } : null
    }
    default:
      return null
  }
}

export function handleZcashVotingMessage(
  message: Record<string, unknown>,
  sendResponse: (response: unknown) => void,
  context: VotingMessageContext
): true {
  const request = parseVotingRequest(message)
  if (!request) {
    console.error('[Zcash Voting] Background rejected malformed request')
    sendResponse({ success: false, error: 'Invalid Zcash voting request' })
    return true
  }

  const { action, walletId, accountId } = request
  const startedAt = performance.now()
  let stage: 'account-context' | 'sync-idle' | 'wallet-ready' | 'credential' | 'worker' =
    'account-context'
  console.warn(`[Zcash Voting] Background received action=${action}`)
  void accountContextTransition
    .runActiveOperation(async () => {
      await rehydrateWalletStore()
      const state = useWalletStore.getState()
      if (!state.currentWalletId || !state.currentAccountId) {
        throw new Error('Select an active Zcash account')
      }
      if (state.currentWalletId !== walletId || state.currentAccountId !== accountId) {
        throw new Error('Active account changed. Review this action again.')
      }
      const wallet = state.getWallet(walletId)
      if (!wallet || isZcashHardwareKeySource(wallet.keySource)) {
        throw new Error('Voting requires a software wallet')
      }
      await context.assertActiveBackgroundAccountScope(walletId, accountId)
      if (!wallet.accounts.some(candidate => candidate.id === accountId)) {
        throw new Error('Active Zcash account is unavailable')
      }
      const catalog = await context.accountNetworksCoordinator.readCatalog()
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

      const readyReadCore =
        action === 'discoverRounds' || action === 'roundStatus' || action === 'roundProposals'
          ? backgroundZcashWalletRuntime.getReadyAccountCore(walletId, accountId)
          : null
      const markWorkerStage = () => {
        stage = 'worker'
        console.warn(`[Zcash Voting] Background dispatching action=${action}`)
      }
      const execute = async () => {
        stage = 'wallet-ready'
        console.warn(`[Zcash Voting] Background checking wallet readiness action=${action}`)
        const core = readyReadCore ?? (await context.prepareWalletCoreForTx(walletId, accountId))
        if (request.action !== 'submitDelegation') markWorkerStage()
        switch (request.action) {
          case 'discoverRounds':
            return core.discoverVotingRounds()
          case 'checkEligibility':
            return core.checkVotingEligibility(request.roundId)
          case 'roundStatus':
            return core.getVotingRoundStatus(request.roundId)
          case 'prepareRound':
            return core.prepareVotingRound(request.roundId)
          case 'roundProposals':
            return core.getVotingRoundProposals(request.roundId)
          case 'submitDelegation': {
            stage = 'credential'
            console.warn(`[Zcash Voting] Background checking credential action=${action}`)
            const binding = await credentialSession.getCredentialBinding(walletId)
            markWorkerStage()
            return core.submitVotingDelegation(
              request.roundId,
              {
                credentialGenerationId: binding.credentialGenerationId,
                globalUnlockEpoch: binding.globalUnlockEpoch
              },
              request.progressId
            )
          }
          case 'submitBallot': {
            const proposals = await core.getVotingRoundProposals(request.roundId)
            return core.submitVotingBallot(
              request.roundId,
              validateVotingDecisions(proposals, request.decisions),
              request.progressId
            )
          }
          case 'resumeRound':
            return core.resumeVotingRound(request.roundId, request.progressId)
          case 'clearRound':
            return core.clearVotingRound(request.roundId)
        }
      }
      if (readyReadCore) {
        if (!(await credentialSession.hasUnlockSession())) {
          throw new Error('Wallet locked and no attested credential session is available')
        }
        return execute()
      }
      stage = 'sync-idle'
      console.warn(`[Zcash Voting] Background waiting for sync idle action=${action}`)
      return withTxSyncPause(walletId, execute)
    })
    .then(result => {
      console.warn(
        `[Zcash Voting] Background completed action=${action} elapsedMs=${Math.round(performance.now() - startedAt)}`
      )
      sendResponse({ success: true, result })
    })
    .catch(error => {
      if (__DEBUG_LOGS__) {
        const code =
          getVotingErrorCode(error) ??
          (error instanceof WalletSyncNotIdleError
            ? 'SYNC_BUSY'
            : error instanceof TimeoutError
              ? 'TIMEOUT'
              : 'UNKNOWN')
        console.error(
          `[Zcash Voting] Background failed action=${action} stage=${stage} code=${code} elapsedMs=${Math.round(performance.now() - startedAt)}`
        )
      }
      sendResponse({
        success: false,
        error: error instanceof Error ? error.message : 'Zcash voting request failed'
      })
    })
  return true
}

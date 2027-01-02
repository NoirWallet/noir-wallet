import { getZcashChainId } from '@/core/chains/registry'
import { isZcashHardwareKeySource } from '@/core/wallet/hardware-wallet-data'
import type { ZcashWalletCore } from '@/infrastructure/zcash/wallet-core'
import { TimeoutError } from '@/lib/async-utils'
import { hasExactRuntimeKeys } from '@/lib/runtime-message-security'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { getVotingErrorCode, isVotingProgressId, parseBallotDecisions } from '@/core/zcash/voting'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { accountContextTransition } from '../../account/account-context-transition'
import type { AccountNetworksCoordinator } from '../../account/account-networks'
import { credentialSession } from '../../wallet/credential-session'
import { WalletSyncNotIdleError, withTxSyncPause } from '../../sync/sync-scheduler'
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
      return hasExactRuntimeKeys(message, keys) ? { ...round, action } : null
    case 'submitDelegation':
    case 'submitBallot':
    case 'resumeRound': {
      if (progressId !== undefined) {
        if (!isVotingProgressId(progressId)) return null
        keys.push('progressId')
      }
      if (action === 'submitDelegation') {
        const { retryRejected } = message
        if (retryRejected !== undefined) {
          if (retryRejected !== true) return null
          keys.push('retryRejected')
        }
        return hasExactRuntimeKeys(message, keys)
          ? { ...round, action, progressId, retryRejected }
          : null
      }
      if (action === 'submitBallot') {
        keys.push('decisions')
        if (!hasExactRuntimeKeys(message, keys)) return null
        const decisions = parseBallotDecisions(message.decisions)
        return decisions ? { ...round, action, progressId, decisions } : null
      }
      return hasExactRuntimeKeys(message, keys) ? { ...round, action, progressId } : null
    }
    default:
      return null
  }
}

type VotingRequest = NonNullable<ReturnType<typeof parseVotingRequest>>
type VotingFailureStage = 'account-context' | 'sync-idle' | 'wallet-ready' | 'credential' | 'worker'

async function assertVotingAccount(
  context: VotingMessageContext,
  { walletId, accountId }: VotingRequest
) {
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
  const catalog = await context.accountNetworksCoordinator.readCatalog({
    deriveMissingAddresses: false
  })
  const activeAccount = catalog?.accounts.find(
    candidate => candidate.active && candidate.accountId === accountId
  )
  if (
    !activeAccount ||
    activeAccount.walletId !== walletId ||
    activeAccount.walletSource.kind !== 'software' ||
    !activeAccount.networks.some(network => network.chainId === getZcashChainId(DEFAULT_NETWORK))
  ) {
    throw new Error('The active account does not support Zcash voting')
  }
}

async function runVotingRequest(
  core: ZcashWalletCore,
  request: VotingRequest,
  setStage: (stage: VotingFailureStage) => void
) {
  if (request.action === 'submitDelegation') {
    setStage('credential')
    const { credentialGenerationId, globalUnlockEpoch } =
      await credentialSession.getCredentialBinding(request.walletId)
    setStage('worker')
    return core.voting('voting.submitDelegation', {
      roundId: request.roundId,
      retryRejected: request.retryRejected,
      credentialGenerationId,
      globalUnlockEpoch,
      progressId: request.progressId
    })
  }

  setStage('worker')
  switch (request.action) {
    case 'discoverRounds':
      return core.voting('voting.discoverRounds', {})
    case 'checkEligibility':
      return core.voting('voting.checkEligibility', { roundId: request.roundId })
    case 'roundStatus':
      return core.voting('voting.roundStatus', { roundId: request.roundId })
    case 'prepareRound':
      return core.voting('voting.prepareRound', { roundId: request.roundId })
    case 'roundProposals':
      return core.voting('voting.roundProposals', { roundId: request.roundId })
    case 'submitBallot':
      return core.voting('voting.submitBallot', {
        roundId: request.roundId,
        decisions: request.decisions,
        progressId: request.progressId
      })
    case 'resumeRound':
      return core.voting('voting.resumeRound', {
        roundId: request.roundId,
        progressId: request.progressId
      })
  }
}

export function handleZcashVotingMessage(
  message: Record<string, unknown>,
  sendResponse: (response: unknown) => void,
  context: VotingMessageContext
): true {
  const request = parseVotingRequest(message)
  if (!request) {
    sendResponse({ success: false, error: 'Invalid Zcash voting request' })
    return true
  }

  const { action, walletId, accountId } = request
  const startedAt = __DEBUG_LOGS__ ? performance.now() : null
  let stage: VotingFailureStage = 'account-context'
  const setStage = (next: VotingFailureStage) => {
    stage = next
  }
  const execute = () =>
    accountContextTransition.runActiveOperation(async () => {
      await assertVotingAccount(context, request)
      const publicRead =
        action === 'discoverRounds' || action === 'roundStatus' || action === 'roundProposals'
      const readyCore = publicRead
        ? backgroundZcashWalletRuntime.getReadyAccountCore(walletId, accountId)
        : null
      if (readyCore) {
        if (!(await credentialSession.hasUnlockSession())) {
          throw new Error('Wallet locked and no attested credential session is available')
        }
        return runVotingRequest(readyCore, request, setStage)
      }
      stage = 'sync-idle'
      return withTxSyncPause(walletId, async () => {
        stage = 'wallet-ready'
        const core = await context.prepareWalletCoreForTx(walletId, accountId)
        return runVotingRequest(core, request, setStage)
      })
    })
  void execute().then(
    result => sendResponse({ success: true, result }),
    error => {
      const code =
        getVotingErrorCode(error) ??
        (error instanceof WalletSyncNotIdleError ? 'SYNC_BUSY' : undefined)
      if (startedAt !== null) {
        const diagnosticCode = code ?? (error instanceof TimeoutError ? 'TIMEOUT' : 'UNKNOWN')
        console.error(
          `[Zcash Voting] Background failed action=${action} stage=${stage} code=${diagnosticCode} elapsedMs=${Math.round(performance.now() - startedAt)}`
        )
      }
      sendResponse({
        success: false,
        error: code ?? (error instanceof Error ? error.message : 'Zcash voting request failed')
      })
    }
  )
  return true
}

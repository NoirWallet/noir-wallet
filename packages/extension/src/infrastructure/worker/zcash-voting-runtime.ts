import { loadVotingState, saveVotingState } from '../../lib/indexed-db'
import { parseVotingProgress, validateVotingDecisions } from '../../core/zcash/voting'
import {
  mnemonic_to_seed_fingerprint,
  mnemonic_to_spending_key,
  warmVoteProvingCache,
  WebVotingSession,
  type WebWallet
} from '../../lib/wasm-pkg/zcash_wallet_wasm'
import { isZcashAccountIndex } from '@/core/wallet/account-index'
import type { RPCMethod, RPCRequest, VotingMethod } from '@/core/worker/types'

type VotingWorkerRequest = { [Method in VotingMethod]: RPCRequest<Method> }[VotingMethod]

export type VotingWorkerStage =
  | 'wasm-init'
  | 'wallet-queue'
  | 'credential'
  | 'account-derivation'
  | 'key-derivation'
  | 'session'
  | 'wasm-call'

interface VotingWorkerDependencies {
  wallets: ReadonlyMap<string, { instance: WebWallet; network: string }>
  sessionCredentials: ReadonlyMap<
    string,
    {
      keyDomainId: string
      credentialGenerationId: string
      globalUnlockEpoch: string
      mnemonic: string
    }
  >
  runForWallet: <Result>(walletId: string, operation: () => Promise<Result>) => Promise<Result>
  parallelProofsReady: () => boolean
  warn: ((message: string) => void) | undefined
}

export function isVotingWorkerRequest(
  request: RPCRequest<RPCMethod>
): request is VotingWorkerRequest {
  return request.method.startsWith('voting.')
}

export function createZcashVotingRuntime({
  wallets,
  sessionCredentials,
  runForWallet,
  parallelProofsReady,
  warn
}: VotingWorkerDependencies) {
  const sessions = new Map<string, Map<number, WebVotingSession>>()
  let warmupRequested = false

  function requireWallet(walletId: string) {
    const wallet = wallets.get(walletId)
    if (!wallet) throw new Error(`Wallet not initialized: ${walletId}`)
    return wallet
  }

  async function getSession(walletId: string, accountId: number) {
    const walletSessions = sessions.get(walletId) ?? new Map<number, WebVotingSession>()
    const existing = walletSessions.get(accountId)
    if (existing) return existing

    const { network, instance } = requireWallet(walletId)
    const storageKey = `${network}_${walletId}_${accountId}`
    const persisted = await loadVotingState(storageKey)
    const revisionOffset = BigInt(persisted?.revision ?? '0')
    let previousRevision = persisted?.revision
    const session = new WebVotingSession(
      instance,
      accountId,
      persisted?.bytes ?? null,
      async (bytes, revision) => {
        const nextRevision = revisionOffset + revision
        await saveVotingState(storageKey, bytes, nextRevision, previousRevision)
        previousRevision = nextRevision.toString()
      }
    )
    walletSessions.set(accountId, session)
    sessions.set(walletId, walletSessions)
    return session
  }

  function dispose(walletId?: string) {
    for (const [id, walletSessions] of sessions) {
      if (walletId !== undefined && id !== walletId) continue
      sessions.delete(id)
      for (const session of walletSessions.values()) {
        try {
          session.free()
        } catch {
          warn?.('[Zcash Voting] Could not free voting session')
        }
      }
    }
  }

  async function checkEligibility(session: WebVotingSession, roundId: string) {
    const eligibility = await session.checkEligibility(roundId)
    if (!eligibility.eligible || warmupRequested || !parallelProofsReady()) return eligibility

    const status = await session.roundStatus(roundId).catch(() => null)
    if (
      !warmupRequested &&
      status &&
      ['eligible', 'round_prepared', 'delegation_pending', 'delegation_confirmed'].includes(
        status.phase
      )
    ) {
      warmupRequested = true
      void Promise.resolve()
        .then(() => warmVoteProvingCache())
        .catch(() => warn?.('[Zcash Voting] Proof cache warmup failed'))
    }
    return eligibility
  }

  async function trackSubmission<Result>(
    session: WebVotingSession,
    progressId: string | undefined,
    submit: () => Promise<Result>
  ): Promise<Result> {
    if (!progressId) return submit()
    session.setProgressListener(
      (stage: string, elapsedMs: number, proof: number, total: number) => {
        if (elapsedMs !== -1) return
        const progress = parseVotingProgress({
          type: 'ZCASH_VOTING_PROGRESS',
          progressId,
          stage,
          proof,
          total
        })
        if (progress) self.postMessage(progress)
      }
    )
    try {
      return await submit()
    } finally {
      session.setProgressListener()
    }
  }

  async function submitDelegation(
    request: RPCRequest<'voting.submitDelegation'>['payload'],
    setStage: (stage: VotingWorkerStage) => void
  ) {
    const { walletId, accountId, roundId, credentialGenerationId, globalUnlockEpoch, progressId } =
      request
    setStage('credential')
    const credential = sessionCredentials.get(walletId)
    if (
      !credential ||
      credential.keyDomainId !== walletId ||
      credential.credentialGenerationId !== credentialGenerationId ||
      credential.globalUnlockEpoch !== globalUnlockEpoch
    ) {
      throw new Error('Voting requires the active unlocked wallet credential')
    }

    setStage('account-derivation')
    const { instance, network } = requireWallet(walletId)
    const accountIndex = await instance.get_account_hd_index(accountId)
    if (!isZcashAccountIndex(accountIndex)) {
      throw new Error('Voting account does not have a valid derivation index')
    }

    setStage('session')
    const session = await getSession(walletId, accountId)
    return trackSubmission(session, progressId, () => {
      setStage('key-derivation')
      const seedFingerprint = mnemonic_to_seed_fingerprint(credential.mnemonic, '')
      let spendingKey: ReturnType<typeof mnemonic_to_spending_key>
      try {
        spendingKey = mnemonic_to_spending_key(
          network === 'mainnet' ? 'main' : 'test',
          credential.mnemonic,
          '',
          accountIndex
        )
      } catch (error) {
        seedFingerprint.free()
        throw error
      }
      setStage('wasm-call')
      return session.submitDelegation(
        roundId,
        spendingKey,
        seedFingerprint,
        request.retryRejected === true
      )
    })
  }

  function run(request: VotingWorkerRequest, setStage: (stage: VotingWorkerStage) => void) {
    const { method, payload } = request
    return runForWallet(payload.walletId, async () => {
      if (method === 'voting.submitDelegation') return submitDelegation(payload, setStage)

      setStage('session')
      const session = await getSession(payload.walletId, payload.accountId)
      setStage('wasm-call')
      switch (method) {
        case 'voting.discoverRounds':
          return session.discoverRounds()
        case 'voting.checkEligibility':
          return checkEligibility(session, payload.roundId)
        case 'voting.roundStatus':
          return session.roundStatus(payload.roundId)
        case 'voting.prepareRound':
          return session.prepareRound(payload.roundId)
        case 'voting.roundProposals':
          return session.roundProposals(payload.roundId)
        case 'voting.submitBallot': {
          const proposals = await session.roundProposals(payload.roundId)
          validateVotingDecisions(proposals, payload.decisions)
          return trackSubmission(session, payload.progressId, () =>
            session.submitBallot(payload.roundId, payload.decisions)
          )
        }
        case 'voting.resumeRound':
          return trackSubmission(session, payload.progressId, () =>
            session.resumeRound(payload.roundId)
          )
        default: {
          const unhandled: never = method
          throw new Error(`Unknown voting method: ${unhandled}`)
        }
      }
    })
  }

  return { run, dispose }
}

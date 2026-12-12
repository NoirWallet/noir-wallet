import { test } from 'node:test'
import { expect } from '@playwright/test'
import { validateVotingCheckpoint } from '../../../../src/lib/indexed-db.ts'
import {
  advanceVotingBallot,
  createVotingBallot,
  getVotingRoundControls,
  parseBallotDecisions,
  parseVotingDiscovery,
  parseVotingEligibility,
  validateVotingDecisions,
  votingErrorMessage
} from '../../../../src/lib/voting.ts'

test('voting checkpoints only advance monotonically and equal revisions are idempotent', () => {
  const current = { revision: '8', bytes: new Uint8Array([1, 2]), updatedAt: 1 }
  expect(validateVotingCheckpoint(undefined, new Uint8Array([1]), 0n)).toBe('write')
  expect(validateVotingCheckpoint(current, new Uint8Array([1, 2]), 8n)).toBe('unchanged')
  expect(validateVotingCheckpoint(current, new Uint8Array([3]), 9n)).toBe('write')
  expect(() => validateVotingCheckpoint(current, new Uint8Array([3]), 7n)).toThrow(/stale/i)
  expect(() => validateVotingCheckpoint(current, new Uint8Array([3]), 8n)).toThrow(/conflicting/i)
  expect(() => validateVotingCheckpoint(undefined, new Uint8Array(), -1n)).toThrow(/negative/i)
})

test('one reviewed ballot runs through preparation and share confirmation without resubmitting', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const decisions = [
    { kind: 'choice', proposalId: 4, option: 2 },
    { kind: 'skip', proposalId: 9 }
  ]
  const status = {
    roundId: 'round',
    phase: 'eligible',
    completedBundles: 0,
    totalBundles: 1,
    nextAction: 'prepare_round',
    confirmedVotes: 0,
    totalVotes: 0,
    confirmedHelpers: 0,
    requiredHelpers: 0
  }
  const submissions = []
  const request = async input => {
    if (input.action === 'roundStatus') return { ...status }
    if (input.action === 'prepareRound') {
      status.phase = 'round_prepared'
      return
    }
    if (input.action === 'submitDelegation') {
      status.phase = 'delegation_pending'
      status.nextAction = 'poll_delegation'
    } else if (input.action === 'submitBallot') {
      submissions.push(input.decisions)
      status.phase = 'vote_pending'
      status.nextAction = 'poll_vote'
      status.totalVotes = 1
    } else {
      expect(input.action).toBe('resumeRound')
      expect(input.decisions).toBeUndefined()
      if (status.phase === 'delegation_pending') {
        status.phase = 'delegation_confirmed'
        status.completedBundles = 1
        status.nextAction = 'submit_ballot'
      } else if (status.phase === 'vote_pending') {
        status.phase = 'vote_confirmed'
        status.confirmedVotes = 1
        status.confirmedHelpers = 1
        status.requiredHelpers = 16
        status.nextAction = 'confirm_share'
      } else if (status.phase === 'vote_confirmed' && status.confirmedHelpers === 1) {
        status.confirmedHelpers = 2
      } else {
        status.phase = 'shares_confirmed'
        status.confirmedHelpers = 16
        status.nextAction = 'done'
      }
    }
    return { ...status }
  }
  const observed = []
  const round = { endsAt: '2099-01-01T00:00:00.000Z' }
  const result = advanceVotingBallot({
    roundId: 'round',
    decisions,
    request,
    onProgress: () => {},
    onStatus: status => observed.push(status)
  })
  await new Promise(resolve => setImmediate(resolve))
  expect(observed.at(-1)).toMatchObject({ phase: 'vote_confirmed', confirmedHelpers: 2 })
  const finishing = {
    round,
    status: observed.at(-1),
    eligibility: { eligible: true },
    proposals: [{ proposalId: 4, options: ['Yes', 'No'] }],
    choices: { 4: 0 }
  }
  expect(getVotingRoundControls({ ...finishing, submissionFailed: false })).toMatchObject({
    autoResume: true,
    footerAction: null,
    canChoose: false
  })
  expect(getVotingRoundControls({ ...finishing, submissionFailed: true })).toMatchObject({
    autoResume: false,
    footerAction: { kind: 'resume' },
    canChoose: false
  })
  t.mock.timers.runAll()
  const confirmed = await result
  expect(confirmed).toMatchObject({ phase: 'shares_confirmed', confirmedHelpers: 16 })
  expect(
    getVotingRoundControls({
      ...finishing,
      status: confirmed,
      submissionFailed: false
    })
  ).toMatchObject({ complete: true, autoResume: false, footerAction: null })
  expect(submissions).toEqual([decisions])

  const withoutBallot = {
    ...status,
    phase: 'delegation_confirmed',
    nextAction: 'submit_ballot',
    confirmedVotes: 0,
    totalVotes: 0,
    confirmedHelpers: 0,
    requiredHelpers: 0
  }
  const idle = await advanceVotingBallot({
    roundId: 'round',
    decisions: null,
    request: async ({ action }) => {
      expect(action).toBe('roundStatus')
      return withoutBallot
    },
    onProgress: () => {},
    onStatus: () => {}
  })
  expect(idle).toEqual(withoutBallot)
})

test('a saved ballot resumes after an interruption before the first vote was recorded', async () => {
  const status = {
    roundId: 'round',
    phase: 'delegation_confirmed',
    completedBundles: 1,
    totalBundles: 1,
    nextAction: 'cast_vote',
    confirmedVotes: 0,
    totalVotes: 1,
    confirmedHelpers: 0,
    requiredHelpers: 0
  }
  const result = await advanceVotingBallot({
    roundId: 'round',
    decisions: null,
    request: async ({ action, decisions }) => {
      if (action === 'roundStatus') return { ...status }
      expect(action).toBe('resumeRound')
      expect(decisions).toBeUndefined()
      status.phase = 'shares_confirmed'
      status.nextAction = 'done'
      return { ...status }
    },
    onProgress: () => {},
    onStatus: () => {}
  })
  expect(result.phase).toBe('shares_confirmed')
})

test('leaving the round during share confirmation cancels further voting requests', async () => {
  const controller = new AbortController()
  const status = {
    roundId: 'round',
    phase: 'vote_confirmed',
    completedBundles: 1,
    totalBundles: 1,
    nextAction: 'confirm_share',
    confirmedVotes: 1,
    totalVotes: 1,
    confirmedHelpers: 1,
    requiredHelpers: 16
  }
  const requests = []
  const result = advanceVotingBallot({
    roundId: 'round',
    decisions: null,
    signal: controller.signal,
    request: async ({ action }) => {
      requests.push(action)
      return status
    },
    onProgress: () => {},
    onStatus: () => {}
  })
  await new Promise(resolve => setImmediate(resolve))
  controller.abort()
  await expect(result).rejects.toMatchObject({ name: 'AbortError' })
  expect(requests).toEqual(['roundStatus', 'resumeRound', 'roundStatus'])
})

test('a voting error with unknown submission status directs the user to resume', () => {
  const error = new Error('The submission outcome is not yet known')
  error.name = 'SUBMISSION_UNKNOWN'
  expect(votingErrorMessage(error)).toMatch(/resume the round/i)
  expect(votingErrorMessage(new Error(error.name))).toBe(votingErrorMessage(error))
})

test('ballot validation requires one allowed choice or skip for every proposal', () => {
  const proposals = [
    { proposalId: 4, title: 'First', options: ['Yes', 'No'] },
    { proposalId: 9, title: 'Second', options: ['A', 'B'] }
  ]
  const decisions = [
    { kind: 'choice', proposalId: 4, option: 1 },
    { kind: 'skip', proposalId: 9 }
  ]
  expect(parseBallotDecisions(decisions)).toEqual(decisions)
  expect(parseBallotDecisions([{ kind: 'skip', proposalId: 4, option: 0 }])).toBeNull()
  expect(parseBallotDecisions([{ kind: 'choice', proposalId: 4, option: '1' }])).toBeNull()
  expect(() => validateVotingDecisions(proposals, [{ kind: 'skip', proposalId: 4 }])).toThrow(
    /each proposal/i
  )
  expect(() =>
    validateVotingDecisions(proposals, [
      { kind: 'choice', proposalId: 4, option: 2 },
      { kind: 'skip', proposalId: 9 }
    ])
  ).toThrow(/decision is invalid/i)

  // An unanswered proposal must never silently become a skipped vote at review.
  expect(() => createVotingBallot(proposals, { 4: 1 })).toThrow(/choose an option or skip/i)
  expect(() => createVotingBallot(proposals, { 4: 'skip', 9: 'skip' })).toThrow(/at least one/i)
  expect(createVotingBallot(proposals, { 4: 0, 9: 'skip' })).toEqual([
    { kind: 'choice', proposalId: 4, option: 0 },
    { kind: 'skip', proposalId: 9 }
  ])
})

test('discovery rejects unknown rejection codes from the worker boundary', () => {
  expect(() =>
    parseVotingDiscovery({
      accepted: [],
      rejected: [{ roundId: 'round', code: 'UNKNOWN', message: 'invalid' }],
      configFingerprint: 'fingerprint'
    })
  ).toThrow(/rejection code/i)
})

test('an eligible account can vote when the runtime omits the eligibility reason', () => {
  const result = {
    roundId: 'round',
    eligible: true,
    snapshotVotingValueZats: '12500000',
    minimumRequiredZats: '10000000',
    selectedValueZats: '12500000',
    votingPower: '12500000',
    selectedNoteCount: 1,
    bundleCount: 1,
    trimmedValueZats: '0'
  }

  expect(parseVotingEligibility(result)).toEqual({ ...result, reasonCode: null })
  expect(() => parseVotingEligibility({ ...result, reasonCode: 'UNKNOWN' })).toThrow(
    /eligibility reason/i
  )
  expect(() => parseVotingEligibility({ ...result, eligible: false })).toThrow(
    /eligibility reason/i
  )
})

test('public voting reads reuse only the unlocked active network and account core', async () => {
  const previousLocation = globalThis.location
  const previousChrome = globalThis.chrome
  globalThis.location = {
    href: 'chrome-extension://test/background.html',
    pathname: '/background.html'
  }
  globalThis.chrome = {
    storage: {
      local: {},
      session: {},
      onChanged: { addListener() {} }
    },
    runtime: {}
  }
  try {
    const { BackgroundZcashWalletRuntime } =
      await import('../../../../src/background/zcash-wallet-runtime.ts')
    const account = { derivationIndex: 2 }
    const core = {
      accountId: 7,
      accountIndex: 2,
      hasWasmInitialized: () => true,
      isReady: () => true
    }
    const runtime = Object.create(BackgroundZcashWalletRuntime.prototype)
    runtime.network = 'mainnet'
    runtime.password = null
    runtime.sessionCredentialWalletId = 'wallet-1'
    runtime.activeRestorePromise = null
    runtime.walletCoreLocks = new Map()
    runtime.walletCores = new Map([['wallet-1', core]])
    Object.defineProperty(runtime, 'store', {
      value: {
        currentNetwork: 'mainnet',
        getAccount: (walletId, accountId) =>
          walletId === 'wallet-1' && accountId === 'account-1' ? account : null
      }
    })

    expect(runtime.getReadyAccountCore('wallet-1', 'account-1')).toBe(core)
    expect(runtime.getReadyAccountCore('wallet-2', 'account-1')).toBeNull()
    expect(runtime.getReadyAccountCore('wallet-1', 'account-2')).toBeNull()
    account.networkSelections = { mainnet: ['evm'] }
    expect(runtime.getReadyAccountCore('wallet-1', 'account-1')).toBeNull()
    delete account.networkSelections
    core.accountIndex = 3
    expect(runtime.getReadyAccountCore('wallet-1', 'account-1')).toBeNull()
    core.accountIndex = 2
    runtime.store.currentNetwork = 'testnet'
    expect(runtime.getReadyAccountCore('wallet-1', 'account-1')).toBeNull()
    runtime.store.currentNetwork = 'mainnet'
    runtime.sessionCredentialWalletId = null
    expect(runtime.getReadyAccountCore('wallet-1', 'account-1')).toBeNull()
  } finally {
    globalThis.location = previousLocation
    globalThis.chrome = previousChrome
  }
})

import { test } from 'node:test'
import { expect } from '@playwright/test'
import { validateVotingCheckpoint } from '../../../../src/lib/indexed-db.ts'
import { advanceVotingBallot } from '../../../../src/services/chains/zcash/voting-submission.ts'
import {
  buildVotingBallot,
  getVotingDisplayStatus,
  getVotingErrorCode,
  getVotingRoundControls,
  parseBallotDecisions,
  parseVotingDiscovery,
  parseVotingEligibility,
  parseVotingProgress,
  parseVotingRoundStatus,
  toggleVotingChoice,
  validateVotingDecisions,
  votingErrorKey
} from '../../../../src/core/zcash/voting.ts'

const round = { endsAt: '2099-01-01T00:00:00.000Z' }
const draft = {
  round,
  eligibility: { eligible: true },
  proposals: [{ proposalId: 4, options: ['Yes', 'No'] }],
  choices: { 4: 0 },
  submissionFailed: false
}

function roundStatus(overrides) {
  return {
    roundId: 'round',
    completedBundles: 1,
    totalBundles: 1,
    foregroundComplete: false,
    trackingPending: false,
    confirmedVotes: 0,
    totalVotes: 0,
    confirmedHelpers: 0,
    requiredHelpers: 0,
    ...overrides
  }
}

test('voting checkpoints only advance monotonically and equal revisions are idempotent', () => {
  const current = { revision: '8', bytes: new Uint8Array([1, 2]), updatedAt: 1 }
  expect(validateVotingCheckpoint(undefined, new Uint8Array([1]), 0n)).toBe('write')
  expect(validateVotingCheckpoint(current, new Uint8Array([1, 2]), 8n)).toBe('unchanged')
  expect(validateVotingCheckpoint(current, new Uint8Array([3]), 9n)).toBe('write')
  expect(() => validateVotingCheckpoint(current, new Uint8Array([3]), 7n)).toThrow(/stale/i)
  expect(() => validateVotingCheckpoint(current, new Uint8Array([3]), 8n)).toThrow(/conflicting/i)
  expect(() => validateVotingCheckpoint(undefined, new Uint8Array(), -1n)).toThrow(/negative/i)
})

test('one ballot runs through preparation and share confirmation without resubmitting', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const decisions = [
    { kind: 'choice', proposalId: 4, option: 2 },
    { kind: 'skip', proposalId: 9 }
  ]
  const status = roundStatus({
    phase: 'eligible',
    completedBundles: 0,
    nextAction: 'prepare_round'
  })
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
        status.trackingPending = true
        status.requiredHelpers = 16
        status.nextAction = 'confirm_share'
      } else if (status.phase === 'vote_confirmed' && status.confirmedHelpers === 1) {
        status.confirmedHelpers = 2
      } else {
        status.phase = 'shares_confirmed'
        status.confirmedHelpers = 16
        status.foregroundComplete = true
        status.trackingPending = false
        status.nextAction = 'done'
      }
    }
    return { ...status }
  }
  const observed = []
  const stages = new Set()
  const result = advanceVotingBallot({
    roundId: 'round',
    decisions,
    request,
    onProgress: work => stages.add(work.stage),
    onStatus: status => observed.push(status)
  })
  await new Promise(resolve => setImmediate(resolve))
  expect(observed.at(-1)).toMatchObject({ phase: 'vote_confirmed', confirmedHelpers: 2 })
  const finishing = { ...draft, status: observed.at(-1) }
  expect(getVotingRoundControls(finishing)).toMatchObject({
    autoResume: true,
    canChoose: false
  })
  expect(getVotingRoundControls({ ...finishing, submissionFailed: true })).toMatchObject({
    autoResume: false,
    canChoose: false
  })
  t.mock.timers.tick(15_000)
  const confirmed = await result
  expect(confirmed).toMatchObject({ phase: 'shares_confirmed', confirmedHelpers: 16 })
  expect(getVotingRoundControls({ ...draft, status: confirmed })).toMatchObject({
    complete: true,
    autoResume: false
  })
  expect(submissions).toEqual([decisions])
  expect([...stages]).toEqual(['preparing', 'casting', 'finalizing'])
})

test('a paused draft requires an explicit submit action before broadcasting', async () => {
  const withoutBallot = roundStatus({
    phase: 'delegation_confirmed',
    nextAction: 'submit_ballot'
  })
  const confirmed = roundStatus({
    phase: 'shares_confirmed',
    nextAction: 'done',
    foregroundComplete: true,
    confirmedVotes: 1,
    totalVotes: 1,
    confirmedHelpers: 16,
    requiredHelpers: 16
  })
  const resumed = []
  const resume = {
    roundId: 'round',
    request: async input => {
      if (input.action === 'roundStatus') return resumed.length ? confirmed : withoutBallot
      resumed.push(input)
    },
    onProgress: () => {},
    onStatus: () => {}
  }
  const pending = roundStatus({ phase: 'delegation_pending', nextAction: 'submit_delegation' })
  const registration = { ...draft, choices: {}, status: pending }
  expect(getVotingRoundControls(registration).canCheckDelegation).toBe(false)
  expect(
    getVotingRoundControls({
      ...registration,
      status: { ...pending, nextAction: 'poll_delegation' }
    }).canCheckDelegation
  ).toBe(true)
  await advanceVotingBallot({
    ...resume,
    decisions: null,
    request: async ({ action }) => {
      expect(action).toBe('roundStatus')
      return pending
    }
  })
  const idle = await advanceVotingBallot({ ...resume, decisions: null })
  expect(idle).toEqual(withoutBallot)
  expect(getVotingRoundControls({ ...draft, status: idle, paused: true })).toMatchObject({
    canSubmit: true,
    autoResume: false
  })
  const { decisions } = buildVotingBallot(draft.proposals, draft.choices)
  const continueVote = () => advanceVotingBallot({ ...resume, decisions })
  withoutBallot.nextAction = 'poll_vote'
  const unknown = await continueVote().catch(error => error)
  expect(unknown).toBeInstanceOf(Error)
  expect(votingErrorKey(unknown)).toBe('voting.submissionUnknown')
  expect(votingErrorKey(Object.assign(new Error(), { name: 'SUBMISSION_UNKNOWN' }))).toBe(
    'voting.submissionUnknown'
  )
  expect(resumed).toEqual([])
  withoutBallot.nextAction = 'submit_ballot'
  await expect(continueVote()).resolves.toEqual(confirmed)
  expect(resumed).toEqual([{ action: 'submitBallot', roundId: 'round', decisions }])
})

test('only an explicit retry can dispatch a rejected registration, never a saved or pending vote', async () => {
  const status = roundStatus({
    roundId: 'rejected-round',
    phase: 'round_rejected',
    nextAction: 'delegation_rejected',
    completedBundles: 0
  })
  const attempts = []
  const input = {
    roundId: status.roundId,
    decisions: [{ kind: 'choice', proposalId: 4, option: 0 }],
    request: async request => {
      if (request.action === 'roundStatus') return status
      attempts.push(request)
      throw new Error('VOTING_POWER_ALREADY_USED')
    },
    onProgress: () => {},
    onStatus: () => {}
  }
  const restored = await advanceVotingBallot({ ...input, decisions: null })
  expect(getVotingDisplayStatus(round, restored)).toBe('active')
  expect(getVotingDisplayStatus(round, restored, true)).toBe('powerAlreadyUsed')
  expect(getVotingRoundControls({ ...draft, status: restored })).toMatchObject({
    retryRegistration: true,
    submitted: false,
    autoResume: false,
    canSubmit: true,
    canCheckDelegation: false
  })
  await expect(advanceVotingBallot(input)).rejects.toThrow('SUBMISSION_REJECTED')
  const retry = { ...input, retryRejected: true }
  await expect(advanceVotingBallot({ ...retry, decisions: null })).rejects.toThrow(
    'RECOVERY_CONFLICT'
  )
  expect(attempts).toEqual([])
  await expect(advanceVotingBallot(retry)).rejects.toThrow('VOTING_POWER_ALREADY_USED')
  status.totalVotes = 1
  expect(getVotingRoundControls({ ...draft, status }).canChoose).toBe(false)
  await expect(advanceVotingBallot(retry)).rejects.toThrow('RECOVERY_CONFLICT')
  Object.assign(status, {
    phase: 'delegation_pending',
    nextAction: 'poll_delegation',
    totalVotes: 0
  })
  await expect(advanceVotingBallot(retry)).rejects.toThrow('RECOVERY_CONFLICT')
  expect(attempts).toEqual([
    { action: 'submitDelegation', retryRejected: true, roundId: status.roundId }
  ])
})

test('a stalled submission pauses without releasing the pending ballot or replaying it on recovery', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const status = roundStatus({
    phase: 'delegation_confirmed',
    nextAction: 'submit_ballot'
  })
  const actions = []
  const observed = []
  let report, finish
  const input = {
    roundId: 'round',
    decisions: [{ kind: 'choice', proposalId: 4, option: 0 }],
    request: async ({ action }, notify) => {
      actions.push(action)
      if (action === 'roundStatus') return { ...status }
      if (action === 'resumeRound') {
        status.phase = 'shares_confirmed'
        status.trackingPending = false
        return
      }
      report = stage => {
        const progress = parseVotingProgress({
          type: 'ZCASH_VOTING_PROGRESS',
          progressId: '00000000-0000-0000-0000-000000000000',
          stage,
          proof: 0,
          total: 0
        })
        if (progress) notify(progress)
      }
      await new Promise(resolve => {
        finish = resolve
      })
    },
    onProgress: () => {},
    onStatus: value => observed.push(value)
  }
  const submission = advanceVotingBallot(input)
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(100_000)
  report('deliver-shares')
  t.mock.timers.tick(100_000)
  report('confirm-immediate')
  t.mock.timers.tick(119_999)
  report('confirm-immediate')
  report('checkpoint')
  t.mock.timers.tick(1)
  await expect(submission).rejects.toMatchObject({ name: 'TimeoutError' })
  expect(getVotingRoundControls({ ...draft, status, paused: true }).autoResume).toBe(false)
  await expect(advanceVotingBallot(input)).rejects.toMatchObject({ name: 'TimeoutError' })
  expect(actions).toEqual(['roundStatus', 'submitBallot', 'roundStatus'])

  Object.assign(status, {
    phase: 'vote_confirmed',
    confirmedVotes: 1,
    totalVotes: 1,
    nextAction: 'confirm_share',
    foregroundComplete: true,
    trackingPending: true
  })
  finish()
  await new Promise(resolve => setImmediate(resolve))
  expect(observed.at(-1).totalVotes).toBe(0)
  expect(actions).toHaveLength(3)
  const submitted = await advanceVotingBallot(input)
  expect(getVotingDisplayStatus(round, submitted)).toBe('voted')
  expect(getVotingDisplayStatus(round, { ...submitted, foregroundComplete: false })).toBe('voting')
  expect(getVotingRoundControls({ ...draft, status: submitted })).toMatchObject({
    complete: true,
    tracking: true,
    autoResume: false,
    canChoose: false
  })
  expect(() => parseVotingRoundStatus({ ...submitted, foregroundComplete: 'true' })).toThrow()
  expect(() => parseVotingRoundStatus({ ...submitted, confirmedVotes: 0 })).toThrow()
  expect(() => parseVotingRoundStatus(submitted, 'another-round')).toThrow('RECOVERY_CONFLICT')
  const final = await advanceVotingBallot({ ...input, decisions: null, tracking: true })
  expect(final.phase).toBe('shares_confirmed')
  expect(getVotingRoundControls({ ...draft, status: final }).tracking).toBe(false)
  expect(actions.slice(3)).toEqual(['roundStatus', 'roundStatus', 'resumeRound', 'roundStatus'])
})

test('a saved ballot resumes after an interruption before the first vote was recorded', async () => {
  const status = roundStatus({
    phase: 'delegation_confirmed',
    nextAction: 'cast_vote',
    totalVotes: 1
  })
  const result = await advanceVotingBallot({
    roundId: 'round',
    decisions: null,
    request: async ({ action, decisions }) => {
      if (action === 'roundStatus') return { ...status }
      expect(action).toBe('resumeRound')
      expect(decisions).toBeUndefined()
      status.phase = 'shares_confirmed'
      status.confirmedVotes = 1
      status.foregroundComplete = true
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
  const status = roundStatus({
    phase: 'vote_confirmed',
    nextAction: 'confirm_share',
    confirmedVotes: 1,
    totalVotes: 1,
    confirmedHelpers: 1,
    trackingPending: true,
    requiredHelpers: 16
  })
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
})

test('sparse answers become complete decisions at submission and keep Abstain as a vote', () => {
  const proposals = Array.from({ length: 32 }, (_, index) => ({
    proposalId: index + 1,
    title: `Proposal ${index + 1}`,
    options: ['Accept', 'Abstain']
  }))
  const status = roundStatus({ phase: 'eligible' })
  const choices = toggleVotingChoice(proposals, {}, 17, 1)
  expect(getVotingRoundControls({ ...draft, proposals, status, choices })).toMatchObject({
    answered: 1,
    canSubmit: true
  })
  const submission = buildVotingBallot(proposals, choices)
  const ballot = submission.decisions
  expect(ballot.filter(item => item.kind === 'choice')).toEqual([
    { kind: 'choice', proposalId: 17, option: 1 }
  ])
  expect(ballot.filter(item => item.kind === 'skip')).toHaveLength(31)
  const cleared = toggleVotingChoice(proposals, choices, 17, 1)
  expect(
    getVotingRoundControls({ ...draft, proposals, status, choices: cleared })
  ).toMatchObject({ answered: 0, canSubmit: false })
  expect(() => buildVotingBallot(proposals, cleared)).toThrow(/at least one/i)
  const changed = toggleVotingChoice(proposals, choices, 17, 0)
  expect(buildVotingBallot(proposals, changed).choices[17]).toBe(0)
  expect(submission.choices[17]).toBe(1)
})

test('discovery separates read-only history and filters test rounds before wallet lookups', () => {
  const active = {
    roundId: 'a'.repeat(64),
    name: 'Poll',
    startsAt: '100',
    endsAt: '200',
    proposalCount: 1,
    snapshotHeight: 1
  }
  const hidden = { ...active, roundId: 'b'.repeat(64), name: '[TEST] Poll' }
  const closed = {
    roundId: 'c'.repeat(64),
    name: 'Old poll',
    endsAt: '99',
    proposalCount: 1,
    status: 'closed',
    description: 'Results'
  }
  const display = {
    roundId: active.roundId,
    description: 'Poll details',
    proposalDescriptions: [{ proposalId: 1, description: 'Details' }]
  }
  const input = {
    accepted: [hidden, active],
    history: [closed, { ...closed, name: hidden.name, roundId: 'd'.repeat(64) }],
    display: [display, { ...display, roundId: hidden.roundId }],
    rejected: [],
    configFingerprint: 'fingerprint'
  }
  expect(parseVotingDiscovery(input)).toEqual({
    ...input,
    accepted: [active],
    history: [closed],
    display: [display]
  })
  expect(() =>
    parseVotingDiscovery({ ...input, history: [{ ...closed, status: 'active' }] })
  ).toThrow(/history status/i)
  expect(() =>
    parseVotingDiscovery({ ...input, history: [{ ...closed, roundId: active.roundId }] })
  ).toThrow(/round ID/i)
  expect(() =>
    parseVotingDiscovery({
      ...input,
      display: [{ ...display, proposalDescriptions: [{ proposalId: '1', description: 'bad' }] }]
    })
  ).toThrow(/proposal ID/i)
  expect(() =>
    parseVotingDiscovery({
      ...input,
      rejected: [{ roundId: 'round', code: 'UNKNOWN', message: 'invalid' }]
    })
  ).toThrow(/rejection code/i)
})

test('snapshot diagnoses accept only typed worker codes without leaking the service response', () => {
  for (const code of [
    'SNAPSHOT_FETCH_FAILED',
    'SNAPSHOT_VALIDATION_FAILED',
    'PIR_UNAVAILABLE',
    'PIR_QUERY_FAILED',
    'PIR_SNAPSHOT_MISMATCH'
  ]) {
    const error = new Error(`${code}: private service response`)
    expect(getVotingErrorCode(error)).toBe(code)
    expect(votingErrorKey(error)).not.toBe('voting.failed')
  }
  expect(getVotingErrorCode('unknown: PIR_SNAPSHOT_MISMATCH')).toBeUndefined()
  expect(getVotingErrorCode('constructor')).toBeUndefined()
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
      await import('../../../../src/background/chains/zcash/zcash-wallet-runtime.ts')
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

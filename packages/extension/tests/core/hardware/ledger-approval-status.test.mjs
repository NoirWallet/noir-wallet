import assert from 'node:assert/strict'
import { it } from 'node:test'
import { ledgerApprovalMessages } from '../../../src/i18n/messages/ledger-approval.ts'
import { createTranslator } from '../../../src/i18n/translator.ts'
import {
  classifyLedgerSignFailure,
  initialLedgerAppAutoOpenEpisode,
  initialLedgerApprovalState,
  ledgerApprovalAppName,
  ledgerApprovalChooserRequested,
  ledgerApprovalHandoff,
  ledgerApprovalOpenAppAttempt,
  ledgerApprovalReadFromError,
  ledgerApprovalSignOutcome,
  ledgerApprovalView,
  ledgerConnectSheetCopy,
  reduceLedgerAppAutoOpen,
  reduceLedgerApproval
} from '../../../src/services/hardware/ledger-approval-status.ts'

function view(state, label = 'Confirm') {
  return ledgerApprovalView(state, label)
}

it('opens the connect sheet from the initial Connect Ledger press', () => {
  const state = reduceLedgerApproval(initialLedgerApprovalState(), { type: 'press' })
  assert.equal(view(state).sheet, 'connect')
  assert.equal(view(state).label, 'Connect Ledger')
})

it('opens the connect sheet on the first USB read when permission or the cable is missing', () => {
  for (const status of ['needs-permission', 'disconnected']) {
    const state = reduceLedgerApproval(initialLedgerApprovalState(), {
      type: 'read',
      cause: 'mount',
      read: { status }
    })
    assert.equal(view(state).sheet, 'connect')
    assert.equal(view(state).label, 'Connect Ledger')
    assert.equal(state.phase, 'connect')
    assert.equal(state.read.status, status)
  }
})

it('opens the unlock sheet on the first locked USB read', () => {
  const state = reduceLedgerApproval(initialLedgerApprovalState(), {
    type: 'read',
    cause: 'mount',
    read: { status: 'locked' }
  })
  assert.equal(view(state).sheet, 'locked')
  assert.equal(state.phase, 'locked')
  assert.equal(view(state).label, 'Connect Ledger')
})

it('opens the blocked sheet when the first USB read is the wrong app', () => {
  const state = reduceLedgerApproval(initialLedgerApprovalState(), {
    type: 'read',
    cause: 'mount',
    read: { status: 'wrong-app', expectedApp: 'Ethereum' }
  })
  assert.equal(view(state).sheet, 'blocked')
  assert.equal(view(state).block?.kind, 'wrong-app')
  assert.equal(view(state).block?.expectedApp, 'Ethereum')
})

it('replaces the connect sheet with unlock, and the unlock sheet with connect', () => {
  const connect = reduceLedgerApproval(initialLedgerApprovalState(), {
    type: 'read',
    cause: 'mount',
    read: { status: 'disconnected' }
  })
  const locked = reduceLedgerApproval(connect, {
    type: 'read',
    cause: 'poll',
    read: { status: 'locked' }
  })
  assert.equal(view(locked).sheet, 'locked')
  assert.equal(locked.phase, 'locked')

  const plugged = reduceLedgerApproval(connect, {
    type: 'read',
    cause: 'post-plug',
    read: { status: 'locked' }
  })
  assert.equal(view(plugged).sheet, 'locked')

  const unplugged = reduceLedgerApproval(locked, {
    type: 'read',
    cause: 'poll',
    read: { status: 'disconnected' }
  })
  assert.equal(view(unplugged).sheet, 'connect')
  assert.equal(unplugged.phase, 'connect')
  assert.equal(unplugged.read.status, 'disconnected')

  const permission = reduceLedgerApproval(locked, {
    type: 'read',
    cause: 'post-plug',
    read: { status: 'needs-permission' }
  })
  assert.equal(view(permission).sheet, 'connect')
  assert.equal(permission.read.status, 'needs-permission')
})

it('clears the unlock sheet when a poll reads ready', () => {
  const locked = reduceLedgerApproval(initialLedgerApprovalState(), {
    type: 'read',
    cause: 'mount',
    read: { status: 'locked' }
  })
  const polled = reduceLedgerApproval(locked, {
    type: 'read',
    cause: 'poll',
    read: { status: 'ready' }
  })
  assert.equal(polled.phase, 'ready')
  assert.equal(view(polled, 'Sign authorization').sheet, null)
  assert.equal(view(polled, 'Sign authorization').label, 'Sign authorization')
  assert.equal(view(polled, 'Sign authorization').primary, 'confirm')
  assert.equal(view(polled, 'Sign authorization').loading, false)

  const retried = reduceLedgerApproval(locked, {
    type: 'read',
    cause: 'retry',
    read: { status: 'ready' }
  })
  assert.equal(view(retried, 'Sign message').sheet, null)
  assert.equal(view(retried, 'Sign message').label, 'Sign message')
  assert.equal(view(retried, 'Sign message').loading, false)
})

it('ignores mount, poll, and post-plug reads while signing or rechecking', () => {
  const ready = reduceLedgerApproval(initialLedgerApprovalState(), {
    type: 'read',
    cause: 'mount',
    read: { status: 'ready' }
  })
  const rechecking = reduceLedgerApproval(ready, { type: 'press' })
  assert.equal(rechecking.phase, 'rechecking')
  for (const cause of ['mount', 'poll', 'post-plug']) {
    const next = reduceLedgerApproval(rechecking, {
      type: 'read',
      cause,
      read: { status: 'locked' }
    })
    assert.equal(next.phase, 'rechecking')
    assert.equal(view(next).sheet, null)
  }

  const signing = reduceLedgerApproval(rechecking, {
    type: 'read',
    cause: 'confirm',
    read: { status: 'ready' }
  })
  assert.equal(signing.phase, 'signing')
  for (const cause of ['mount', 'poll', 'post-plug']) {
    const next = reduceLedgerApproval(signing, {
      type: 'read',
      cause,
      read: { status: 'disconnected' }
    })
    assert.equal(next.phase, 'signing')
    assert.equal(view(next).sheet, null)
    assert.equal(view(next).signing, true)
  }
})

it('keeps a sign-outcome sheet when a USB read arrives', () => {
  const ready = reduceLedgerApproval(initialLedgerApprovalState(), {
    type: 'read',
    cause: 'mount',
    read: { status: 'ready' }
  })
  const signing = reduceLedgerApproval(reduceLedgerApproval(ready, { type: 'press' }), {
    type: 'read',
    cause: 'confirm',
    read: { status: 'ready' }
  })
  const blind = reduceLedgerApproval(signing, {
    type: 'sign',
    outcome: { kind: 'blind-signing-off' }
  })
  const blindPolled = reduceLedgerApproval(blind, {
    type: 'read',
    cause: 'poll',
    read: { status: 'ready' }
  })
  assert.equal(blindPolled.phase, 'blind-signing')
  assert.equal(view(blindPolled).sheet, 'blind-signing')

  for (const outcome of [
    { kind: 'account-mismatch' },
    { kind: 'invalid-data' },
    { kind: 'failed', message: 'Ledger signing failed' }
  ]) {
    const blocked = reduceLedgerApproval(signing, { type: 'sign', outcome })
    const polled = reduceLedgerApproval(blocked, {
      type: 'read',
      cause: 'poll',
      read: { status: 'ready' }
    })
    assert.equal(polled.phase, 'blocked')
    assert.equal(view(polled).sheet, 'blocked')
    assert.equal(view(polled).block?.kind, outcome.kind)
  }
})

it('follows a USB read onto a missing app, a busy device, or two devices', () => {
  const connect = reduceLedgerApproval(initialLedgerApprovalState(), {
    type: 'read',
    cause: 'mount',
    read: { status: 'disconnected' }
  })
  const reads = [
    [{ status: 'app-missing', expectedApp: 'Solana' }, 'app-missing'],
    [{ status: 'busy' }, 'busy'],
    [{ status: 'multiple-devices' }, 'multiple-devices'],
    [{ status: 'wrong-app', expectedApp: 'NEAR' }, 'wrong-app']
  ]
  for (const [read, kind] of reads) {
    const mounted = reduceLedgerApproval(initialLedgerApprovalState(), {
      type: 'read',
      cause: 'mount',
      read
    })
    assert.equal(view(mounted).sheet, 'blocked')
    assert.equal(view(mounted).block?.kind, kind)
    const replaced = reduceLedgerApproval(connect, {
      type: 'read',
      cause: 'post-plug',
      read
    })
    assert.equal(view(replaced).sheet, 'blocked')
    assert.equal(view(replaced).block?.kind, kind)
  }
})

it('uses the review label when ready and keeps it while signing', () => {
  let state = reduceLedgerApproval(initialLedgerApprovalState(), {
    type: 'read',
    cause: 'mount',
    read: { status: 'ready' }
  })
  assert.equal(view(state, 'Sign authorization').label, 'Sign authorization')
  assert.equal(view(state, 'Sign authorization').loading, false)
  assert.equal(view(state, 'Sign authorization').sheet, null)

  state = reduceLedgerApproval(state, { type: 'press' })
  state = reduceLedgerApproval(state, {
    type: 'read',
    cause: 'confirm',
    read: { status: 'ready' }
  })
  const signing = view(state, 'Confirm anyway')
  assert.equal(signing.signing, true)
  assert.equal(signing.loading, true)
  assert.equal(signing.label, 'Confirm anyway')
  assert.equal(signing.primary, 'confirm')
})

it('maps a named blind-signing error and a raw Ethereum 6a80 to the matching sheets', () => {
  let state = reduceLedgerApproval(initialLedgerApprovalState(), {
    type: 'read',
    cause: 'mount',
    read: { status: 'ready' }
  })
  state = reduceLedgerApproval(state, { type: 'press' })
  state = reduceLedgerApproval(state, {
    type: 'read',
    cause: 'confirm',
    read: { status: 'ready' }
  })

  const named = new Error(
    'Blind signing is turned off in the Ethereum app. Turn it on in the app settings, then try again.'
  )
  named.name = 'LedgerBlindSigningDisabledError'
  const namedOutcome = ledgerApprovalSignOutcome(named, {
    reviewedPayload: true,
    expectedApp: 'Ethereum'
  })
  assert.equal(namedOutcome.kind, 'blind-signing-off')
  const namedState = reduceLedgerApproval(state, { type: 'sign', outcome: namedOutcome })
  assert.equal(view(namedState).sheet, 'blind-signing')

  const wrapped = new Error('Invalid data (EthAppCommandError/6a80)')
  Object.defineProperty(wrapped, 'cause', {
    value: { _tag: 'EthAppCommandError', errorCode: '6a80', message: 'Invalid data' }
  })
  const rawOutcome = ledgerApprovalSignOutcome(wrapped, {
    reviewedPayload: true,
    expectedApp: 'Ethereum'
  })
  assert.equal(rawOutcome.kind, 'invalid-data')
  const rawState = reduceLedgerApproval(state, { type: 'sign', outcome: rawOutcome })
  assert.equal(view(rawState).sheet, 'blocked')
  assert.equal(view(rawState).block?.kind, 'invalid-data')
  assert.notEqual(view(rawState).block?.kind, 'failed')
})

it('classifies blind signing, invalid data, and a reviewed device rejection', () => {
  let state = reduceLedgerApproval(initialLedgerApprovalState(), {
    type: 'read',
    cause: 'mount',
    read: { status: 'ready' }
  })
  state = reduceLedgerApproval(state, { type: 'press' })
  state = reduceLedgerApproval(state, {
    type: 'read',
    cause: 'confirm',
    read: { status: 'ready' }
  })

  const blind = classifyLedgerSignFailure({
    statusWord: 0x6a80,
    reviewedPayload: false,
    blindSigningBit: 0,
    expectedApp: 'Ethereum'
  })
  assert.equal(blind.kind, 'blind-signing-off')
  const blindState = reduceLedgerApproval(state, { type: 'sign', outcome: blind })
  assert.equal(view(blindState).sheet, 'blind-signing')
  assert.equal(view(blindState).loading, false)

  for (const blindSigningBit of [1, 'failed']) {
    const invalid = classifyLedgerSignFailure({
      statusWord: 0x6a80,
      reviewedPayload: false,
      blindSigningBit,
      expectedApp: 'Ethereum'
    })
    assert.equal(invalid.kind, 'invalid-data')
    const invalidState = reduceLedgerApproval(state, { type: 'sign', outcome: invalid })
    assert.equal(view(invalidState).sheet, 'blocked')
    assert.equal(view(invalidState).block?.kind, 'invalid-data')
    assert.notEqual(view(invalidState).sheet, 'blind-signing')
  }

  const rejected = classifyLedgerSignFailure({
    statusWord: 0x6985,
    reviewedPayload: true,
    expectedApp: 'Ethereum'
  })
  assert.equal(rejected.kind, 'rejected-on-device')
  const restored = reduceLedgerApproval(state, { type: 'sign', outcome: rejected })
  assert.equal(view(restored, 'Confirm').sheet, null)
  assert.equal(view(restored, 'Confirm').label, 'Confirm')
  assert.equal(view(restored, 'Confirm').loading, false)
  assert.equal(view(restored, 'Confirm').signing, false)
})

it('keeps a ready mount read on Confirm', () => {
  const state = reduceLedgerApproval(initialLedgerApprovalState(), {
    type: 'read',
    cause: 'mount',
    read: { status: 'ready' }
  })
  assert.equal(view(state).sheet, null)
  assert.equal(view(state).label, 'Confirm')
  assert.equal(view(state).primary, 'confirm')
})

it('returns connect-sheet message keys', () => {
  assert.deepEqual(ledgerConnectSheetCopy(), {
    title: 'ledgerApproval.connectTitle',
    intro: 'ledgerApproval.connectIntro',
    tips: [
      'ledgerApproval.connectUsb',
      'ledgerApproval.connectRetryCable',
      'ledgerApproval.connectRestart'
    ],
    handoff: 'ledgerApproval.cantConnect'
  })
})

it('requests the browser chooser only while the connect sheet still needs permission', () => {
  assert.equal(ledgerApprovalChooserRequested({ phase: 'connect', needsPermission: true }), true)
  assert.equal(ledgerApprovalChooserRequested({ phase: 'connect', needsPermission: false }), false)
  for (const phase of [
    'idle',
    'post-plug',
    'locked',
    'blind-signing',
    'blocked',
    'ready',
    'rechecking',
    'signing'
  ]) {
    assert.equal(ledgerApprovalChooserRequested({ phase, needsPermission: true }), false)
  }
})

it('hands a reviewed Ledger request to an external approval, a retarget, or a pending start', () => {
  assert.deepEqual(ledgerApprovalHandoff({ approved: false, requestId: null }), {
    kind: 'external'
  })
  assert.deepEqual(ledgerApprovalHandoff({ approved: false, requestId: 'request-1' }), {
    kind: 'external'
  })
  assert.deepEqual(ledgerApprovalHandoff({ approved: true, requestId: 'request-1' }), {
    kind: 'retarget',
    requestId: 'request-1'
  })
  assert.deepEqual(ledgerApprovalHandoff({ approved: true, requestId: null }), { kind: 'pending' })
})

it('keeps the English Ledger approval catalog and translates the other locales', () => {
  const english = {
    connectTitle: 'Connect your Ledger',
    connectIntro: 'To continue, make sure:',
    connectUsb: 'Your Ledger is plugged in with a USB data cable.',
    connectRetryCable: 'Try another USB cable or port.',
    connectRestart: 'Restart the Ledger and try connecting again.',
    cantConnect: "Can't connect your Ledger?",
    continue: 'Continue',
    reject: 'Reject',
    connectLedger: 'Connect Ledger',
    reconnect: 'Reconnect and try again',
    reviewOnDevice: 'Review and confirm on your Ledger',
    signWithLedger: 'Sign with Ledger',
    confirmUsingHardware: 'Confirm using your hardware wallet',
    statusConfirmed: 'Confirmed',
    statusFailed: 'Failed',
    statusWaiting: 'Waiting for signature',
    statusPending: 'Pending',
    openAppAction: 'Open the {app} app',
    openAppRejected: 'The request to open the {app} app was rejected on your Ledger.',
    signingCouldNotStart: 'Ledger signing could not start',
    signingCancelled: 'Ledger signing was cancelled. Review this action again.',
    unlockTitle: 'Unlock your Ledger',
    unlockBody: 'Unlock your Ledger with its PIN, then try again.',
    blindTitle: 'Turn on blind signing',
    blindBody: "The {app} app is open. Turn on blind signing in that app's settings.",
    openAppTitle: 'Open the {app} app',
    openAppBody: 'Open the {app} app on your Ledger.',
    installTitle: 'Install the {app} app',
    installBody: 'The {app} app is not installed. Install it in Ledger Wallet.',
    busyTitle: 'Ledger is busy',
    busyBody: 'Your Ledger is busy with another screen. Close it on the device, then try again.',
    multipleTitle: 'One Ledger at a time',
    multipleBody: 'Leave one Ledger connected, then try again.',
    mismatchTitle: 'Wrong Ledger account',
    mismatchBody: 'This Ledger is not the account being approved.',
    invalidDataTitle: 'Ledger rejected the data',
    invalidDataBody: 'The data was rejected, or the Ethereum app needs an update.',
    failedTitle: 'Ledger signing failed',
    attentionTitle: 'Ledger needs attention',
    attentionBody: 'Open the {app} app on your Ledger.'
  }
  assert.deepEqual(Object.keys(ledgerApprovalMessages).sort(), Object.keys(english).sort())
  const en = createTranslator('en')
  const ko = createTranslator('ko')
  const zh = createTranslator('zh-TW')
  for (const [key, sentence] of Object.entries(english)) {
    const messageKey = `ledgerApproval.${key}`
    assert.deepEqual(ledgerApprovalMessages[key][0], sentence)
    assert.equal(en(messageKey), sentence)
    assert.notEqual(ledgerApprovalMessages[key][1], sentence)
    assert.notEqual(ledgerApprovalMessages[key][2], sentence)
    assert.equal(ko(messageKey), ledgerApprovalMessages[key][1])
    assert.equal(zh(messageKey), ledgerApprovalMessages[key][2])
  }
  const copy = ledgerConnectSheetCopy()
  const tips = copy.tips.map(key => en(key)).join('\n')
  assert.equal(tips.includes('USB'), true)
  assert.equal(/bluetooth/i.test(tips), false)
  for (const locale of [en, ko, zh]) {
    for (const app of ['Ethereum', 'Solana', 'NEAR', 'Bitcoin', 'Bitcoin Test', 'Zcash']) {
      const text = locale('ledgerApproval.openAppBody', { app })
      assert.equal(text.includes(app), true)
      assert.equal(text.includes('{app}'), false)
    }
    assert.equal(locale('ledgerApproval.invalidDataBody').includes('Ethereum'), true)
  }
})

it('names the Zcash Ledger app from a zcash signing schema', () => {
  assert.equal(ledgerApprovalAppName('zcash.transaction.v1', 'mainnet'), 'Zcash')
  assert.equal(ledgerApprovalAppName('zcash.message.v1', 'testnet'), 'Zcash')
  assert.equal(ledgerApprovalAppName('near.transaction.v1', 'mainnet'), 'NEAR')
})

it('opens the busy sheet when a confirm read after press reports a busy device', () => {
  const ready = reduceLedgerApproval(initialLedgerApprovalState(), {
    type: 'read',
    cause: 'mount',
    read: { status: 'ready' }
  })
  const ignored = reduceLedgerApproval(ready, {
    type: 'read',
    cause: 'confirm',
    read: { status: 'busy' }
  })
  assert.equal(ignored.phase, 'ready')
  assert.equal(view(ignored).sheet, null)

  const rechecking = reduceLedgerApproval(ready, { type: 'press' })
  assert.equal(rechecking.phase, 'rechecking')
  const busy = reduceLedgerApproval(rechecking, {
    type: 'read',
    cause: 'confirm',
    read: { status: 'busy' }
  })
  assert.equal(busy.phase, 'blocked')
  assert.equal(view(busy).sheet, 'blocked')
  assert.equal(view(busy).block?.kind, 'busy')
})

it('classifies a NEAR message-only 6985 as a device rejection and 6901 as busy', () => {
  const rejected = ledgerApprovalSignOutcome(
    new Error('Ledger NEAR app rejected the request (0x6985)'),
    { reviewedPayload: false, expectedApp: 'NEAR' }
  )
  assert.equal(rejected.kind, 'rejected-on-device')

  const busy = ledgerApprovalSignOutcome(
    new Error('Ledger NEAR app rejected the request (0x6901)'),
    { reviewedPayload: false, expectedApp: 'NEAR' }
  )
  assert.equal(busy.kind, 'busy')

  const pendingApdu = new Error('An APDU is already pending')
  pendingApdu.name = 'AlreadySendingApduError'
  assert.equal(
    ledgerApprovalSignOutcome(pendingApdu, { reviewedPayload: false, expectedApp: 'NEAR' }).kind,
    'busy'
  )
})

it('keeps a sign-time busy sheet when a later ready poll arrives', () => {
  const ready = reduceLedgerApproval(initialLedgerApprovalState(), {
    type: 'read',
    cause: 'mount',
    read: { status: 'ready' }
  })
  const signing = reduceLedgerApproval(reduceLedgerApproval(ready, { type: 'press' }), {
    type: 'read',
    cause: 'confirm',
    read: { status: 'ready' }
  })
  const blocked = reduceLedgerApproval(signing, {
    type: 'sign',
    outcome: { kind: 'busy' }
  })
  const polled = reduceLedgerApproval(blocked, {
    type: 'read',
    cause: 'poll',
    read: { status: 'ready' }
  })
  assert.equal(polled.phase, 'blocked')
  assert.equal(view(polled).sheet, 'blocked')
  assert.equal(view(polled).block?.kind, 'busy')
})

function wrongAppState(expectedApp) {
  return reduceLedgerApproval(initialLedgerApprovalState(), {
    type: 'read',
    cause: 'mount',
    read: { status: 'wrong-app', expectedApp }
  })
}

function readyState() {
  return reduceLedgerApproval(initialLedgerApprovalState(), {
    type: 'read',
    cause: 'mount',
    read: { status: 'ready' }
  })
}

it('auto-opens the matching Ledger app once when the wrong-app sheet first appears', () => {
  const first = reduceLedgerAppAutoOpen(initialLedgerAppAutoOpenEpisode(), {
    type: 'state',
    state: wrongAppState('Ethereum')
  })
  assert.equal(first.shouldOpen, true)
  assert.equal(first.episode.expectedApp, 'Ethereum')
  assert.equal(first.episode.attempted, false)

  const attempted = reduceLedgerAppAutoOpen(first.episode, { type: 'attempted' })
  assert.equal(attempted.shouldOpen, false)
  assert.equal(attempted.episode.attempted, true)

  const polled = reduceLedgerAppAutoOpen(attempted.episode, {
    type: 'state',
    state: wrongAppState('Ethereum')
  })
  assert.equal(polled.shouldOpen, false)
  assert.equal(polled.episode.attempted, true)
  assert.equal(polled.episode.expectedApp, 'Ethereum')
})

it('auto-opens again after leaving and re-entering the wrong-app sheet', () => {
  let episode = initialLedgerAppAutoOpenEpisode()
  const opened = reduceLedgerAppAutoOpen(episode, {
    type: 'state',
    state: wrongAppState('Solana')
  })
  episode = reduceLedgerAppAutoOpen(opened.episode, { type: 'attempted' }).episode

  const left = reduceLedgerAppAutoOpen(episode, { type: 'state', state: readyState() })
  assert.equal(left.shouldOpen, false)
  assert.deepEqual(left.episode, initialLedgerAppAutoOpenEpisode())

  const reentered = reduceLedgerAppAutoOpen(left.episode, {
    type: 'state',
    state: wrongAppState('Solana')
  })
  assert.equal(reentered.shouldOpen, true)
  assert.equal(reentered.episode.attempted, false)
})

it('lets a USB replug auto-open the wrong app again', () => {
  let episode = reduceLedgerAppAutoOpen(initialLedgerAppAutoOpenEpisode(), {
    type: 'state',
    state: wrongAppState('NEAR')
  }).episode
  episode = reduceLedgerAppAutoOpen(episode, { type: 'attempted' }).episode

  const replugged = reduceLedgerAppAutoOpen(episode, { type: 'usb-replug' })
  assert.equal(replugged.shouldOpen, false)
  assert.equal(replugged.episode.attempted, false)
  assert.equal(replugged.episode.expectedApp, 'NEAR')

  const next = reduceLedgerAppAutoOpen(replugged.episode, {
    type: 'state',
    state: wrongAppState('NEAR')
  })
  assert.equal(next.shouldOpen, true)
})

it('clears the auto-open attempt when the user retries', () => {
  let episode = reduceLedgerAppAutoOpen(initialLedgerAppAutoOpenEpisode(), {
    type: 'state',
    state: wrongAppState('Bitcoin')
  }).episode
  episode = reduceLedgerAppAutoOpen(episode, { type: 'attempted' }).episode

  const retried = reduceLedgerAppAutoOpen(episode, { type: 'retry' })
  assert.equal(retried.shouldOpen, false)
  assert.equal(retried.episode.attempted, false)
  assert.equal(retried.episode.expectedApp, 'Bitcoin')

  const later = reduceLedgerAppAutoOpen(retried.episode, {
    type: 'state',
    state: wrongAppState('Bitcoin')
  })
  assert.equal(later.shouldOpen, true)
})

it('auto-opens again when the expected Ledger app changes', () => {
  let episode = reduceLedgerAppAutoOpen(initialLedgerAppAutoOpenEpisode(), {
    type: 'state',
    state: wrongAppState('Ethereum')
  }).episode
  episode = reduceLedgerAppAutoOpen(episode, { type: 'attempted' }).episode

  const switched = reduceLedgerAppAutoOpen(episode, {
    type: 'state',
    state: wrongAppState('Zcash')
  })
  assert.equal(switched.shouldOpen, true)
  assert.equal(switched.episode.expectedApp, 'Zcash')
  assert.equal(switched.episode.attempted, false)
})

it('maps a refused Ledger app open to the wrong-app sheet and keeps a transport loss disconnected', () => {
  assert.deepEqual(
    ledgerApprovalReadFromError({ _tag: 'ActionRefusedError', errorCode: '5501' }, 'Ethereum'),
    { status: 'wrong-app', expectedApp: 'Ethereum' }
  )
  assert.deepEqual(ledgerApprovalReadFromError({ errorCode: 5501 }, 'Solana'), {
    status: 'wrong-app',
    expectedApp: 'Solana'
  })
  const refused = new Error('Action refused on device')
  refused.name = 'ActionRefusedError'
  assert.deepEqual(ledgerApprovalReadFromError(refused, 'NEAR'), {
    status: 'wrong-app',
    expectedApp: 'NEAR'
  })
  assert.deepEqual(
    ledgerApprovalReadFromError({ _tag: 'OpenAppCommandError', errorCode: '6807' }, 'Zcash'),
    { status: 'app-missing', expectedApp: 'Zcash' }
  )
  assert.deepEqual(ledgerApprovalReadFromError({ name: 'NetworkError' }, 'Ethereum'), {
    status: 'disconnected'
  })
  assert.deepEqual(
    ledgerApprovalReadFromError(new Error('The device disconnected'), 'Ethereum'),
    { status: 'disconnected' }
  )
})

it('maps a DMK DeviceLockedError to the unlock sheet for reads and signing', () => {
  const locked = {
    _tag: 'DeviceLockedError',
    originalError: new Error('Device locked.')
  }
  const wrapped = new Error('Device locked. (DeviceLockedError)')
  Object.defineProperty(wrapped, 'cause', { value: locked })

  assert.deepEqual(ledgerApprovalReadFromError(wrapped, 'Ethereum'), { status: 'locked' })
  assert.deepEqual(ledgerApprovalReadFromError(new Error('Device locked.'), 'Solana'), {
    status: 'locked'
  })
  assert.deepEqual(
    ledgerApprovalReadFromError(
      { _tag: 'DeviceLockedError', errorCode: '5515', message: 'Device is locked.' },
      'NEAR'
    ),
    { status: 'locked' }
  )
  assert.equal(
    ledgerApprovalSignOutcome(wrapped, { reviewedPayload: false, expectedApp: 'Ethereum' }).kind,
    'locked'
  )
})

it('switches the open-app sheet to unlock when a later read reports a locked device', () => {
  const wrongApp = reduceLedgerApproval(initialLedgerApprovalState(), {
    type: 'read',
    cause: 'mount',
    read: { status: 'wrong-app', expectedApp: 'Ethereum' }
  })
  const locked = reduceLedgerApproval(wrongApp, {
    type: 'read',
    cause: 'retry',
    read: { status: 'locked' }
  })
  assert.equal(locked.phase, 'locked')
  assert.equal(view(locked).sheet, 'locked')
})

it('marks an open-app refusal without treating a later wrong-app probe as a refusal', () => {
  const refused = new Error('Action refused on device. (ActionRefusedError/5501)')
  Object.defineProperty(refused, 'cause', {
    value: { _tag: 'ActionRefusedError', errorCode: '5501' }
  })
  assert.deepEqual(ledgerApprovalOpenAppAttempt(refused, 'Ethereum'), {
    read: { status: 'wrong-app', expectedApp: 'Ethereum' },
    refused: true
  })

  const locked = new Error('Device locked. (DeviceLockedError)')
  Object.defineProperty(locked, 'cause', {
    value: { _tag: 'DeviceLockedError', originalError: new Error('Device locked.') }
  })
  assert.deepEqual(ledgerApprovalOpenAppAttempt(locked, 'Ethereum'), {
    read: { status: 'locked' },
    refused: false
  })
})

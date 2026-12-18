import assert from 'node:assert/strict'
import { it } from 'node:test'
import { ledgerApprovalMessages } from '../../../src/i18n/messages/ledger-approval.ts'
import { createTranslator } from '../../../src/i18n/translator.ts'
import {
  classifyLedgerSignFailure,
  initialLedgerApprovalState,
  ledgerApprovalChooserRequested,
  ledgerApprovalHandoff,
  ledgerApprovalView,
  ledgerConnectSheetCopy,
  reduceLedgerApproval
} from '../../../src/popup/services/ledger-approval-status.ts'

const calldata = { schema: 'evm.transaction.v1', fields: { data: '0xa9059cbb000000000000' } }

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
  const signing = reduceLedgerApproval(
    reduceLedgerApproval(ready, { type: 'press' }),
    { type: 'read', cause: 'confirm', read: { status: 'ready' } }
  )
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
    expectedApp: 'Ethereum',
    summary: calldata
  })
  assert.equal(blind.kind, 'blind-signing-off')
  const blindState = reduceLedgerApproval(state, { type: 'sign', outcome: blind, summary: calldata })
  assert.equal(view(blindState).sheet, 'blind-signing')
  assert.equal(view(blindState).loading, false)

  for (const blindSigningBit of [1, 'failed']) {
    const invalid = classifyLedgerSignFailure({
      statusWord: 0x6a80,
      reviewedPayload: false,
      blindSigningBit,
      expectedApp: 'Ethereum',
      summary: calldata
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
    expectedApp: 'Ethereum',
    summary: calldata
  })
  assert.equal(rejected.kind, 'rejected-on-device')
  const restored = reduceLedgerApproval(state, { type: 'sign', outcome: rejected, summary: calldata })
  assert.equal(view(restored, 'Confirm').sheet, null)
  assert.equal(view(restored, 'Confirm').label, 'Confirm')
  assert.equal(view(restored, 'Confirm').loading, false)
  assert.equal(view(restored, 'Confirm').signing, false)
})

it('does not select a sheet from calldata on a signing summary', () => {
  const state = reduceLedgerApproval(initialLedgerApprovalState(), {
    type: 'read',
    cause: 'mount',
    read: { status: 'ready' },
    summary: calldata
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
    openAppAction: 'Open the {app} app',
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
    busyBody: 'Quit Ledger Wallet on this computer, then try again.',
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
    for (const app of ['Ethereum', 'Solana', 'NEAR', 'Bitcoin', 'Bitcoin Test']) {
      const text = locale('ledgerApproval.openAppBody', { app })
      assert.equal(text.includes(app), true)
      assert.equal(text.includes('{app}'), false)
    }
    assert.equal(locale('ledgerApproval.invalidDataBody').includes('Ethereum'), true)
  }
})

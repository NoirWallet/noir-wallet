import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { NearKeyUnsupportedHint } from '@/popup/components/near/NearKeyUnsupportedHint'
import { NearKeyOpProgress } from '@/popup/components/near/access-keys/NearKeyOpProgress'
import { NearAddKeyConfirmForm } from '@/popup/pages/near/access-keys/near-add-key-confirm-form'
import { submitNearAccessKeySetPrimary } from '@/popup/pages/near/access-keys/access-key-client'
import type { ParsedNearAccessKeyList } from '@/popup/pages/near/access-keys/access-key-client'
import {
  nearAccessKeyAddAllowed,
  nearAccessKeysScreen,
  watchNearAccessKeySecrets,
  type NearAccessKeyCardModel
} from '@/popup/pages/near/access-keys/access-key-screen'
import { ExportKeySecret } from '@/popup/pages/near/access-keys/export-key-secret'
import { NearAccessKeysScreen } from '@/popup/pages/near/access-keys/near-access-keys-screen'
import {
  RevokeConfirmBody,
  SetPrimaryDialogBody
} from '@/popup/pages/near/access-keys/near-access-key-dialogs'

const ledgerKey = 'ed25519:4fA2example9k'
const exportSecret = 'ed25519:export-fixture-secret'

function markup(node: ReactElement): string {
  return renderToStaticMarkup(node)
}

function list(overrides: Partial<ParsedNearAccessKeyList> = {}): ParsedNearAccessKeyList {
  return {
    views: [
      {
        scheme: 'ed25519',
        publicKey: ledgerKey,
        permission: 'full-access',
        presence: 'on-chain',
        primary: true,
        signer: { kind: 'derived', origin: null },
        nearAccountId: 'alice.near',
        addedAt: null,
        actions: ['set-primary', 'export', 'revoke'],
        revoke: { allowed: true }
      }
    ],
    securityStatus: 'classical',
    addOptions: { available: false, reason: 'hardware' },
    balanceCoversAdd: true,
    accountOnChain: true,
    otherWalletPrimaryPublicKeys: [],
    ...overrides
  }
}

test('a Ledger access-key page can add a key but cannot reveal secrets', () => {
  const screen = nearAccessKeysScreen({
    list: list({
      addOptions: {
        available: true,
        options: [{ scheme: 'ml-dsa-65', source: 'wallet-seed', seedUsedElsewhere: false }]
      }
    }),
    displayName: 'Alice',
    keySource: 'ledger'
  })
  const html = markup(
    createElement(NearAccessKeysScreen, {
      screen,
      labels: { [ledgerKey]: 'Key #1' },
      onRevealPrivateKey: () => undefined,
      onRevealPhrase: () => undefined,
      onRevoke: () => undefined,
      onSetPrimary: () => undefined,
      onImport: () => undefined,
      onAdd: () => undefined
    })
  )
  assert.equal(html.includes('This hardware wallet cannot add a quantum-resistant key yet'), false)
  assert.match(html, /Add New Access Key/)
  assert.match(html, /NEAR now supports ML-DSA-65/)
  assert.match(html, /Key #1/)
  assert.equal(html.includes('Add Known Access Key'), false)
  assert.equal(html.includes('Import key'), false)
  assert.equal(html.includes('alice.near'), false)
  assert.equal(html.includes('Private Key'), false)
  assert.equal(html.includes('Secret Phrase'), false)
  assert.equal(html.includes('Set as primary'), false)
  assert.equal(html.split('border-warning').length - 1, 1)
  assert.ok(html.indexOf('border-warning') < html.indexOf(ledgerKey))
})

test('a stored key number stays on its public key when another key becomes primary', () => {
  const original = 'ed25519:originalkey'
  const promoted = 'ed25519:promotedkey'
  const screen = nearAccessKeysScreen({
    list: list({
      views: [
        view({ publicKey: original, primary: false, addedAt: null }),
        view({
          publicKey: promoted,
          primary: true,
          addedAt: 10,
          revoke: { allowed: false, reason: 'primary' }
        })
      ]
    }),
    displayName: 'Alice',
    keySource: 'software'
  })
  assert.equal(screen.fullAccess[0]?.publicKey, promoted)
  const html = markup(
    createElement(NearAccessKeysScreen, {
      screen,
      labels: { [original]: 'Key #1', [promoted]: 'Key #2' },
      onRevealPrivateKey: () => undefined,
      onRevealPhrase: () => undefined,
      onRevoke: () => undefined,
      onSetPrimary: () => undefined,
      onImport: () => undefined,
      onAdd: () => undefined
    })
  )
  assert.ok(html.indexOf('Key #2') < html.indexOf(promoted))
  assert.ok(html.indexOf(promoted) < html.indexOf('Key #1'))
  assert.ok(html.indexOf('Key #1') < html.indexOf(original))
})

test('a function-call key stays off the private key management screen', () => {
  const fullAccessKey = 'ed25519:fullaccess1'
  const functionCallKey = 'ed25519:functioncall'
  const screen = nearAccessKeysScreen({
    list: list({
      views: [
        view({ publicKey: fullAccessKey, primary: true }),
        view({
          publicKey: functionCallKey,
          permission: 'function-call',
          presence: 'not-on-device',
          actions: [],
          revoke: { allowed: false, reason: 'function-call' }
        })
      ]
    }),
    displayName: 'Alice',
    keySource: 'software'
  })
  assert.deepEqual(
    screen.fullAccess.map(card => card.publicKey),
    [fullAccessKey]
  )
  assert.equal('appKeys' in screen, false)
  const html = accessKeyScreenMarkup(screen)
  assert.equal(html.includes('App keys'), false)
  assert.equal(html.includes(functionCallKey), false)
  assert.equal(html.includes(fullAccessKey), true)
})

test('an access key card does not invent Key #n from its list position', () => {
  const screen = nearAccessKeysScreen({
    list: list({
      views: [
        view({ publicKey: 'ed25519:firstkey1', primary: true }),
        view({ publicKey: 'ed25519:secondkey', primary: false, addedAt: 20 })
      ]
    }),
    displayName: 'Alice',
    keySource: 'software'
  })
  const html = markup(
    createElement(NearAccessKeysScreen, {
      screen,
      onRevealPrivateKey: () => undefined,
      onRevealPhrase: () => undefined,
      onRevoke: () => undefined,
      onSetPrimary: () => undefined,
      onImport: () => undefined,
      onAdd: () => undefined
    })
  )
  assert.equal(html.includes('Key #1'), false)
  assert.equal(html.includes('Key #2'), false)
})

test('the unsupported-key hint links to access keys', () => {
  const html = markup(
    createElement(
      MemoryRouter,
      null,
      createElement(NearKeyUnsupportedHint, { walletId: 'wallet-1', accountId: 'account-1' })
    )
  )
  assert.match(html, /Set an Ed25519 key as primary to use Shield/)
  assert.match(html, /Add key/)
  assert.equal(html.includes('Switch key'), false)
  assert.equal(
    html.includes(
      'data-near-access-keys-path="/near-access-keys?walletId=wallet-1&amp;accountId=account-1"'
    ),
    true
  )
  assert.equal(html.includes('/near-access-keys/add'), false)
  assert.equal(html.includes('sheet=add'), false)
  assert.equal(html.indexOf('Shield') < html.indexOf('Add key'), true)

  const switched = markup(
    createElement(
      MemoryRouter,
      null,
      createElement(NearKeyUnsupportedHint, {
        walletId: 'wallet-1',
        accountId: 'account-1',
        hasEd25519Key: true
      })
    )
  )
  assert.match(switched, /Set the Ed25519 key as primary to use Shield/)
  assert.match(switched, /Switch key/)
  assert.equal(switched.includes('Add key'), false)
  assert.equal(
    switched.includes(
      'data-near-access-keys-path="/near-access-keys?walletId=wallet-1&amp;accountId=account-1"'
    ),
    true
  )
  assert.equal(switched.includes('/near-access-keys/add'), false)
  assert.equal(switched.includes('sheet=add'), false)
  assert.equal(switched.indexOf('Shield') < switched.indexOf('Switch key'), true)

  const missing = markup(createElement(MemoryRouter, null, createElement(NearKeyUnsupportedHint)))
  assert.match(missing, /Set an Ed25519 key as primary to use Shield/)
  assert.equal(missing.includes('Add key'), false)
  assert.equal(missing.includes('Switch key'), false)
  assert.equal(missing.includes('data-near-access-keys-path'), false)

  const missingSwitch = markup(
    createElement(
      MemoryRouter,
      null,
      createElement(NearKeyUnsupportedHint, { hasEd25519Key: true })
    )
  )
  assert.match(missingSwitch, /Set the Ed25519 key as primary to use Shield/)
  assert.equal(missingSwitch.includes('Add key'), false)
  assert.equal(missingSwitch.includes('Switch key'), false)
  assert.equal(missingSwitch.includes('data-near-access-keys-path'), false)
})

test('add is allowed only when an on-chain full-access key can sign', () => {
  assert.equal(
    nearAccessKeyAddAllowed([
      { permission: 'full-access', presence: 'on-chain', actions: ['set-primary', 'revoke'] }
    ]),
    false
  )
  assert.equal(
    nearAccessKeyAddAllowed([
      { permission: 'full-access', presence: 'not-added', actions: ['export'] }
    ]),
    false
  )
  assert.equal(
    nearAccessKeyAddAllowed([
      { permission: 'full-access', presence: 'on-chain', actions: ['export'] }
    ]),
    true
  )
})

test('setting a not-added key as primary polls the operation', async () => {
  const messages: unknown[] = []
  const phases: string[] = []
  let polls = 0
  const result = await submitNearAccessKeySetPrimary({
    scope: { walletId: 'wallet-1', accountId: 'account-1' },
    publicKey: 'ed25519:not-added-key',
    password: 'wallet-password',
    send: async message => {
      messages.push(message)
      if (message.type === 'NEAR_ACCESS_KEY_SET_PRIMARY') return { result: { opId: 'op:1' } }
      polls += 1
      return {
        result: { opId: 'op:1', status: polls === 1 ? 'pending' : 'confirmed' }
      }
    },
    onPhase: phase => phases.push(phase),
    wait: async () => undefined
  })
  assert.equal(result.ok, true)
  assert.deepEqual(phases, ['adding', 'confirming'])
  assert.deepEqual(
    messages.map(message => (isRecord(message) ? message.type : null)),
    ['NEAR_ACCESS_KEY_SET_PRIMARY', 'NEAR_ACCESS_KEY_OP_STATUS', 'NEAR_ACCESS_KEY_OP_STATUS']
  )
  assert.equal(
    messages.some(message => hasKey(message, 'chainId')),
    false
  )
  assert.equal(
    JSON.stringify(messages.map(message => (isRecord(message) ? message.type : null))).includes(
      'accountsChanged'
    ),
    false
  )

  const adding = markup(createElement(NearKeyOpProgress, { phase: 'adding' }))
  const confirming = markup(createElement(NearKeyOpProgress, { phase: 'confirming' }))
  assert.match(adding, /Adding key/)
  assert.match(confirming, /Confirming on NEAR/)

  const blocked = nearAccessKeysScreen({
    list: list({
      views: [
        {
          scheme: 'ed25519',
          publicKey: 'ed25519:not-added-key',
          permission: 'full-access',
          presence: 'not-added',
          primary: false,
          signer: { kind: 'derived', origin: null },
          nearAccountId: null,
          addedAt: null,
          actions: ['set-primary', 'export'],
          revoke: { allowed: false, reason: 'not-on-chain' }
        }
      ],
      addOptions: {
        available: true,
        options: [{ scheme: 'ml-dsa-65', source: 'new-mnemonic', seedUsedElsewhere: false }]
      },
      balanceCoversAdd: false,
      securityStatus: 'classical'
    }),
    displayName: 'Alice',
    keySource: 'software'
  })
  const card = blocked.fullAccess[0]
  if (!card) throw new Error('Expected the not-added key')
  assert.equal(card.actions.find(action => action.id === 'set-primary')?.disabled, false)
  assert.equal(card.setPrimaryDisabled, false)
  assert.equal(card.badge, 'not-added')
  const blockedHtml = markup(
    createElement(NearAccessKeysScreen, {
      screen: blocked,
      onRevealPrivateKey: () => undefined,
      onRevealPhrase: () => undefined,
      onRevoke: () => undefined,
      onSetPrimary: () => undefined,
      onImport: () => undefined,
      onAdd: () => undefined
    })
  )
  assert.equal(blockedHtml.includes('Add NEAR to this account to add a key'), false)
  assert.equal(blockedHtml.includes('Not added'), true)
  assert.equal(blockedHtml.includes('Set as Primary Key'), true)
  assert.equal(blockedHtml.includes('Network fee'), false)
  assert.equal(blockedHtml.includes('0.0008'), false)
  const dialog = markup(
    createElement(SetPrimaryDialogBody, {
      card,
      phase: 'adding',
      password: '',
      errorKey: null,
      busy: true,
      onPassword: () => undefined,
      onCancel: () => undefined,
      onConfirm: () => undefined
    })
  )
  assert.match(dialog, /Adding key/)
  const form = markup(
    createElement(SetPrimaryDialogBody, {
      card,
      phase: 'form',
      password: '',
      errorKey: null,
      busy: false,
      onPassword: () => undefined,
      onCancel: () => undefined,
      onConfirm: () => undefined
    })
  )
  assert.equal(form.includes('Network fee'), false)
  assert.equal(form.includes('0.0008'), false)
  assert.match(form, /The security status will change to Quantum ready/)

  const confirmForm = markup(
    createElement(NearAddKeyConfirmForm, {
      password: 'wallet-password',
      busy: true,
      errorKey: null,
      onPassword: () => undefined,
      onSubmit: () => undefined
    })
  )
  assert.match(confirmForm, /Enter password/)
  assert.match(confirmForm, /Wallet password/)
  assert.match(confirmForm, /Confirming on NEAR/)
  assert.match(confirmForm, /disabled=""/)
  assert.match(confirmForm, /value="wallet-password"/)
  assert.equal(confirmForm.includes('Network fee'), false)
  assert.equal(confirmForm.includes('Storage deposit'), false)
  assert.equal(confirmForm.includes('Key added'), false)
})

test('on-device keys show secrets and later keys stay after the primary', () => {
  const screen = nearAccessKeysScreen({
    list: list({
      views: [
        view({
          publicKey: 'ed25519:laterkey1',
          addedAt: 200
        }),
        view({
          publicKey: 'ed25519:absentkey',
          presence: 'not-on-device',
          signer: null,
          actions: ['revoke'],
          addedAt: null
        }),
        view({
          publicKey: 'ed25519:primary11',
          primary: true,
          addedAt: 300,
          revoke: { allowed: false, reason: 'primary' }
        }),
        view({
          publicKey: 'ed25519:earlykey1',
          addedAt: 50
        }),
        view({
          scheme: 'ml-dsa-65',
          publicKey: 'ml-dsa-65-hash:abc12345',
          presence: 'not-on-device',
          signer: null,
          actions: [],
          addedAt: null,
          revoke: { allowed: false, reason: 'hash-only' }
        })
      ],
      securityStatus: 'post-quantum-protected',
      addOptions: {
        available: true,
        options: [{ scheme: 'ml-dsa-65', source: 'new-mnemonic', seedUsedElsewhere: false }]
      }
    }),
    displayName: 'Alice',
    keySource: 'software'
  })
  assert.deepEqual(
    screen.fullAccess.map(card => card.publicKey),
    [
      'ed25519:primary11',
      'ed25519:earlykey1',
      'ed25519:laterkey1',
      'ed25519:absentkey',
      'ml-dsa-65-hash:abc12345'
    ]
  )
  const primary = screen.fullAccess[0]
  const early = screen.fullAccess[1]
  const absent = screen.fullAccess[3]
  const hashOnly = screen.fullAccess[4]
  if (!primary || !early || !absent || !hashOnly) throw new Error('Expected five keys')
  assert.equal(primary.revealPrivateKey, true)
  assert.equal(primary.revealPhrase, true)
  assert.equal(primary.showSetPrimary, false)
  assert.equal(primary.showRevoke, false)
  assert.equal(early.showSetPrimary, true)
  assert.equal(absent.revealPrivateKey, false)
  assert.equal(absent.revealPhrase, false)
  assert.equal(absent.showRevoke, true)
  assert.equal(hashOnly.showRevoke, false)
  assert.equal(hashOnly.showSetPrimary, false)

  const html = markup(
    createElement(NearAccessKeysScreen, {
      screen,
      onRevealPrivateKey: () => undefined,
      onRevealPhrase: () => undefined,
      onRevoke: () => undefined,
      onSetPrimary: () => undefined,
      onImport: () => undefined,
      onAdd: () => undefined
    })
  )
  assert.ok(html.indexOf('Add New Access Key') < html.indexOf('Add Known Access Key'))
  assert.ok(html.indexOf('ed25519:primary11') < html.indexOf('ed25519:earlykey1'))
  assert.ok(html.indexOf('ed25519:earlykey1') < html.indexOf('ed25519:laterkey1'))
  assert.ok(html.indexOf('ed25519:laterkey1') < html.indexOf('ed25519:absentkey'))
  assert.match(html, />Private Key</)
  assert.match(html, />Seed Phrase</)
  assert.match(html, /aria-label="Revoke"/)
  assert.match(html, />Primary Key</)
  assert.match(html, />Set as Primary Key</)
  assert.match(html, /not yet known to Noir/)
  assert.equal(html.includes('This key cannot be revoked without its full public key'), false)
  assert.equal(html.includes('Set another key as primary before revoking this one'), false)
  assert.equal(html.includes('Classical'), false)
  assert.equal(html.includes('Quantum ready'), false)
  assert.equal(html.includes('Post-quantum protected'), false)
  assert.equal(html.includes('Network fee'), false)

  const privateKeyWallet = nearAccessKeysScreen({
    list: list({
      views: [view({ publicKey: 'ed25519:accountkey' })],
      addOptions: {
        available: true,
        options: [{ scheme: 'ml-dsa-65', source: 'new-mnemonic', seedUsedElsewhere: false }]
      }
    }),
    displayName: 'Alice',
    keySource: 'private-key'
  })
  assert.equal(privateKeyWallet.fullAccess[0]?.revealPrivateKey, true)
  assert.equal(privateKeyWallet.fullAccess[0]?.revealPhrase, false)
})

test('hiding the export page clears the private key', () => {
  let revealed = exportSecret
  const page = new EventTarget()
  const stop = watchNearAccessKeySecrets({
    network: 'mainnet',
    pageTarget: page,
    storage: {
      addListener() {
        return undefined
      },
      removeListener() {
        return undefined
      }
    },
    onClear: () => {
      revealed = ''
    }
  })
  const shown = markup(
    createElement(ExportKeySecret, {
      privateKey: revealed,
      publicKey: 'ed25519:4fA2example9k',
      visible: true,
      onVisibleChange: () => undefined,
      onCopy: () => undefined
    })
  )
  assert.equal(shown.includes(exportSecret), true)
  page.dispatchEvent(new Event('pagehide'))
  const hidden = markup(
    createElement(ExportKeySecret, {
      privateKey: revealed,
      publicKey: 'ed25519:4fA2example9k',
      visible: false,
      onVisibleChange: () => undefined,
      onCopy: () => undefined
    })
  )
  assert.equal(hidden.includes(exportSecret), false)
  stop()
})

const PHRASE_ACK =
  'I understand that removing this key means its recovery phrase can no longer be used to import this account.'
const SIBLING_ACK =
  'I understand that removing this key revokes only this key. Its recovery phrase can still import this account through the other key.'
const PRIVATE_KEY_ACK =
  'I understand that removing this key means this private key can no longer be used to import this account.'

test('the primary key is highlighted and stays above later keys', () => {
  const phrase = 'ed25519:walletphrase'
  const attached = 'ed25519:attachedgen'
  const later = 'ed25519:laterplain1'
  const absent = 'ed25519:absentkey01'
  const views = (phrasePrimary: boolean): ParsedNearAccessKeyList['views'] => [
    view({ publicKey: later, addedAt: 200 }),
    view({
      publicKey: absent,
      presence: 'not-on-device',
      signer: null,
      actions: ['revoke'],
      addedAt: null
    }),
    view({
      publicKey: attached,
      signer: { kind: 'attached', origin: 'generated' },
      addedAt: 40,
      primary: !phrasePrimary
    }),
    view({
      publicKey: phrase,
      hasRecoveryPhrase: true,
      addedAt: 300,
      primary: phrasePrimary
    })
  ]
  const phrasePrimary = nearAccessKeysScreen({
    list: list({ views: views(true) }),
    displayName: 'Alice',
    keySource: 'software'
  })
  const attachedPrimary = nearAccessKeysScreen({
    list: list({ views: views(false) }),
    displayName: 'Alice',
    keySource: 'software'
  })
  assert.deepEqual(
    phrasePrimary.fullAccess.map(card => card.publicKey),
    [phrase, attached, later, absent]
  )
  assert.deepEqual(
    attachedPrimary.fullAccess.map(card => card.publicKey),
    [attached, later, phrase, absent]
  )
  for (const screen of [phrasePrimary, attachedPrimary]) {
    const walletKey = screen.fullAccess.find(card => card.publicKey === phrase)
    if (!walletKey) throw new Error('Expected the wallet phrase key')
    assert.equal(walletKey.recovery?.pinned, true)
  }
  const phraseHtml = accessKeyScreenMarkup(phrasePrimary)
  assertHighlightedKey(phraseHtml, phrase)
  assert.ok(phraseHtml.indexOf(phrase) < phraseHtml.indexOf(attached))
  assert.ok(phraseHtml.indexOf(attached) < phraseHtml.indexOf(later))
  assert.ok(phraseHtml.indexOf(later) < phraseHtml.indexOf(absent))
  const attachedHtml = accessKeyScreenMarkup(attachedPrimary)
  assertHighlightedKey(attachedHtml, attached)
  assert.ok(attachedHtml.indexOf(attached) < attachedHtml.indexOf(later))
  assert.ok(attachedHtml.indexOf(later) < attachedHtml.indexOf(phrase))
  assert.ok(attachedHtml.indexOf(phrase) < attachedHtml.indexOf(absent))
})

test('stored key numbers keep their order inside a tier', () => {
  const phrase = 'ed25519:phrasekey01'
  const primary = 'ed25519:primarykey1'
  const low = 'ed25519:numberlow01'
  const high = 'ed25519:numberhigh1'
  const absentLow = 'ed25519:absentlow01'
  const absentHigh = 'ed25519:absenthigh1'
  const screen = nearAccessKeysScreen({
    list: list({
      views: [
        view({ publicKey: high, addedAt: 1 }),
        view({
          publicKey: absentHigh,
          presence: 'not-on-device',
          signer: null,
          actions: ['revoke'],
          addedAt: 1
        }),
        view({ publicKey: low, addedAt: 900 }),
        view({ publicKey: phrase, hasRecoveryPhrase: true, addedAt: 5 }),
        view({ publicKey: primary, primary: true, addedAt: 50 }),
        view({
          publicKey: absentLow,
          presence: 'not-on-device',
          signer: null,
          actions: ['revoke'],
          addedAt: 800
        })
      ]
    }),
    displayName: 'Alice',
    keySource: 'software',
    ordinals: {
      [phrase]: 9,
      [primary]: 1,
      [high]: 4,
      [low]: 2,
      [absentHigh]: 6,
      [absentLow]: 3
    }
  })
  assert.deepEqual(
    screen.fullAccess.map(card => card.publicKey),
    [primary, low, high, phrase, absentLow, absentHigh]
  )
})

test('two on-chain wallet phrase keys warn that the phrase still imports', () => {
  const primary = 'ed25519:phraseprim1'
  const other = 'ed25519:phraseothr2'
  const screen = nearAccessKeysScreen({
    list: list({
      views: [
        view({ publicKey: other, hasRecoveryPhrase: true, addedAt: 10 }),
        view({ publicKey: primary, hasRecoveryPhrase: true, addedAt: 80, primary: true })
      ]
    }),
    displayName: 'Alice',
    keySource: 'software'
  })
  assert.deepEqual(
    screen.fullAccess.map(card => card.publicKey),
    [primary, other]
  )
  const html = accessKeyScreenMarkup(screen)
  assertHighlightedKey(html, primary)
  const card = screen.fullAccess[1]
  if (!card) throw new Error('Expected the second phrase key')
  const closed = revokeConfirmMarkup(card, false)
  const open = revokeConfirmMarkup(card, true)
  assert.equal(closed.includes(SIBLING_ACK), true)
  assert.equal(closed.includes(PHRASE_ACK), false)
  assert.equal(removeKeyButton(closed).includes('disabled=""'), true)
  assert.equal(open.includes(SIBLING_ACK), true)
  assert.equal(removeKeyButton(open).includes('disabled=""'), false)
})

test('one on-chain wallet phrase key cannot import after revoke', () => {
  const onChain = 'ed25519:onlyphrase1'
  const local = 'ed25519:localsiblin'
  const screen = nearAccessKeysScreen({
    list: list({
      views: [
        view({
          publicKey: local,
          hasRecoveryPhrase: true,
          presence: 'not-added',
          addedAt: 5
        }),
        view({
          publicKey: onChain,
          hasRecoveryPhrase: true,
          primary: true,
          addedAt: 20
        })
      ]
    }),
    displayName: 'Alice',
    keySource: 'software'
  })
  assert.deepEqual(
    screen.fullAccess.map(card => card.publicKey),
    [onChain, local]
  )
  const card = screen.fullAccess[0]
  if (!card) throw new Error('Expected the on-chain phrase key')
  const closed = revokeConfirmMarkup(card, false)
  const open = revokeConfirmMarkup(card, true)
  assert.equal(closed.includes(PHRASE_ACK), true)
  assert.equal(closed.includes(SIBLING_ACK), false)
  assert.equal(removeKeyButton(closed).includes('disabled=""'), true)
  assert.equal(open.includes(PHRASE_ACK), true)
  assert.equal(removeKeyButton(open).includes('disabled=""'), false)
})

test('a private-key wallet highlights its primary key and disables revoke on the imported key', () => {
  const derived = 'ed25519:pkderived1'
  const attached = 'ed25519:pkattached'
  const screenFor = (primaryKey: string) =>
    nearAccessKeysScreen({
      list: list({
        views: [
          view({
            publicKey: attached,
            signer: { kind: 'attached', origin: 'generated' },
            addedAt: 1,
            primary: primaryKey === attached,
            revoke:
              primaryKey === attached ? { allowed: false, reason: 'primary' } : { allowed: true },
            actions: primaryKey === attached ? ['export'] : ['set-primary', 'export', 'revoke']
          }),
          view({
            publicKey: derived,
            addedAt: 50,
            primary: primaryKey === derived,
            revoke: { allowed: false, reason: 'imported-key' },
            actions: primaryKey === derived ? ['export'] : ['set-primary', 'export']
          })
        ]
      }),
      displayName: 'Alice',
      keySource: 'private-key'
    })
  const derivedPrimary = screenFor(derived)
  assert.deepEqual(
    derivedPrimary.fullAccess.map(card => card.publicKey),
    [derived, attached]
  )
  const derivedHtml = accessKeyScreenMarkup(derivedPrimary)
  assertHighlightedKey(derivedHtml, derived)
  assert.ok(derivedHtml.indexOf(derived) < derivedHtml.indexOf(attached))
  const derivedCard = derivedPrimary.fullAccess.find(item => item.publicKey === derived)
  if (!derivedCard) throw new Error('Expected the derived private key')
  assert.equal(derivedCard.badge, 'primary')
  assert.equal(derivedCard.showRevoke, false)
  assert.equal(derivedCard.revokeDisabled, false)
  assert.equal(derivedCard.revokeHint, null)
  const attachedPrimary = screenFor(attached)
  assert.deepEqual(
    attachedPrimary.fullAccess.map(card => card.publicKey),
    [attached, derived]
  )
  const attachedHtml = accessKeyScreenMarkup(attachedPrimary)
  assertHighlightedKey(attachedHtml, attached)
  assert.ok(attachedHtml.indexOf(attached) < attachedHtml.indexOf(derived))
  const card = attachedPrimary.fullAccess.find(item => item.publicKey === derived)
  if (!card) throw new Error('Expected the derived private key')
  assert.equal(card.badge, null)
  assert.equal(card.showRevoke, true)
  assert.equal(card.revokeDisabled, true)
  assert.equal(card.revokeHint, 'revokeImportedKey')
  const attachedPrimaryHtml = accessKeyScreenMarkup(attachedPrimary)
  assert.match(attachedPrimaryHtml, /aria-label="Revoke"/)
  assert.match(attachedPrimaryHtml, /disabled=""/)
})

test('an imported raw private key is not pinned and still gates removal', () => {
  const imported = 'ed25519:imported01'
  const screen = nearAccessKeysScreen({
    list: list({
      views: [
        view({
          publicKey: imported,
          signer: { kind: 'attached', origin: 'imported' },
          hasRecoveryPhrase: false
        })
      ]
    }),
    displayName: 'Alice',
    keySource: 'software'
  })
  const html = accessKeyScreenMarkup(screen)
  assert.equal(html.includes('border-warning'), false)
  assert.equal(html.includes('--color-warning'), false)
  const card = screen.fullAccess[0]
  if (!card) throw new Error('Expected the imported key')
  const closed = revokeConfirmMarkup(card, false)
  const open = revokeConfirmMarkup(card, true)
  assert.equal(closed.includes(PRIVATE_KEY_ACK), true)
  assert.equal(removeKeyButton(closed).includes('disabled=""'), true)
  assert.equal(removeKeyButton(open).includes('disabled=""'), false)
})

test('a later recovery phrase is not pinned and still gates removal', () => {
  const generated = 'ed25519:newphrase1'
  const screen = nearAccessKeysScreen({
    list: list({
      views: [
        view({
          publicKey: generated,
          signer: { kind: 'attached', origin: 'generated' },
          hasRecoveryPhrase: true
        })
      ]
    }),
    displayName: 'Alice',
    keySource: 'software'
  })
  const html = accessKeyScreenMarkup(screen)
  assert.equal(html.includes('border-warning'), false)
  const card = screen.fullAccess[0]
  if (!card) throw new Error('Expected the generated phrase key')
  assert.equal(card.recovery?.pinned, false)
  const closed = revokeConfirmMarkup(card, false)
  const open = revokeConfirmMarkup(card, true)
  assert.equal(closed.includes(PHRASE_ACK), true)
  assert.equal(closed.includes(SIBLING_ACK), false)
  assert.equal(removeKeyButton(closed).includes('disabled=""'), true)
  assert.equal(removeKeyButton(open).includes('disabled=""'), false)
})

test('a key that is not recovery material revokes without a checkbox', () => {
  const ledger = nearAccessKeysScreen({
    list: list(),
    displayName: 'Alice',
    keySource: 'ledger'
  })
  const plain = nearAccessKeysScreen({
    list: list({ views: [view({ publicKey: 'ed25519:plainkey01' })] }),
    displayName: 'Alice',
    keySource: 'software'
  })
  for (const card of [ledger.fullAccess[0], plain.fullAccess[0]]) {
    if (!card) throw new Error('Expected a key')
    assert.equal(card.recovery, null)
    const html = revokeConfirmMarkup(card, false)
    assert.equal(html.includes('role="checkbox"'), false)
    assert.equal(html.includes(PHRASE_ACK), false)
    assert.equal(html.includes(SIBLING_ACK), false)
    assert.equal(html.includes(PRIVATE_KEY_ACK), false)
    assert.equal(removeKeyButton(html).includes('disabled=""'), false)
  }
})

function assertHighlightedKey(html: string, publicKey: string): void {
  assert.equal(html.split('border-warning').length - 1, 1)
  assert.equal(html.includes('--color-warning'), true)
  assert.ok(html.indexOf('border-warning') < html.indexOf(publicKey))
  assert.equal(html.indexOf('border-warning', html.indexOf(publicKey)), -1)
}

function accessKeyScreenMarkup(screen: ReturnType<typeof nearAccessKeysScreen>): string {
  return markup(
    createElement(NearAccessKeysScreen, {
      screen,
      onRevealPrivateKey: () => undefined,
      onRevealPhrase: () => undefined,
      onRevoke: () => undefined,
      onSetPrimary: () => undefined,
      onImport: () => undefined,
      onAdd: () => undefined
    })
  )
}

function revokeConfirmMarkup(card: NearAccessKeyCardModel, acknowledged: boolean): string {
  return markup(
    createElement(RevokeConfirmBody, {
      card,
      acknowledged,
      onAcknowledged: () => undefined,
      onCancel: () => undefined,
      onConfirm: () => undefined
    })
  )
}

function removeKeyButton(html: string): string {
  const buttons = html.match(/<button\b[^>]*>[\s\S]*?<\/button>/g) ?? []
  const match = buttons.find(button => button.includes('Remove Key'))
  if (!match) throw new Error('Missing Remove Key button')
  return match
}

function view(
  patch: Partial<ParsedNearAccessKeyList['views'][number]>
): ParsedNearAccessKeyList['views'][number] {
  return {
    scheme: 'ed25519',
    publicKey: 'ed25519:accountkey',
    permission: 'full-access',
    presence: 'on-chain',
    primary: false,
    signer: { kind: 'derived', origin: null },
    nearAccountId: 'alice.near',
    addedAt: null,
    actions: ['set-primary', 'export', 'revoke'],
    revoke: { allowed: true },
    ...patch
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasKey(value: unknown, key: string): boolean {
  if (Array.isArray(value)) return value.some(item => hasKey(item, key))
  if (!isRecord(value)) return false
  return Object.keys(value).includes(key) || Object.values(value).some(item => hasKey(item, key))
}

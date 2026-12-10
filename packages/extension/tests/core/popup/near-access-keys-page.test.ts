import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { NearKeyUnsupportedHint } from '@/popup/components/near/NearKeyUnsupportedHint'
import { NearKeyOpProgress } from '@/popup/components/near/access-keys/NearKeyOpProgress'
import { NearAddKeyConfirmForm } from '@/popup/pages/near/access-keys/NearAddKeyConfirmForm'
import { submitNearAccessKeySetPrimary } from '@/popup/pages/near/access-keys/access-key-client'
import type { ParsedNearAccessKeyList } from '@/popup/pages/near/access-keys/access-key-client'
import {
  nearAccessKeysScreen,
  watchNearAccessKeySecrets
} from '@/popup/pages/near/access-keys/access-key-screen'
import { ExportKeySecret } from '@/popup/pages/near/access-keys/ExportKeySecret'
import { NearAccessKeysScreen } from '@/popup/pages/near/access-keys/NearAccessKeysScreen'
import { SetPrimaryDialogBody } from '@/popup/pages/near/access-keys/NearAccessKeyDialogs'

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
    addOptions: { available: false, reason: 'ledger' },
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
      onRevealPrivateKey: () => undefined,
      onRevealPhrase: () => undefined,
      onRevoke: () => undefined,
      onSetPrimary: () => undefined,
      onImport: () => undefined,
      onAdd: () => undefined
    })
  )
  assert.equal(html.includes('Ledger cannot add a quantum-resistant key yet'), false)
  assert.match(html, /Add New Access Key/)
  assert.match(html, /NEAR now supports ML-DSA-65/)
  assert.match(html, /Key #1/)
  assert.equal(html.includes('Add Known Access Key'), false)
  assert.equal(html.includes('Import key'), false)
  assert.equal(html.includes('alice.near'), false)
  assert.equal(html.includes('Private Key'), false)
  assert.equal(html.includes('Secret Phrase'), false)
  assert.equal(html.includes('Set as primary'), false)
})

test('the unsupported-key hint links to access keys', () => {
  const html = markup(
    createElement(
      MemoryRouter,
      null,
      createElement(NearKeyUnsupportedHint, { walletId: 'wallet-1', accountId: 'account-1' })
    )
  )
  assert.match(html, /Set an Ed25519 key as primary to use this feature/)
  assert.equal(html.includes('data-near-access-keys-path='), true)
  assert.equal(html.includes('/near-access-keys?'), true)
  assert.equal(html.includes('wallet-1'), true)
  assert.equal(html.includes('account-1'), true)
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
  assert.equal(card.badge, null)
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
  assert.equal(blockedHtml.includes('Not added'), false)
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

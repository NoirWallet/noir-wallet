import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { NearKeyUnsupportedHint } from '@/popup/components/near/NearKeyUnsupportedHint'
import { NearKeyActionSheet } from '@/popup/components/near/access-keys/NearKeyActionSheet'
import { NearKeyOpProgress } from '@/popup/components/near/access-keys/NearKeyOpProgress'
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
        actions: ['set-primary', 'export', 'revoke'],
        revoke: { allowed: true }
      }
    ],
    securityStatus: 'classical',
    addOptions: { available: false, reason: 'ledger' },
    balanceCoversAdd: true,
    otherWalletPrimaryPublicKeys: [],
    ...overrides
  }
}

test('a Ledger access-key page is read only', () => {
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
      onSelect: () => undefined,
      onImport: () => undefined,
      onAdd: () => undefined
    })
  )
  assert.match(html, /Ledger cannot add a quantum-resistant key yet/)
  assert.equal(html.includes('Add key'), false)
  assert.equal(html.includes('Import a key'), false)
  assert.equal(html.includes('<button'), false)
  assert.equal(html.includes('Set as primary'), false)
  assert.equal(html.includes('Export private key'), false)
  assert.equal(html.includes('Revoke'), false)
  assert.match(html, /alice\.near/)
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
  assert.equal(card.actions.find(action => action.id === 'set-primary')?.disabled, true)
  const sheet = markup(
    createElement(NearKeyActionSheet, {
      open: true,
      onOpenChange: () => undefined,
      reason: 'Add NEAR to this account to add a key',
      actions: (card?.actions ?? []).map(action => ({
        id: action.id,
        disabled: action.disabled,
        onSelect: () => undefined
      }))
    })
  )
  assert.match(sheet, /disabled=""/)
  assert.match(sheet, /Add NEAR to this account to add a key/)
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

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function hasKey(value: unknown, key: string): boolean {
  if (Array.isArray(value)) return value.some(item => hasKey(item, key))
  if (!isRecord(value)) return false
  return Object.keys(value).includes(key) || Object.values(value).some(item => hasKey(item, key))
}

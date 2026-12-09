import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { SecretTextBlock } from '@/popup/components/secret/SecretTextBlock'
import { NearAccessKeyCard } from '@/popup/components/near/access-keys/NearAccessKeyCard'
import { NearKeyActionSheet } from '@/popup/components/near/access-keys/NearKeyActionSheet'
import { NearKeyOpProgress } from '@/popup/components/near/access-keys/NearKeyOpProgress'
import { NearKeySecurityStatus } from '@/popup/components/near/access-keys/NearKeySecurityStatus'
import { NearKeyTypeSelector } from '@/popup/components/near/access-keys/NearKeyTypeSelector'
import { nearAccessKeyMessages } from '@/popup/i18n/near-access-key-messages'

const secret = 'ed25519:hidden-secret-value'

function markup(node: ReactElement) {
  return renderToStaticMarkup(node)
}

test('hidden secret is blurred and a revealed secret shows the value', () => {
  const hidden = markup(
    createElement(SecretTextBlock, {
      value: secret,
      visible: false,
      onVisibleChange: () => undefined
    })
  )
  assert.match(hidden, /select-none/)
  assert.match(hidden, /blur-\[7px\]/)
  assert.match(hidden, /Reveal/)
  assert.equal(hidden.includes(secret), true)

  const revealed = markup(
    createElement(SecretTextBlock, {
      value: secret,
      visible: true,
      onVisibleChange: () => undefined
    })
  )
  assert.equal(revealed.includes('blur-[7px]'), false)
  assert.equal(revealed.includes('select-none'), false)
  assert.match(revealed, /Hide/)
  assert.equal(revealed.includes(secret), true)
})

test('action sheet omits revoke when that action is absent and shows the muted reason', () => {
  const reason = 'Add NEAR to this account to add a key'
  const sheet = markup(
    createElement(NearKeyActionSheet, {
      open: true,
      onOpenChange: () => undefined,
      reason,
      actions: [
        { id: 'export', onSelect: () => undefined },
        { id: 'set-primary', disabled: true, onSelect: () => undefined }
      ]
    })
  )
  assert.equal(sheet.includes('Revoke'), false)
  assert.match(sheet, /Set as primary/)
  assert.match(sheet, /Export private key/)
  assert.ok(sheet.indexOf('Set as primary') < sheet.indexOf('Export private key'))
  assert.match(sheet, /disabled=""/)
  assert.match(sheet, new RegExp(`<p class="text-xs text-muted">${reason}</p>`))

  const withRevoke = markup(
    createElement(NearKeyActionSheet, {
      open: true,
      onOpenChange: () => undefined,
      actions: [{ id: 'revoke', onSelect: () => undefined }]
    })
  )
  assert.match(withRevoke, /text-danger/)
  assert.match(withRevoke, />Revoke</)
})

test('security status renders one of the three labels', () => {
  const labels = {
    classical: 'Classical',
    'quantum-ready': 'Quantum ready',
    'post-quantum-protected': 'Post-quantum protected'
  } as const
  for (const [status, label] of Object.entries(labels)) {
    const html = markup(
      createElement(NearKeySecurityStatus, {
        status: status as keyof typeof labels
      })
    )
    assert.match(html, new RegExp(`>${label}<`))
    for (const other of Object.values(labels)) {
      if (other !== label) assert.equal(html.includes(other), false)
    }
  }
})

test('type selector defaults to ML-DSA-65 and follows the value prop', () => {
  const options = [
    { scheme: 'ml-dsa-65' as const, source: 'wallet-seed' as const },
    { scheme: 'ed25519' as const, source: 'new-mnemonic' as const }
  ]
  const initial = markup(
    createElement(NearKeyTypeSelector, {
      options,
      onChange: () => undefined
    })
  )
  assert.match(initial, /role="radiogroup"/)
  assert.match(initial, /aria-checked="true"[\s\S]*ML-DSA-65/)
  assert.match(initial, /aria-checked="false"[\s\S]*Ed25519/)
  assert.match(initial, /From this wallet(?:&#x27;|')s recovery phrase/)
  assert.match(initial, /New 24-word recovery phrase/)

  const chosen = markup(
    createElement(NearKeyTypeSelector, {
      value: 'ed25519',
      options,
      onChange: () => undefined
    })
  )
  assert.match(chosen, /aria-checked="false"[\s\S]*ML-DSA-65/)
  assert.match(chosen, /aria-checked="true"[\s\S]*Ed25519/)
})

test('progress copy switches with the phase prop', () => {
  const adding = markup(createElement(NearKeyOpProgress, { phase: 'adding' }))
  assert.match(adding, /Adding key/)
  assert.equal(adding.includes('Confirming on NEAR'), false)
  assert.match(adding, /aria-busy="true"/)
  assert.match(adding, /h-\[45px\]/)

  const confirming = markup(createElement(NearKeyOpProgress, { phase: 'confirming' }))
  assert.match(confirming, /Confirming on NEAR/)
  assert.equal(confirming.includes('Adding key'), false)
})

test('access key card truncates the public key and stays inert without a handler', () => {
  const publicKey = 'ed25519:4fA2abcdefghijk9k'
  const active = markup(
    createElement(NearAccessKeyCard, {
      scheme: 'ed25519',
      badge: 'primary',
      publicKey,
      onSelect: () => undefined
    })
  )
  assert.match(active, /<button/)
  assert.match(active, new RegExp(`title="${publicKey}"`))
  assert.match(active, /ed25519:4fA2\.\.\.9k/)
  assert.match(active, /text-primary/)
  assert.match(active, />Primary</)

  const inert = markup(
    createElement(NearAccessKeyCard, {
      scheme: 'ml-dsa-65',
      badge: 'not-on-device',
      publicKey: 'ml-dsa-65-hash:3f2a0123456789c1'
    })
  )
  assert.equal(inert.includes('<button'), false)
  assert.match(inert, /title="ml-dsa-65-hash:3f2a0123456789c1"/)
  assert.match(inert, /ml-dsa-65-hash:3f2a\.\.\.c1/)
  assert.match(inert, />Not on this device</)
})

const unchangedLocales = new Set([
  'schemeEd25519',
  'schemeMlDsa65',
  'formatNearEd25519',
  'formatNearMlDsa65'
])

const requiredEnglish = {
  accessKeys: 'Access keys',
  fullAccessKeys: 'Full access keys',
  appKeys: 'App keys',
  importAKey: 'Import a key',
  addKey: 'Add key',
  primary: 'Primary',
  notAdded: 'Not added',
  notOnThisDevice: 'Not on this device',
  sourceWalletPhrase: "From this wallet's recovery phrase",
  sourceNewPhrase: 'New 24-word recovery phrase',
  networkFee: 'Network fee',
  storageDeposit: 'Storage deposit about 0.0008 NEAR, returned on revoke',
  savedIt: "I've saved it",
  keyAdded: 'Key added',
  setAsPrimary: 'Set as primary',
  done: 'Done',
  revealPrivateKey: 'Reveal private key',
  copyPrivateKey: 'Copy private key',
  revoke: 'Revoke',
  addingKey: 'Adding key',
  confirmingOnNear: 'Confirming on NEAR',
  addNearToAddKey: 'Add NEAR to this account to add a key',
  ledgerReadOnly: 'Ledger cannot add a quantum-resistant key yet',
  incorrectPassword: 'Incorrect password',
  setEd25519Primary: 'Set an Ed25519 key as primary to use this feature',
  shieldIntentsUnavailable: 'Shield and Intents will be unavailable',
  quantumReadyChange: 'The security status will change to Quantum ready',
  revokeRecoverPhrase: "Recover with this wallet's recovery phrase",
  revokeRecoverSavedWords: 'Recover with the 24 words you saved',
  securityClassical: 'Classical',
  securityQuantumReady: 'Quantum ready',
  securityPostQuantum: 'Post-quantum protected'
} as const

test('access key catalog has en, ko, and zh-TW for every key', () => {
  for (const [key, value] of Object.entries(nearAccessKeyMessages)) {
    assert.equal(value.length, 3, key)
    for (const text of value) assert.equal(text.trim().length > 0, true, key)
    if (unchangedLocales.has(key)) {
      assert.equal(value[0], value[1], key)
      assert.equal(value[1], value[2], key)
      continue
    }
    assert.match(value[1], /\p{Script=Hangul}/u, key)
    assert.match(value[2], /\p{Script=Han}/u, key)
  }
  for (const [key, english] of Object.entries(requiredEnglish)) {
    assert.equal(nearAccessKeyMessages[key as keyof typeof nearAccessKeyMessages][0], english)
  }
  assert.match(nearAccessKeyMessages.notAddedFee[0], /0\.0008 NEAR/)
  assert.match(nearAccessKeyMessages.notAddedFee[0], /on-chain first/)
  assert.equal(nearAccessKeyMessages.appKeysCount[0].includes('{count}'), true)
})

function createHost() {
  const host: {
    nodeType: number
    nodeName: string
    tagName: string
    ownerDocument: null
    childNodes: unknown[]
    appendChild: (child: unknown) => unknown
    insertBefore: (child: unknown) => unknown
    removeChild: (child: unknown) => unknown
    addEventListener: () => void
    removeEventListener: () => void
  } = {
    nodeType: 1,
    nodeName: 'DIV',
    tagName: 'DIV',
    ownerDocument: null,
    childNodes: [],
    appendChild(child) {
      this.childNodes.push(child)
      return child
    },
    insertBefore(child) {
      return this.appendChild(child)
    },
    removeChild(child) {
      this.childNodes = this.childNodes.filter(item => item !== child)
      return child
    },
    addEventListener() {},
    removeEventListener() {}
  }
  return host
}

function delay(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

async function withClipboard(run: (writes: string[]) => Promise<void>) {
  const writes: string[] = []
  const clipboard = {
    writeText(text: string) {
      writes.push(text)
      return Promise.resolve()
    }
  }
  const nav = globalThis.navigator
  const previous = Object.getOwnPropertyDescriptor(nav, 'clipboard')
  Object.defineProperty(nav, 'clipboard', { configurable: true, value: clipboard })
  try {
    await run(writes)
  } finally {
    if (previous) Object.defineProperty(nav, 'clipboard', previous)
    else delete (nav as { clipboard?: unknown }).clipboard
  }
}

test('clearAfterMs clears that copy, skips a newer copy, and stops after unmount', async () => {
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, 'window')
  if (!hadWindow) {
    Object.defineProperty(globalThis, 'window', { configurable: true, value: globalThis })
  }
  const globals = globalThis as { HTMLIFrameElement?: unknown }
  const hadIframe = Object.prototype.hasOwnProperty.call(globals, 'HTMLIFrameElement')
  if (!hadIframe) globals.HTMLIFrameElement = class HTMLIFrameElement {}
  const { createRoot } = await import('react-dom/client')
  const { act } = await import('react')
  const { useCopyToClipboard } = await import('@/popup/components/common/CopyToast')
  const actFlag = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  const previousAct = actFlag.IS_REACT_ACT_ENVIRONMENT
  actFlag.IS_REACT_ACT_ENVIRONMENT = true
  try {
    await withClipboard(async writes => {
      let api: ReturnType<typeof useCopyToClipboard> | null = null
      function Probe() {
        api = useCopyToClipboard()
        return null
      }
      const root = createRoot(createHost())
      await act(async () => {
        root.render(createElement(Probe))
      })
      if (!api) throw new Error('copy hook did not render')
      const copy = api
      await act(async () => {
        await copy.copyToClipboard('first-secret', 'a', { clearAfterMs: 40 })
      })
      await delay(60)
      assert.deepEqual(writes, ['first-secret', ''])

      writes.length = 0
      await act(async () => {
        await copy.copyToClipboard('kept-secret', 'b', { clearAfterMs: 40 })
        await copy.copyToClipboard('newer-secret', 'c')
      })
      await delay(60)
      assert.deepEqual(writes, ['kept-secret', 'newer-secret'])

      writes.length = 0
      await act(async () => {
        await copy.copyToClipboard('cancelled-secret', 'd', { clearAfterMs: 40 })
        root.unmount()
      })
      await delay(60)
      assert.deepEqual(writes, ['cancelled-secret'])
    })
  } finally {
    if (!hadIframe) delete globals.HTMLIFrameElement
    if (!hadWindow) delete (globalThis as { window?: unknown }).window
    if (previousAct === undefined) delete actFlag.IS_REACT_ACT_ENVIRONMENT
    else actFlag.IS_REACT_ACT_ENVIRONMENT = previousAct
  }
})

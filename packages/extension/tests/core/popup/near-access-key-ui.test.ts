import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { base58 } from '@scure/base'
import { SecretTextBlock } from '@/popup/components/secret/SecretTextBlock'
import { SecretReveal } from '@/popup/pages/near/access-keys/secret-reveal'
import { NearAccessKeyCard } from '@/popup/components/near/access-keys/NearAccessKeyCard'
import { displayNearActivityPublicKey } from '@/popup/components/near/access-keys/display-near-access-key'
import { NearKeyOpProgress } from '@/popup/components/near/access-keys/NearKeyOpProgress'
import { NearKeySecurityStatus } from '@/popup/components/near/access-keys/NearKeySecurityStatus'
import { NearKeyTypeSelector } from '@/popup/components/near/access-keys/NearKeyTypeSelector'
import {
  AddKeyChoices,
  ImportKeyChoices
} from '@/popup/pages/near/access-keys/near-access-key-flows'
import {
  AccessKeyPhraseBackup,
  AccessKeyPhraseConfirm
} from '@/popup/pages/near/access-keys/access-key-phrase-panels'
import { rememberCreatedAccessKeyLabel } from '@/core/chains/near/access-keys/labels'
import { nearAccessKeyMessageKey } from '@/popup/pages/near/access-keys/access-key-client'
import { nearAccessKeyMessages } from '@/i18n/messages/near-access-key'
import {
  mlDsa65PublicKeyHash,
  NEAR_ML_DSA_65_PUBLIC_KEY_BYTES
} from '@/core/chains/near/keys/public-key'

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

test('access key secret drawer masks the value and keeps copy at the drawer edge', () => {
  const hiddenKey = markup(
    createElement(SecretReveal, {
      kind: 'private-key',
      privateKey: secret,
      words: null,
      visible: false,
      onVisible: () => undefined,
      onCopy: () => undefined
    })
  )
  assert.match(hiddenKey, /blur-\[5px\]/)
  assert.match(hiddenKey, /aria-label="Reveal secret"/)
  assert.equal(hiddenKey.includes('>Reveal<'), false)
  assert.equal(hiddenKey.includes('>Hide<'), false)
  assert.match(hiddenKey, />Copy</)
  assert.match(hiddenKey, /h-\[35px\] w-\[82px\]/)
  assert.match(hiddenKey, /min-h-\[106px\]/)
  assert.match(hiddenKey, /overflow-y-auto/)
  assert.equal(hiddenKey.includes('overflow-hidden'), false)
  assert.equal(hiddenKey.includes('h-full items-center'), false)
  assert.equal(hiddenKey.includes(secret), true)

  const revealedKey = markup(
    createElement(SecretReveal, {
      kind: 'private-key',
      privateKey: secret,
      words: null,
      visible: true,
      onVisible: () => undefined,
      onCopy: () => undefined
    })
  )
  assert.equal(revealedKey.includes('blur-[5px]'), false)
  assert.equal(revealedKey.includes('Reveal secret'), false)
  assert.match(revealedKey, /aria-label="Hide secret"/)
  assert.match(revealedKey, /cursor-pointer/)
  assert.equal(revealedKey.includes(secret), true)

  const phrase = markup(
    createElement(SecretReveal, {
      kind: 'phrase',
      privateKey: null,
      words: ['huge', 'ethics'],
      visible: false,
      onVisible: () => undefined,
      onCopy: () => undefined
    })
  )
  assert.match(phrase, /grid-cols-2/)
  assert.equal(phrase.includes('grid-cols-3'), false)
  assert.match(phrase, /blur-\[5px\]/)
  assert.match(phrase, />huge</)
  assert.equal(phrase.includes('------'), false)
})

test('an on-device card shows secrets and a key that cannot be revoked stays quiet', () => {
  const onDevice = markup(
    createElement(NearAccessKeyCard, {
      label: 'Key #1',
      badge: 'primary',
      publicKey: 'ed25519:4fA2abcdefghijk9k',
      revealPrivateKey: true,
      revealPhrase: true,
      showRevoke: true,
      onRevealPrivateKey: () => undefined,
      onRevealPhrase: () => undefined,
      onRevoke: () => undefined
    })
  )
  assert.match(onDevice, />Private Key</)
  assert.match(onDevice, />Seed Phrase</)
  assert.match(onDevice, /aria-label="Revoke"/)
  assert.match(onDevice, /Public key/)
  assert.match(onDevice, /ed25519:4fA2abcdefghijk9k/)
  assert.equal(onDevice.includes('Set as primary'), false)

  const absent = markup(
    createElement(NearAccessKeyCard, {
      label: 'Key #2',
      badge: 'not-on-device',
      publicKey: 'ml-dsa-65-hash:3f2a0123456789c1'
    })
  )
  assert.equal(absent.includes('Private Key'), false)
  assert.equal(absent.includes('Secret Phrase'), false)
  assert.equal(absent.includes('Revoke'), false)
  assert.equal(absent.includes('Set as primary'), false)
  assert.equal(absent.includes('This key cannot be revoked without its full public key'), false)
  assert.match(absent, /Not on this device/)
  assert.match(absent, /ml-dsa-65-hash:3f2a0123456789c1/)
  assert.match(
    absent,
    /inline-flex h-6 items-center rounded-full bg-danger\/10 px-2\.5 text-xs text-danger/
  )
  assert.equal(onDevice.includes('text-danger'), false)

  const notAdded = markup(
    createElement(NearAccessKeyCard, {
      label: 'Key #3',
      badge: 'not-added',
      publicKey: 'ed25519:notaddedkeyexample'
    })
  )
  assert.match(notAdded, /Not added/)
  assert.equal(notAdded.includes('text-danger'), false)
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

test('type selector defaults to ed25519 and keeps the radio after the label', () => {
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
  const recommended = initial.indexOf('ed25519 (Recommended)')
  const quantum = initial.indexOf('ML-DSA-65')
  const selected = initial.indexOf('aria-checked="true"')
  const unselected = initial.indexOf('aria-checked="false"')
  assert.ok(selected !== -1 && selected < recommended)
  assert.ok(recommended < unselected && unselected < quantum)
  assert.ok(initial.indexOf('bg-primary', recommended) > recommended)
  assert.match(initial, /Post-quantum key with 24-word seed phrase recovery/)
  assert.match(initial, /Standard NEAR key with seed phrase recovery/)
  assert.equal(initial.includes('secp256k1'), false)
  assert.equal(initial.includes('ML-DSA-65 (Recommended)'), false)

  const chosen = markup(
    createElement(NearKeyTypeSelector, {
      value: 'ml-dsa-65',
      options,
      onChange: () => undefined
    })
  )
  const chosenRecommended = chosen.indexOf('ed25519 (Recommended)')
  const chosenQuantum = chosen.indexOf('ML-DSA-65')
  assert.ok(chosen.indexOf('aria-checked="false"') < chosenRecommended)
  assert.ok(chosenRecommended < chosen.indexOf('aria-checked="true"'))
  assert.ok(chosen.indexOf('aria-checked="true"') < chosenQuantum)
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

test('a short public key stays whole and a long ML-DSA key is shortened', () => {
  const publicKey = 'ed25519:4fA2abcdefghijk9k'
  const active = markup(
    createElement(NearAccessKeyCard, {
      label: 'Key #1',
      badge: 'primary',
      publicKey
    })
  )
  assert.match(active, new RegExp(`title="${publicKey}"`))
  assert.match(active, /ed25519:4fA2abcdefghijk9k/)
  assert.equal(active.includes('ed25519:4fA2...9k'), false)
  assert.match(active, />Primary Key</)
  assert.match(active, /title="Key #1"/)

  const longBody = 'a'.repeat(120)
  const longKey = `ml-dsa-65:${longBody}`
  const shortened = markup(
    createElement(NearAccessKeyCard, {
      label: 'Key #1',
      publicKey: longKey
    })
  )
  assert.match(shortened, new RegExp(`title="${longKey}"`))
  assert.match(shortened, /ml-dsa-65:aaaa\.\.\.aa/)
  assert.equal(shortened.split(longBody).length - 1, 1)
})

test('an activity public key uses Meteor middle ellipsis', () => {
  const ed25519 = 'ed25519:B6UabcdefghthM6Etd'
  assert.equal(displayNearActivityPublicKey(ed25519), 'ed25519:B6U...thM6Etd')

  const mlDsaBody = `M${'abcdefghij'}78rYAW1`
  const mlDsa = `ml-dsa-65:${mlDsaBody}`
  const mlDsaShown = displayNearActivityPublicKey(mlDsa)
  assert.equal(mlDsaShown, 'ml-dsa-65:M...78rYAW1')
  assert.equal(mlDsaShown.includes(mlDsaBody), false)

  assert.equal(displayNearActivityPublicKey('ed25519:abc'), 'ed25519:abc')
  const boundary = 'x'.repeat(21)
  assert.equal(displayNearActivityPublicKey(boundary), boundary)
  assert.equal(
    displayNearActivityPublicKey(`${boundary}y`),
    `${'x'.repeat(11)}...${'x'.repeat(6)}y`
  )
})

test('a local ML-DSA card shows the hash instead of the shortened public key', () => {
  const bytes = new Uint8Array(NEAR_ML_DSA_65_PUBLIC_KEY_BYTES).fill(9)
  const body = base58.encode(bytes)
  const publicKey = `ml-dsa-65:${body}`
  const publicKeyHash = mlDsa65PublicKeyHash(bytes)
  const card = markup(
    createElement(NearAccessKeyCard, {
      label: 'Trading',
      publicKey,
      revealPrivateKey: true,
      revealPhrase: true,
      showRevoke: true,
      onRevealPrivateKey: () => undefined,
      onRevealPhrase: () => undefined,
      onRevoke: () => undefined
    })
  )
  assert.match(card, new RegExp(`title="${publicKey}"`))
  assert.match(card, new RegExp(publicKeyHash))
  assert.equal(card.includes(`ml-dsa-65:${body.slice(0, 4)}...${body.slice(-2)}`), false)
  assert.match(card, /aria-label="Revoke"/)
  assert.match(card, /title="Trading"/)
})

const unchangedLocales = new Set([
  'schemeEd25519',
  'schemeMlDsa65',
  'formatNearEd25519',
  'formatNearMlDsa65'
])

const requiredEnglish = {
  accessKeys: 'Access keys',
  privateKeyManagement: 'Private Key Management',
  addNewAccessKey: 'Add New Access Key',
  addKnownAccessKey: 'Add Known Access Key',
  primaryKey: 'Primary Key',
  setAsPrimaryKey: 'Set as Primary Key',
  seedPhrase: 'Seed Phrase',
  publicKeyLabel: 'Public key',
  keyNumber: 'Key #{n}',
  fullAccessKeys: 'Full access keys',
  importAKey: 'Import a key',
  addKey: 'Add key',
  switchKey: 'Switch key',
  primary: 'Primary',
  notAdded: 'Not added',
  notOnThisDevice: 'Not on this device',
  sourceWalletPhrase: "From this wallet's recovery phrase",
  sourceNewPhrase: 'New 24-word recovery phrase',
  networkFee: 'Network fee',
  storageDeposit: 'Storage deposit about 0.0008 NEAR, returned on revoke',
  savedIt: "I've saved them",
  accessKeyLabel: 'Access Key Label',
  accessKeyLabelPlaceholder: 'Enter a label for this access key',
  secretRecoveryPhrase: 'Secret Recovery Phrase',
  confirmRecoveryPhrase: 'Confirm Recovery Phrase',
  keyAdded: 'Key added',
  setAsPrimary: 'Set as primary',
  done: 'Done',
  revealPrivateKey: 'Reveal private key',
  revealSecret: 'Reveal secret',
  hideSecret: 'Hide secret',
  privateKeyDrawerTitle: 'Private key',
  publicKey: 'Public Key',
  secretPhrase: 'Secret Phrase',
  generateNewKey: 'Generate New Key',
  hardwareKey: 'Hardware key',
  schemeEd25519Recommended: 'ed25519 (Recommended)',
  privateKeyWarning:
    'Be very careful where you store or share this key. Anyone who has access to it can take over this wallet account.',
  phraseWarning:
    'Save these words to a password manager, or write them down and store in a secure place. Do not share them with anyone.',
  copyPrivateKey: 'Copy private key',
  revoke: 'Revoke',
  addingKey: 'Adding key',
  confirmingOnNear: 'Confirming on NEAR',
  insufficientNearAdd: 'Insufficient NEAR balance. This account cannot add a key.',
  insufficientNearRevoke: 'Insufficient NEAR balance. This account cannot revoke this key.',
  insufficientNearSetPrimary:
    'Insufficient NEAR balance. This account cannot set this key as primary.',
  hardwareReadOnly: 'This hardware wallet cannot add a quantum-resistant key yet',
  incorrectPassword: 'Incorrect password',
  setEd25519Primary: 'Set an Ed25519 key as primary to use this feature',
  shieldIntentsUnavailable: 'Shield and Intents will be unavailable',
  quantumReadyChange: 'The security status will change to Quantum ready',
  revokeRecoverPhrase: "Recover with this wallet's recovery phrase",
  revokeRecoverSavedWords: 'Recover with the 24 words you saved',
  securityClassical: 'Classical',
  securityQuantumReady: 'Quantum ready',
  securityPostQuantum: 'Post-quantum protected',
  noFullAccessSigningKey: 'This device has no full-access key on this NEAR account that can sign.',
  confirmationExpired: 'This confirmation expired. Generate the key again.'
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
  assert.equal(nearAccessKeyMessages.keyNumber[0].includes('{n}'), true)
  assert.equal(nearAccessKeyMessages.keyNumber[1].includes('{n}'), true)
  assert.equal(nearAccessKeyMessages.keyNumber[2].includes('{n}'), true)
  assert.match(nearAccessKeyMessages.addKnownAccessKeyBody[0], /not yet known to Noir/)
})

test('funding failures name the operation that cannot run', () => {
  assert.equal(nearAccessKeyMessageKey('insufficient-balance', 'revoke'), 'insufficientNearRevoke')
  assert.equal(nearAccessKeyMessageKey('insufficient-balance', 'add'), 'insufficientNearAdd')
  assert.equal(nearAccessKeyMessageKey('account-not-on-chain', 'add'), 'insufficientNearAdd')
  assert.equal(
    nearAccessKeyMessageKey('insufficient-balance', 'set-primary'),
    'insufficientNearSetPrimary'
  )
  assert.equal(
    nearAccessKeyMessageKey('account-not-on-chain', 'set-primary'),
    'insufficientNearSetPrimary'
  )
  assert.equal(nearAccessKeyMessageKey('incorrect-password', 'revoke'), 'incorrectPassword')
  assert.equal(nearAccessKeyMessageKey('primary', 'revoke'), 'revokeReasonPrimary')
  assert.equal(nearAccessKeyMessageKey('unknown-code'), 'requestFailed')
  assert.equal(nearAccessKeyMessageKey('access-key-not-found'), 'noFullAccessSigningKey')
  assert.equal(nearAccessKeyMessageKey('draft-not-found'), 'confirmationExpired')
  assert.equal(nearAccessKeyMessageKey('signing-failed'), 'signingFailed')
  assert.equal(nearAccessKeyMessageKey('rpc-failed'), 'rpcFailed')
  assert.notEqual(nearAccessKeyMessageKey('access-key-not-found'), 'requestFailed')
  assert.notEqual(nearAccessKeyMessageKey('draft-not-found'), 'requestFailed')
  assert.notEqual(nearAccessKeyMessageKey('signing-failed'), 'requestFailed')
  assert.notEqual(nearAccessKeyMessageKey('rpc-failed'), 'requestFailed')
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

const addOptions = [
  { scheme: 'ml-dsa-65' as const, source: 'new-mnemonic' as const },
  { scheme: 'ed25519' as const, source: 'wallet-seed' as const }
]

test('add key choices start expanded and collapse the generate section to the right', () => {
  const open = markup(
    createElement(AddKeyChoices, {
      options: addOptions,
      scheme: 'ed25519',
      generateOpen: true,
      onGenerateOpenChange: () => undefined,
      onSchemeChange: () => undefined,
      onHardware: () => undefined,
      onContinue: () => undefined
    })
  )
  assert.match(open, /aria-expanded="true"/)
  assert.match(open, /data-chevron="up"/)
  assert.match(open, /data-chevron="right"/)
  assert.match(open, /role="radiogroup"/)
  assert.match(open, /ed25519 \(Recommended\)/)
  assert.match(open, /Create a new recovery phrase for this wallet/)
  assert.match(open, /Hardware key/)
  assert.match(open, /Continue/)
  const recommended = open.indexOf('ed25519 (Recommended)')
  const quantum = open.indexOf('ML-DSA-65')
  assert.ok(recommended !== -1 && recommended < quantum)

  const collapsed = markup(
    createElement(AddKeyChoices, {
      options: addOptions,
      scheme: 'ed25519',
      generateOpen: false,
      onGenerateOpenChange: () => undefined,
      onSchemeChange: () => undefined,
      onHardware: () => undefined,
      onContinue: () => undefined
    })
  )
  assert.match(collapsed, /aria-expanded="false"/)
  assert.match(collapsed, /data-chevron="right"/)
  assert.equal(collapsed.includes('data-chevron="up"'), false)
  assert.equal(collapsed.includes('radiogroup'), false)
  assert.equal(collapsed.includes('ed25519 (Recommended)'), false)
  assert.match(collapsed, /Continue/)
})

test('add key continue stays disabled when no scheme is available', () => {
  const empty = markup(
    createElement(AddKeyChoices, {
      options: [],
      scheme: null,
      generateOpen: true,
      onGenerateOpenChange: () => undefined,
      onSchemeChange: () => undefined,
      onHardware: () => undefined,
      onContinue: () => undefined
    })
  )
  const continueButton = empty.slice(empty.lastIndexOf('<button'))
  assert.match(continueButton, /disabled/)
  assert.match(continueButton, /Continue/)
})

test('add key continue stays disabled and busy while a hardware tab is open', () => {
  const html = markup(
    createElement(AddKeyChoices, {
      options: addOptions,
      scheme: 'ed25519',
      generateOpen: true,
      busy: true,
      onGenerateOpenChange: () => undefined,
      onSchemeChange: () => undefined,
      onHardware: () => undefined,
      onContinue: () => undefined
    })
  )
  const continueButton = html.slice(html.lastIndexOf('<button'))
  assert.match(continueButton, /disabled/)
  assert.match(continueButton, /aria-busy="true"/)
  assert.match(continueButton, /Continue/)
})

test('import key choices are navigation cards without a radio group or continue', () => {
  const html = markup(
    createElement(ImportKeyChoices, {
      onMaterial: () => undefined,
      onHardware: () => undefined
    })
  )
  assert.equal(html.includes('radiogroup'), false)
  assert.equal(/\bContinue\b/.test(html), false)
  assert.match(html, /Private Key \/ Seed Phrase/)
  assert.match(html, /Hardware key/)
  assert.equal(html.match(/data-chevron="right"/g)?.length, 2)
})

test('generated phrase keeps the blur mask and pins copy above continue', () => {
  const words = Array.from({ length: 24 }, (_, index) => `word${index}`)
  const hidden = markup(
    createElement(AccessKeyPhraseBackup, {
      label: '',
      words,
      revealed: false,
      saved: false,
      onLabel: () => undefined,
      onRevealed: () => undefined,
      onSaved: () => undefined,
      onCopy: () => undefined,
      onContinue: () => undefined
    })
  )
  const footerAt = hidden.indexOf('data-slot="phrase-footer"')
  const grid = hidden.slice(0, footerAt)
  const footer = hidden.slice(footerAt)
  assert.ok(footerAt > hidden.indexOf('data-slot="phrase-grid"'))
  assert.match(grid, /overflow-y-auto/)
  assert.match(grid, /blur-\[5px\]/)
  assert.match(grid, />word23</)
  assert.equal(grid.includes('------'), false)
  assert.equal(grid.includes('>Copy<'), false)
  assert.equal(grid.includes('>Reveal<'), false)
  assert.match(grid, /aria-label="Reveal secret"/)
  assert.match(footer, />Copy</)
  assert.match(footer, /saved them/)
  assert.match(footer, />Continue</)
  assert.match(footer, /bg-black\/50/)
  assert.match(hidden, /Access Key Label/)
  assert.match(hidden, /Secret Recovery Phrase/)
  assert.match(hidden, /placeholder="Enter a label for this access key"/)
  assert.equal(hidden.includes('Key #'), false)
  assert.match(hidden, /value=""/)

  const revealed = markup(
    createElement(AccessKeyPhraseBackup, {
      label: 'Desk',
      words: ['huge', 'ethics'],
      revealed: true,
      saved: true,
      onLabel: () => undefined,
      onRevealed: () => undefined,
      onSaved: () => undefined,
      onCopy: () => undefined,
      onContinue: () => undefined
    })
  )
  assert.equal(revealed.includes('blur-[5px]'), false)
  assert.match(revealed, /aria-label="Hide secret"/)
  assert.equal(revealed.includes('Reveal secret'), false)
  assert.equal(revealed.includes('bg-black/50'), false)
  assert.match(revealed, /value="Desk"/)
})

test('phrase confirmation drops the cell ordinal and keeps the selected-words box', () => {
  const huge = { optionId: 3, word: 'huge' }
  const ethics = { optionId: 10, word: 'ethics' }
  const html = markup(
    createElement(AccessKeyPhraseConfirm, {
      first: '4th',
      second: '11th',
      choices: [huge, ethics],
      selected: [huge],
      selectedPositions: ['4th'],
      errorMessage: null,
      busy: false,
      onToggle: () => undefined,
      onSubmit: () => undefined
    })
  )
  const footerAt = html.indexOf('data-slot="confirm-footer"')
  const choices = html.slice(0, footerAt)
  const footer = html.slice(footerAt)
  assert.match(choices, /text-primary">4th</)
  assert.match(choices, /text-primary">11th</)
  assert.match(choices, /overflow-y-auto/)
  const pressed = choices.match(/<button[^>]*aria-pressed="true"[^>]*>[\s\S]*?<\/button>/)
  assert.ok(pressed)
  assert.match(pressed[0], /border-primary/)
  assert.match(pressed[0], /bg-primary\/10/)
  assert.match(pressed[0], />huge</)
  assert.equal(pressed[0].includes('4th'), false)
  const plain = choices.match(/<button[^>]*aria-pressed="false"[^>]*>[\s\S]*?<\/button>/)
  assert.ok(plain)
  assert.match(plain[0], /border-white\/15/)
  assert.equal(plain[0].includes('border-primary'), false)
  assert.equal(choices.includes('Selected words:'), false)
  assert.match(footer, /Selected words:/)
  assert.match(footer, /4th: huge/)
  assert.match(footer, />Add</)
  assert.match(footer, /bg-black\/50/)
})

test('phrase confirmation keeps the add button disabled while the request is in progress', () => {
  const huge = { optionId: 3, word: 'huge' }
  const ethics = { optionId: 10, word: 'ethics' }
  const html = markup(
    createElement(AccessKeyPhraseConfirm, {
      first: '5th',
      second: '14th',
      choices: [huge, ethics],
      selected: [huge, ethics],
      selectedPositions: ['5th', '14th'],
      errorMessage: null,
      busy: true,
      onToggle: () => undefined,
      onSubmit: () => undefined
    })
  )
  const footer = html.slice(html.indexOf('data-slot="confirm-footer"'))
  const addButton = footer.slice(footer.lastIndexOf('<button'))
  assert.match(addButton, /disabled/)
  assert.match(addButton, /aria-busy="true"/)
  assert.match(addButton, />Add</)
  assert.match(footer, /bg-black\/50/)
})

test('an empty access key label is not stored', async () => {
  const writes: string[] = []
  assert.equal(
    await rememberCreatedAccessKeyLabel('   ', async label => {
      writes.push(label)
    }),
    false
  )
  assert.deepEqual(writes, [])
  assert.equal(
    await rememberCreatedAccessKeyLabel('  Desk  ', async label => {
      writes.push(label)
    }),
    true
  )
  assert.deepEqual(writes, ['Desk'])
})

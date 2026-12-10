import test from 'node:test'
import assert from 'node:assert/strict'
import { WALLET_LOCALES } from '../../../../src/popup/i18n/locale.ts'
import { onboardingMessages } from '../../../../src/popup/i18n/onboarding-messages.ts'
import {
  isNearAccountNamePrefix,
  nearAccountNamePrefixValidation,
  defaultNearDiscoverySelection,
  nearDiscoveryAccountSubtitle,
  nearDiscoveryEmptyView,
  nearDiscoveryRowView,
  nearNamedAccountErrorView,
  nearNamedAccountSubmitState,
  nextNearDiscoverySelection,
  shouldOfferNearAccountKind
} from '../../../../src/popup/components/near/near-account-ui-model.ts'

const ONE_NEAR = `1${'0'.repeat(24)}`
const ONE_AND_A_HALF_NEAR = `15${'0'.repeat(23)}`
const IMPLICIT_ID = '0123456789abcdef'.repeat(4)

test('the selector is offered only for the confirmed NEAR flows', () => {
  assert.equal(
    shouldOfferNearAccountKind({
      nearChainSelected: true,
      flow: 'create',
      networkMode: 'mainnet'
    }),
    true
  )
  assert.equal(
    shouldOfferNearAccountKind({
      nearChainSelected: true,
      flow: 'create',
      networkMode: 'testnet'
    }),
    false
  )
  assert.equal(
    shouldOfferNearAccountKind({
      nearChainSelected: false,
      flow: 'create',
      networkMode: 'mainnet'
    }),
    false
  )
  assert.equal(
    shouldOfferNearAccountKind({
      nearChainSelected: true,
      flow: 'import',
      networkMode: 'mainnet'
    }),
    true
  )
  assert.equal(
    shouldOfferNearAccountKind({
      nearChainSelected: true,
      flow: 'import',
      networkMode: 'testnet'
    }),
    true
  )
  assert.equal(
    shouldOfferNearAccountKind({
      nearChainSelected: false,
      flow: 'import',
      networkMode: 'testnet'
    }),
    false
  )
})

test('a NEAR name prefix is 2 to 32 letters or numbers, with separators only between them', () => {
  assert.equal(nearAccountNamePrefixValidation(''), 'empty')
  assert.equal(isNearAccountNamePrefix(''), false)

  for (const prefix of ['ab', 'a0', 'a-b', 'a_b', 'a-b_c', 'alice', 'a'.repeat(32)]) {
    assert.equal(isNearAccountNamePrefix(prefix), true, prefix)
    assert.equal(nearAccountNamePrefixValidation(prefix), 'valid', prefix)
  }

  for (const prefix of [
    'a',
    'a'.repeat(33),
    'Alice',
    'a.b',
    'a b',
    '-ab',
    'ab-',
    '_ab',
    'ab_',
    'a--b',
    'a__b',
    'a_-b',
    'a-_b',
    'alice.near',
    'a.near'
  ]) {
    assert.equal(isNearAccountNamePrefix(prefix), false, prefix)
    assert.equal(nearAccountNamePrefixValidation(prefix), 'invalid', prefix)
  }
})

test('the create button stays disabled until the name is available', () => {
  assert.equal(
    nearNamedAccountSubmitState({
      validation: 'valid',
      availability: 'idle',
      phase: 'idle'
    }).disabled,
    true
  )
  assert.deepEqual(
    nearNamedAccountSubmitState({
      validation: 'valid',
      availability: 'available',
      phase: 'idle'
    }),
    { disabled: false, loading: false, labelKey: 'nearCreateAccount' }
  )
  assert.equal(
    nearNamedAccountSubmitState({
      validation: 'empty',
      availability: 'available',
      phase: 'idle'
    }).disabled,
    true
  )
  assert.equal(
    nearNamedAccountSubmitState({
      validation: 'invalid',
      availability: 'available',
      phase: 'idle'
    }).disabled,
    true
  )
  assert.equal(
    nearNamedAccountSubmitState({
      validation: 'valid',
      availability: 'checking',
      phase: 'idle'
    }).disabled,
    true
  )
  assert.equal(
    nearNamedAccountSubmitState({
      validation: 'valid',
      availability: 'taken',
      phase: 'idle'
    }).disabled,
    true
  )
  assert.deepEqual(
    nearNamedAccountSubmitState({
      validation: 'valid',
      availability: 'available',
      phase: 'creating'
    }),
    { disabled: true, loading: true, labelKey: 'nearCreatingAccount' }
  )
  assert.deepEqual(
    nearNamedAccountSubmitState({
      validation: 'valid',
      availability: 'available',
      phase: 'confirming'
    }),
    { disabled: true, loading: true, labelKey: 'nearConfirmingAccount' }
  )
})

test('named-account failures explain the result and retry only a repeatable request', () => {
  assert.equal(nearNamedAccountErrorView(null, 'idle'), null)
  assert.equal(nearNamedAccountErrorView(null, 'available'), null)
  assert.deepEqual(nearNamedAccountErrorView(null, 'taken'), {
    messageKey: 'nearNameTaken',
    retry: false
  })
  assert.deepEqual(nearNamedAccountErrorView('taken', 'idle'), {
    messageKey: 'nearNameTaken',
    retry: false
  })
  assert.deepEqual(nearNamedAccountErrorView('rejected', 'available'), {
    messageKey: 'nearNameRejected',
    retry: false
  })
  assert.deepEqual(nearNamedAccountErrorView('unavailable', 'available'), {
    messageKey: 'nearNameUnavailable',
    retry: true
  })
  assert.deepEqual(nearNamedAccountErrorView('timeout', 'taken'), {
    messageKey: 'nearConfirmTimeout',
    retry: true
  })
})

test('discovery empty actions follow the flow, network, and key', () => {
  assert.deepEqual(
    nearDiscoveryEmptyView({
      flow: 'mnemonic',
      keyScheme: 'ed25519',
      networkMode: 'mainnet',
      truncated: false
    }),
    {
      messageKey: 'nearDiscoveryEmptyEd25519',
      showCreateNamed: true,
      showUseImplicit: true,
      showTruncation: false
    }
  )
  assert.deepEqual(
    nearDiscoveryEmptyView({
      flow: 'mnemonic',
      keyScheme: 'ed25519',
      networkMode: 'testnet',
      truncated: true
    }),
    {
      messageKey: 'nearDiscoveryEmptyEd25519',
      showCreateNamed: false,
      showUseImplicit: true,
      showTruncation: true
    }
  )
  const mnemonicMlDsa = nearDiscoveryEmptyView({
    flow: 'mnemonic',
    keyScheme: 'ml-dsa-65',
    networkMode: 'mainnet',
    truncated: false
  })
  assert.equal(mnemonicMlDsa.showCreateNamed, true)
  assert.equal(mnemonicMlDsa.showUseImplicit, true)
  assert.equal(mnemonicMlDsa.messageKey, 'nearDiscoveryEmptyEd25519')
  for (const flow of ['private-key', 'ledger']) {
    const ed25519 = nearDiscoveryEmptyView({
      flow,
      keyScheme: 'ed25519',
      networkMode: 'mainnet',
      truncated: false
    })
    assert.equal(ed25519.showCreateNamed, false, flow)
    assert.equal(ed25519.showUseImplicit, true, flow)
    assert.equal(ed25519.messageKey, 'nearDiscoveryEmptyEd25519', flow)

    const mlDsa = nearDiscoveryEmptyView({
      flow,
      keyScheme: 'ml-dsa-65',
      networkMode: 'mainnet',
      truncated: false
    })
    assert.equal(mlDsa.showCreateNamed, false, flow)
    assert.equal(mlDsa.showUseImplicit, false, flow)
    assert.equal(mlDsa.messageKey, 'nearDiscoveryEmptyMlDsa', flow)
  }
})

test('discovery rows show the account, key labels, and balance without using full access', () => {
  const named = nearDiscoveryRowView(account())
  assert.equal(named.title, 'alice-example-account.near')
  assert.equal(named.primaryText, 'alice-example-account.near')
  assert.equal(named.primaryLabelKey, null)
  assert.equal(named.secondaryText, null)
  assert.equal(named.disabled, false)
  assert.deepEqual(named.keyLabelKeys, ['nearKeyEd25519'])
  assert.deepEqual(named.balance, { status: 'amount', text: '1 NEAR' })

  const implicit = nearDiscoveryRowView(
    account({ accountId: IMPLICIT_ID, kind: 'implicit', balanceYocto: ONE_AND_A_HALF_NEAR })
  )
  assert.equal(implicit.primaryText, null)
  assert.equal(implicit.primaryLabelKey, 'nearImplicitAccount')
  assert.equal(implicit.secondaryText, '012345...abcdef')
  assert.equal(implicit.title, IMPLICIT_ID)
  assert.deepEqual(implicit.balance, { status: 'amount', text: '1.5 NEAR' })

  const labels = nearDiscoveryRowView(account({ keySchemes: ['ml-dsa-65', 'ed25519', 'ed25519'] }))
  assert.deepEqual(labels.keyLabelKeys, ['nearKeyEd25519', 'nearKeyMlDsa65'])

  assert.deepEqual(nearDiscoveryRowView(account({ balanceState: 'loading' })).balance, {
    status: 'loading'
  })
  assert.deepEqual(
    nearDiscoveryRowView(account({ balanceState: 'error', balanceYocto: ONE_NEAR })).balance,
    { status: 'error' }
  )
  assert.deepEqual(nearDiscoveryRowView(account({ balanceYocto: null })).balance, {
    status: 'amount',
    text: '—'
  })
  assert.deepEqual(nearDiscoveryRowView(account({ balanceYocto: '0' })).balance, {
    status: 'amount',
    text: '0 NEAR'
  })
  assert.deepEqual(nearDiscoveryRowView(account({ balanceYocto: 'not-a-balance' })).balance, {
    status: 'amount',
    text: '—'
  })
  assert.deepEqual(nearDiscoveryRowView(account({ balanceYocto: '1' })).balance, {
    status: 'amount',
    text: '<0.000001 NEAR'
  })

  const imported = nearDiscoveryRowView(account({ alreadyImported: true, balanceState: 'loading' }))
  assert.equal(imported.disabled, true)
  assert.deepEqual(imported.balance, { status: 'added' })
  assert.deepEqual(
    nearDiscoveryRowView(account()),
    nearDiscoveryRowView(account({ fullAccess: false }))
  )
})

test('discovery subtitles keep short ids and truncate long ids', () => {
  const named = 'alice-example-account.near'
  assert.equal(nearDiscoveryAccountSubtitle('jimmygu.near'), 'jimmygu.near')
  assert.equal(nearDiscoveryAccountSubtitle('a'.repeat(22)), 'a'.repeat(22))
  assert.equal(nearDiscoveryAccountSubtitle(named), 'alice-exampl…count.near')
  assert.equal(
    nearDiscoveryAccountSubtitle(IMPLICIT_ID),
    `${IMPLICIT_ID.slice(0, 12)}…${IMPLICIT_ID.slice(-10)}`
  )
})

test('named discovery rows are selected before an implicit account', () => {
  assert.deepEqual(
    defaultNearDiscoverySelection([
      { accountId: 'alice.near', kind: 'named', alreadyImported: false },
      { accountId: 'b'.repeat(64), kind: 'implicit', alreadyImported: false }
    ]),
    ['alice.near']
  )
  assert.deepEqual(
    defaultNearDiscoverySelection([
      { accountId: 'alice.near', kind: 'named', alreadyImported: true },
      { accountId: 'b'.repeat(64), kind: 'implicit', alreadyImported: false }
    ]),
    ['b'.repeat(64)]
  )
  assert.deepEqual(defaultNearDiscoverySelection([]), [])
})

test('imported discovery rows cannot be selected', () => {
  const imported = { accountId: 'alice.near', alreadyImported: true }
  const open = { accountId: 'bob.near', alreadyImported: false }
  assert.deepEqual(nextNearDiscoverySelection('single', [], imported), [])
  assert.deepEqual(nextNearDiscoverySelection('multi', ['bob.near'], imported), ['bob.near'])
  assert.deepEqual(nextNearDiscoverySelection('single', [], open), ['bob.near'])
  assert.deepEqual(nextNearDiscoverySelection('single', ['bob.near'], open), ['bob.near'])
  assert.deepEqual(nextNearDiscoverySelection('multi', [], open), ['bob.near'])
  assert.deepEqual(nextNearDiscoverySelection('multi', ['bob.near'], open), [])
  assert.deepEqual(
    nextNearDiscoverySelection('multi', ['alice.near'], {
      accountId: 'bob.near',
      alreadyImported: false
    }),
    ['alice.near', 'bob.near']
  )
})

test('onboarding catalogs contain the NEAR account copy in en, ko, and zh-TW', () => {
  assert.deepEqual([...WALLET_LOCALES], ['en', 'ko', 'zh-TW'])
  const english = {
    nearAccountKindLabel: 'NEAR account',
    nearAccountKindNamed: 'A readable name like alice.near',
    nearAccountKindImplicit: 'A 64-character address',
    nearDiscoveryAccounts: 'NEAR accounts',
    nearImplicitAccount: 'Implicit',
    nearAdded: 'Added',
    nearKeyEd25519: 'Ed25519',
    nearKeyMlDsa65: 'ML-DSA-65',
    nearDiscoveryTruncated: 'More than 32 accounts were found. Showing the first 32.',
    nearDiscoveryEmptyMlDsa: 'No NEAR account uses this key.',
    nearDiscoveryEmptyEd25519: 'No named NEAR account was found.',
    nearCreateNamedAccount: 'Create Named account',
    nearUseImplicitAccount: 'Use implicit account',
    nearNameInvalid:
      'Use 2 to 32 lowercase letters or numbers. Hyphens and underscores must sit between characters.',
    nearNameAvailable: '{account} is available.',
    nearNameTaken: 'Account name already exists',
    nearSuggestName: 'Suggest another name',
    nearNameRejected: 'NEAR rejected this name.',
    nearNameUnavailable: 'Account service is unavailable.',
    nearConfirmTimeout: 'Confirmation on NEAR timed out.',
    nearCreateAccount: 'Create account',
    nearCreatingAccount: 'Creating account',
    nearConfirmingAccount: 'Confirming on NEAR',
    nearUseImplicitInstead: 'Use an implicit account instead',
    nearCheckingAvailability: 'Checking availability',
    nearBalanceUnavailable: 'Balance unavailable',
    nearKeyUnsupported: 'Set an Ed25519 key as primary to use this feature'
  }
  const sameInEveryLocale = new Set(['nearKeyEd25519', 'nearKeyMlDsa65'])
  for (const [key, text] of Object.entries(english)) {
    const catalog = onboardingMessages[key]
    assert.equal(catalog.length, 3, key)
    assert.equal(catalog[0], text, key)
    assert.ok(catalog[1].length > 0, key)
    assert.ok(catalog[2].length > 0, key)
    if (!sameInEveryLocale.has(key)) {
      assert.notEqual(catalog[1], text, key)
      assert.notEqual(catalog[2], text, key)
    }
  }
})

function account(overrides = {}) {
  return {
    accountId: 'alice-example-account.near',
    kind: 'named',
    balanceYocto: ONE_NEAR,
    keySchemes: ['ed25519'],
    fullAccess: true,
    alreadyImported: false,
    balanceState: 'ready',
    ...overrides
  }
}

import test from 'node:test'
import assert from 'node:assert/strict'
import { WALLET_LOCALES } from '../../../../src/i18n/locale.ts'
import { onboardingMessages } from '../../../../src/i18n/messages/onboarding.ts'
import {
  isNearAccountNamePrefix,
  nearAccountNamePrefixValidation,
  defaultNearDiscoverySelection,
  nearDiscoveryAccountSubtitle,
  nearDiscoveryEmptyView,
  nearDiscoveryRowView,
  nearCalculatedImplicitAddress,
  nearImportPageAction,
  nearImportPageButtonKey,
  nearImportPageView,
  nearImportRequestsImplicitCreation,
  nearNamedAccountErrorView,
  nearNamedAccountSubmitState,
  nearPrivateKeyOpenTarget,
  nearOpenImportedAccountText,
  importAccountsDuplicatePreview,
  nextNearDiscoverySelection,
  resolvePrivateKeyNearImport,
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
    kind: 'i18n',
    messageKey: 'nearNameTaken',
    retry: false
  })
  assert.deepEqual(nearNamedAccountErrorView('taken', 'idle'), {
    kind: 'i18n',
    messageKey: 'nearNameTaken',
    retry: false
  })
  assert.deepEqual(nearNamedAccountErrorView('rejected', 'available'), {
    kind: 'i18n',
    messageKey: 'nearNameRejected',
    retry: false
  })
  assert.deepEqual(nearNamedAccountErrorView('unavailable', 'available'), {
    kind: 'i18n',
    messageKey: 'nearNameUnavailable',
    retry: true
  })
  assert.deepEqual(nearNamedAccountErrorView('timeout', 'taken'), {
    kind: 'i18n',
    messageKey: 'nearConfirmTimeout',
    retry: true
  })
  assert.deepEqual(
    nearNamedAccountErrorView('rejected', 'available', 'invalid ed25519 public key'),
    {
      kind: 'server',
      text: 'invalid ed25519 public key',
      retry: false
    }
  )
  assert.deepEqual(
    nearNamedAccountErrorView('unavailable', 'available', 'Per-minute request limit exceeded'),
    {
      kind: 'server',
      text: 'Per-minute request limit exceeded',
      retry: true
    }
  )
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
      titleKey: null,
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
      titleKey: null,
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
  assert.equal(mnemonicMlDsa.titleKey, null)
  for (const keyScheme of ['ed25519', 'ml-dsa-65']) {
    const empty = nearDiscoveryEmptyView({
      flow: 'private-key',
      keyScheme,
      networkMode: 'mainnet',
      truncated: false
    })
    assert.equal(empty.titleKey, 'nearDiscoveryEmptyPrivateKeyTitle', keyScheme)
    assert.equal(empty.messageKey, 'nearDiscoveryEmptyPrivateKey', keyScheme)
    assert.equal(empty.showCreateNamed, false, keyScheme)
    assert.equal(empty.showUseImplicit, false, keyScheme)
  }
  const ledgerEd25519 = nearDiscoveryEmptyView({
    flow: 'ledger',
    keyScheme: 'ed25519',
    networkMode: 'mainnet',
    truncated: false
  })
  assert.equal(ledgerEd25519.titleKey, null)
  assert.equal(ledgerEd25519.showCreateNamed, false)
  assert.equal(ledgerEd25519.showUseImplicit, true)
  assert.equal(ledgerEd25519.messageKey, 'nearDiscoveryEmptyEd25519')
  const ledgerMlDsa = nearDiscoveryEmptyView({
    flow: 'ledger',
    keyScheme: 'ml-dsa-65',
    networkMode: 'mainnet',
    truncated: false
  })
  assert.equal(ledgerMlDsa.titleKey, null)
  assert.equal(ledgerMlDsa.showCreateNamed, false)
  assert.equal(ledgerMlDsa.showUseImplicit, false)
  assert.equal(ledgerMlDsa.messageKey, 'nearDiscoveryEmptyMlDsa')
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
  assert.equal(imported.hintKey, null)
  assert.deepEqual(imported.balance, { status: 'added' })
  assert.equal(nearDiscoveryRowView(account()).disabled, false)
  assert.equal(nearDiscoveryRowView(account()).hintKey, null)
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
      {
        accountId: 'alice.near',
        kind: 'named',
        alreadyImported: false,
        fullAccess: true,
        balanceYocto: ONE_NEAR
      },
      {
        accountId: 'b'.repeat(64),
        kind: 'implicit',
        alreadyImported: false,
        fullAccess: true,
        balanceYocto: ONE_NEAR
      }
    ]),
    ['alice.near']
  )
  assert.deepEqual(
    defaultNearDiscoverySelection([
      {
        accountId: 'alice.near',
        kind: 'named',
        alreadyImported: true,
        fullAccess: true,
        balanceYocto: ONE_NEAR
      },
      {
        accountId: 'b'.repeat(64),
        kind: 'implicit',
        alreadyImported: false,
        fullAccess: true,
        balanceYocto: ONE_NEAR
      }
    ]),
    ['b'.repeat(64)]
  )
  assert.deepEqual(defaultNearDiscoverySelection([]), [])
})

test('a removed private key stays listed and cannot be selected', () => {
  const removed = nearDiscoveryRowView(account({ fullAccess: false, balanceYocto: ONE_NEAR }))
  assert.equal(removed.disabled, true)
  assert.equal(removed.hintKey, 'nearPrivateKeyRemoved')
  assert.deepEqual(removed.balance, { status: 'amount', text: '1 NEAR' })

  const zero = nearDiscoveryRowView(account({ fullAccess: false, balanceYocto: '0' }))
  assert.equal(zero.disabled, true)
  assert.equal(zero.hintKey, 'nearPrivateKeyRemoved')
  assert.deepEqual(zero.balance, { status: 'amount', text: '0 NEAR' })

  const live = nearDiscoveryRowView(account({ fullAccess: true, balanceYocto: ONE_NEAR }))
  assert.equal(live.disabled, false)
  assert.equal(live.hintKey, null)

  const missing = nearDiscoveryRowView(account({ fullAccess: false, balanceYocto: null }))
  assert.equal(missing.disabled, true)
  assert.equal(missing.hintKey, null)
  assert.deepEqual(missing.balance, { status: 'amount', text: '—' })

  const imported = nearDiscoveryRowView(
    account({ alreadyImported: true, fullAccess: false, balanceYocto: ONE_NEAR })
  )
  assert.equal(imported.disabled, true)
  assert.equal(imported.hintKey, null)
  assert.deepEqual(imported.balance, { status: 'added' })

  const removedAccount = {
    accountId: 'alice.near',
    kind: 'named',
    alreadyImported: false,
    fullAccess: false,
    balanceYocto: '0'
  }
  const openAccount = {
    accountId: 'b'.repeat(64),
    kind: 'implicit',
    alreadyImported: false,
    fullAccess: true,
    balanceYocto: ONE_NEAR
  }
  const missingAccount = {
    accountId: 'c'.repeat(64),
    kind: 'implicit',
    alreadyImported: false,
    fullAccess: false,
    balanceYocto: null
  }
  assert.deepEqual(defaultNearDiscoverySelection([removedAccount, openAccount]), ['b'.repeat(64)])
  assert.deepEqual(defaultNearDiscoverySelection([missingAccount]), [])
  assert.deepEqual(nextNearDiscoverySelection('single', [], removedAccount), [])
  assert.deepEqual(nextNearDiscoverySelection('single', [], missingAccount), [])
  assert.deepEqual(nextNearDiscoverySelection('single', [], openAccount), ['b'.repeat(64)])
  assert.deepEqual(nextNearDiscoverySelection('multi', ['bob.near'], removedAccount), ['bob.near'])
  assert.deepEqual(nextNearDiscoverySelection('multi', ['bob.near'], missingAccount), ['bob.near'])
})

test('nextNearDiscoverySelection does not select an already-imported account', () => {
  const imported = { accountId: 'alice.near', alreadyImported: true }
  assert.deepEqual(nextNearDiscoverySelection('multi', [], imported), [])
  assert.deepEqual(nextNearDiscoverySelection('single', [], imported), [])
  assert.deepEqual(nextNearDiscoverySelection('single', ['alice.near'], imported), ['alice.near'])
})

test('nearPrivateKeyOpenTarget is set only for one already imported account with both ids', () => {
  const openTarget = nearPrivateKeyOpenTarget
  const added = {
    accountId: 'alice.near',
    kind: 'named',
    alreadyImported: true,
    existingWalletId: 'wallet-1',
    existingAccountId: 'account-1'
  }
  assert.deepEqual(openTarget([added]), {
    walletId: 'wallet-1',
    accountId: 'account-1',
    label: 'alice.near'
  })
  assert.equal(openTarget([]), null)
  assert.equal(openTarget([added, { ...added, accountId: 'bob.near' }]), null)
  assert.equal(openTarget([{ ...added, alreadyImported: false }]), null)
  assert.equal(openTarget([{ ...added, existingWalletId: '' }]), null)
  assert.equal(openTarget([{ ...added, existingAccountId: '' }]), null)
  assert.equal(
    openTarget([
      added,
      {
        accountId: 'b'.repeat(64),
        kind: 'implicit',
        alreadyImported: true,
        existingWalletId: 'wallet-2',
        existingAccountId: 'account-2'
      }
    ]),
    null
  )
  assert.deepEqual(resolvePrivateKeyNearImport([added]), {
    type: 'adopt',
    walletId: 'wallet-1',
    accountId: 'account-1'
  })
  assert.deepEqual(
    resolvePrivateKeyNearImport([
      {
        accountId: 'alice.near',
        kind: 'named',
        alreadyImported: true,
        existingWalletId: 'wallet:mnemonic:1',
        existingAccountId: 'account-1'
      },
      {
        accountId: 'b'.repeat(64),
        kind: 'implicit',
        alreadyImported: false
      }
    ]),
    { type: 'import', accountIds: ['b'.repeat(64)] }
  )
  assert.deepEqual(
    resolvePrivateKeyNearImport([
      {
        accountId: 'alice.near',
        kind: 'named',
        alreadyImported: true,
        existingWalletId: 'wallet:mnemonic:1',
        existingAccountId: 'account-1'
      }
    ]),
    { type: 'adopt', walletId: 'wallet:mnemonic:1', accountId: 'account-1' }
  )
})

test('a repeated phrase shows the imported NEAR account and blocks import', () => {
  const implicit = 'a'.repeat(64)
  const imported = importAccountsDuplicatePreview({
    matched: true,
    nearAccountId: 'quan001.near',
    nearAddress: implicit
  })
  assert.deepEqual(imported, {
    showAccountTitle: false,
    nearAddress: 'quan001.near',
    continueBlocked: true
  })
  assert.notEqual(imported.nearAddress, 'Account 1')
  const derived = importAccountsDuplicatePreview({
    matched: true,
    nearAccountId: null,
    nearAddress: implicit
  })
  assert.deepEqual(derived, {
    showAccountTitle: false,
    nearAddress: implicit,
    continueBlocked: true
  })
  assert.notEqual(derived.nearAddress, 'Account 1')
  assert.deepEqual(
    importAccountsDuplicatePreview({ matched: false, nearAccountId: null, nearAddress: implicit }),
    { showAccountTitle: true, nearAddress: implicit, continueBlocked: false }
  )
})

test('the open-account link shortens an implicit address and keeps a named account', () => {
  assert.equal(nearOpenImportedAccountText('a'.repeat(64)), 'aaaaaa...aaaaaa')
  assert.equal(nearOpenImportedAccountText('alice.near'), 'alice.near')
})

test('imported discovery rows cannot be selected', () => {
  const imported = {
    accountId: 'alice.near',
    alreadyImported: true,
    fullAccess: true,
    balanceYocto: ONE_NEAR
  }
  const open = {
    accountId: 'bob.near',
    alreadyImported: false,
    fullAccess: true,
    balanceYocto: ONE_NEAR
  }
  assert.deepEqual(nextNearDiscoverySelection('single', [], imported), [])
  assert.deepEqual(nextNearDiscoverySelection('multi', ['bob.near'], imported), ['bob.near'])
  assert.deepEqual(nextNearDiscoverySelection('single', [], open), ['bob.near'])
  assert.deepEqual(nextNearDiscoverySelection('single', ['bob.near'], open), ['bob.near'])
  assert.deepEqual(nextNearDiscoverySelection('multi', [], open), ['bob.near'])
  assert.deepEqual(nextNearDiscoverySelection('multi', ['bob.near'], open), [])
  assert.deepEqual(nextNearDiscoverySelection('multi', ['alice.near'], open), [
    'alice.near',
    'bob.near'
  ])
})

test('an imported mnemonic chooses a name, an existing account, or its implicit address on one page', () => {
  const blank = nearImportPageView({
    network: 'mainnet',
    implicitAddress: IMPLICIT_ID,
    implicitExists: false,
    implicitBalanceYocto: '0',
    implicitBalanceState: 'ready',
    implicitAlreadyImported: false,
    implicitEd25519FullAccess: null,
    namedAccounts: [],
    boundImplicitAccounts: [],
    truncated: false
  })
  assert.equal(blank.showCreateNamed, true)
  assert.deepEqual(blank.defaultSelection, { type: 'create-named' })
  assert.equal(blank.rows[0]?.labelKey, 'nearAccountKindNamed')
  assert.equal(blank.rows[1]?.selection.type, 'implicit')
  assert.deepEqual(blank.rows[1]?.balance, { status: 'amount', text: '0 NEAR' })
  assert.equal(
    nearImportPageButtonKey(
      nearImportPageAction({
        selection: { type: 'create-named' },
        implicitExists: false,
        implicitBalanceReady: true
      })
    ),
    'nearCreateAccount'
  )
  assert.equal(
    nearImportPageButtonKey(
      nearImportPageAction({
        selection: { type: 'implicit' },
        implicitExists: false,
        implicitBalanceReady: true
      })
    ),
    'nearCreateAccount'
  )

  const implicitOnly = nearImportPageView({
    network: 'mainnet',
    implicitAddress: IMPLICIT_ID,
    implicitExists: true,
    implicitBalanceYocto: ONE_NEAR,
    implicitBalanceState: 'ready',
    implicitAlreadyImported: false,
    implicitEd25519FullAccess: true,
    namedAccounts: [],
    boundImplicitAccounts: [],
    truncated: false
  })
  assert.equal(implicitOnly.showCreateNamed, true)
  assert.deepEqual(implicitOnly.defaultSelection, { type: 'create-named' })
  assert.equal(implicitOnly.rows[1]?.balance?.status, 'amount')
  assert.match(implicitOnly.rows[1]?.balance?.text ?? '', /NEAR$/)
  assert.equal(
    nearImportPageButtonKey(
      nearImportPageAction({
        selection: { type: 'implicit' },
        implicitExists: true,
        implicitBalanceReady: true
      })
    ),
    'continue'
  )

  const namedOnly = nearImportPageView({
    network: 'mainnet',
    implicitAddress: IMPLICIT_ID,
    implicitExists: false,
    implicitBalanceYocto: '0',
    implicitBalanceState: 'ready',
    implicitAlreadyImported: false,
    implicitEd25519FullAccess: null,
    namedAccounts: [
      {
        accountId: 'alice.near',
        balanceYocto: ONE_NEAR,
        alreadyImported: false,
        balanceState: 'ready'
      }
    ],
    boundImplicitAccounts: [],
    truncated: false
  })
  assert.equal(namedOnly.showCreateNamed, false)
  assert.deepEqual(namedOnly.defaultSelection, { type: 'named', accountId: 'alice.near' })
  assert.deepEqual(
    namedOnly.rows.map(row => row.accountId),
    ['alice.near', IMPLICIT_ID]
  )
  assert.equal(
    nearImportPageButtonKey(
      nearImportPageAction({
        selection: { type: 'named', accountId: 'alice.near' },
        implicitExists: false,
        implicitBalanceReady: true
      })
    ),
    'continue'
  )

  const many = nearImportPageView({
    network: 'mainnet',
    implicitAddress: IMPLICIT_ID,
    implicitExists: true,
    implicitBalanceYocto: ONE_NEAR,
    implicitBalanceState: 'ready',
    implicitAlreadyImported: false,
    implicitEd25519FullAccess: true,
    namedAccounts: [
      {
        accountId: 'alice.near',
        balanceYocto: ONE_NEAR,
        alreadyImported: true,
        balanceState: 'ready'
      },
      {
        accountId: 'bob.near',
        balanceYocto: ONE_AND_A_HALF_NEAR,
        alreadyImported: false,
        balanceState: 'ready'
      },
      {
        accountId: 'carol.near',
        balanceYocto: '0',
        alreadyImported: false,
        balanceState: 'ready'
      }
    ],
    boundImplicitAccounts: [],
    truncated: true
  })
  assert.equal(many.showCreateNamed, false)
  assert.equal(many.truncated, true)
  assert.deepEqual(many.defaultSelection, { type: 'named', accountId: 'bob.near' })
  assert.equal(many.rows[0]?.disabled, true)
  assert.deepEqual(many.rows[0]?.balance, { status: 'added' })
  assert.deepEqual(
    many.rows.map(row => row.accountId),
    ['alice.near', 'bob.near', 'carol.near', IMPLICIT_ID]
  )

  const noneSelectable = nearImportPageView({
    network: 'mainnet',
    implicitAddress: IMPLICIT_ID,
    implicitExists: true,
    implicitBalanceYocto: ONE_NEAR,
    implicitBalanceState: 'ready',
    implicitAlreadyImported: true,
    implicitEd25519FullAccess: false,
    namedAccounts: [
      {
        accountId: 'alice.near',
        balanceYocto: ONE_NEAR,
        alreadyImported: true,
        balanceState: 'ready'
      }
    ],
    boundImplicitAccounts: [],
    truncated: false
  })
  assert.equal(noneSelectable.showCreateNamed, false)
  assert.equal(noneSelectable.defaultSelection, null)
  assert.equal(
    noneSelectable.rows.every(row => row.disabled),
    true
  )

  const failedBalance = nearImportPageView({
    network: 'mainnet',
    implicitAddress: IMPLICIT_ID,
    implicitExists: false,
    implicitBalanceYocto: null,
    implicitBalanceState: 'error',
    implicitAlreadyImported: false,
    implicitEd25519FullAccess: null,
    namedAccounts: [
      {
        accountId: 'alice.near',
        balanceYocto: null,
        alreadyImported: false,
        balanceState: 'error'
      }
    ],
    boundImplicitAccounts: [],
    truncated: false
  })
  assert.equal(failedBalance.rows[0]?.balance?.status, 'error')
  assert.equal(failedBalance.rows[1]?.balance?.status, 'error')
  assert.equal(
    nearImportPageAction({
      selection: { type: 'implicit' },
      implicitExists: false,
      implicitBalanceReady: false
    }),
    null
  )

  const testnet = nearImportPageView({
    network: 'testnet',
    implicitAddress: IMPLICIT_ID,
    implicitExists: false,
    implicitBalanceYocto: '0',
    implicitBalanceState: 'ready',
    implicitAlreadyImported: false,
    implicitEd25519FullAccess: null,
    namedAccounts: [],
    boundImplicitAccounts: [],
    truncated: false
  })
  assert.equal(testnet.showCreateNamed, false)
  assert.deepEqual(testnet.defaultSelection, { type: 'implicit' })
  assert.equal(testnet.rows.length, 1)
  assert.equal(testnet.rows[0]?.disabled, false)
  assert.equal(testnet.rows[0]?.hintKey, null)
})

test('a removed recovery-phrase key stays listed, disabled, and keeps its balance', () => {
  const blocked = nearImportPageView({
    network: 'testnet',
    implicitAddress: IMPLICIT_ID,
    implicitExists: true,
    implicitBalanceYocto: ONE_NEAR,
    implicitBalanceState: 'ready',
    implicitAlreadyImported: false,
    implicitEd25519FullAccess: false,
    namedAccounts: [],
    boundImplicitAccounts: [],
    truncated: false
  })
  assert.equal(blocked.rows.length, 1)
  assert.equal(blocked.rows[0]?.disabled, true)
  assert.equal(blocked.rows[0]?.hintKey, 'nearPhraseKeyRemoved')
  assert.deepEqual(blocked.rows[0]?.balance, { status: 'amount', text: '1 NEAR' })
  assert.equal(blocked.defaultSelection, null)

  const live = nearImportPageView({
    network: 'testnet',
    implicitAddress: IMPLICIT_ID,
    implicitExists: true,
    implicitBalanceYocto: ONE_NEAR,
    implicitBalanceState: 'ready',
    implicitAlreadyImported: false,
    implicitEd25519FullAccess: true,
    namedAccounts: [],
    boundImplicitAccounts: [],
    truncated: false
  })
  assert.equal(live.rows[0]?.disabled, false)
  assert.equal(live.rows[0]?.hintKey, null)
  assert.deepEqual(live.defaultSelection, { type: 'implicit' })

  const missing = nearImportPageView({
    network: 'testnet',
    implicitAddress: IMPLICIT_ID,
    implicitExists: false,
    implicitBalanceYocto: '0',
    implicitBalanceState: 'ready',
    implicitAlreadyImported: false,
    implicitEd25519FullAccess: null,
    namedAccounts: [],
    boundImplicitAccounts: [],
    truncated: false
  })
  assert.equal(missing.rows[0]?.disabled, false)
  assert.equal(missing.rows[0]?.hintKey, null)
  assert.deepEqual(missing.defaultSelection, { type: 'implicit' })

  const imported = nearImportPageView({
    network: 'testnet',
    implicitAddress: IMPLICIT_ID,
    implicitExists: true,
    implicitBalanceYocto: ONE_NEAR,
    implicitBalanceState: 'ready',
    implicitAlreadyImported: true,
    implicitEd25519FullAccess: false,
    namedAccounts: [],
    boundImplicitAccounts: [],
    truncated: false
  })
  assert.equal(imported.rows[0]?.disabled, true)
  assert.equal(imported.rows[0]?.hintKey, null)
  assert.deepEqual(imported.rows[0]?.balance, { status: 'added' })
})

test('mnemonic import lists named, bound implicit, and index 0 accounts on one page', () => {
  const boundId = 'ab'.repeat(32)
  const importedBoundId = 'cd'.repeat(32)
  const account = (accountId, alreadyImported, balanceYocto = ONE_NEAR) => ({
    accountId,
    balanceYocto,
    alreadyImported,
    balanceState: 'ready'
  })
  const page = overrides =>
    nearImportPageView({
      network: 'mainnet',
      implicitAddress: IMPLICIT_ID,
      implicitExists: true,
      implicitBalanceYocto: ONE_NEAR,
      implicitBalanceState: 'ready',
      implicitAlreadyImported: false,
      implicitEd25519FullAccess: true,
      namedAccounts: [],
      boundImplicitAccounts: [],
      truncated: false,
      ...overrides
    })

  const listed = page({
    namedAccounts: [account('alice.near', true), account('bob.near', false, ONE_AND_A_HALF_NEAR)],
    boundImplicitAccounts: [account(boundId, false), account(importedBoundId, true, '0')]
  })
  assert.equal(listed.showCreateNamed, false)
  assert.equal(listed.showPrivateKeyImportWarning, true)
  assert.deepEqual(
    listed.rows.map(row => row.selection),
    [
      { type: 'named', accountId: 'alice.near' },
      { type: 'named', accountId: 'bob.near' },
      { type: 'bound-implicit', accountId: boundId },
      { type: 'bound-implicit', accountId: importedBoundId },
      { type: 'implicit' }
    ]
  )
  assert.equal(listed.rows[0]?.disabled, true)
  assert.equal(listed.rows[1]?.disabled, false)
  assert.equal(listed.rows[2]?.disabled, false)
  assert.equal(listed.rows[2]?.labelKey, 'nearAccountKindImplicit')
  assert.equal(listed.rows[2]?.accountId, boundId)
  assert.equal(listed.rows[3]?.disabled, true)
  assert.equal(listed.rows[4]?.labelKey, 'nearAccountKindImplicit')
  assert.equal(listed.rows[4]?.accountId, IMPLICIT_ID)
  assert.deepEqual(listed.defaultSelection, { type: 'named', accountId: 'bob.near' })

  const boundOnly = page({
    boundImplicitAccounts: [account(importedBoundId, true), account(boundId, false, '0')]
  })
  assert.equal(boundOnly.showCreateNamed, false)
  assert.equal(boundOnly.showPrivateKeyImportWarning, true)
  assert.deepEqual(boundOnly.defaultSelection, { type: 'bound-implicit', accountId: boundId })
  assert.equal(boundOnly.rows[0]?.disabled, true)
  assert.equal(boundOnly.rows[1]?.disabled, false)

  const oneBound = page({
    network: 'testnet',
    boundImplicitAccounts: [account(boundId, false)]
  })
  assert.equal(oneBound.showCreateNamed, false)
  assert.equal(oneBound.showPrivateKeyImportWarning, false)
  assert.deepEqual(oneBound.defaultSelection, { type: 'bound-implicit', accountId: boundId })
  assert.deepEqual(
    oneBound.rows.map(row => row.selection.type),
    ['bound-implicit', 'implicit']
  )

  const oneNamed = page({
    namedAccounts: [account('alice.near', false)]
  })
  assert.equal(oneNamed.showPrivateKeyImportWarning, false)
  assert.deepEqual(oneNamed.defaultSelection, { type: 'named', accountId: 'alice.near' })

  const none = page({})
  assert.equal(none.showCreateNamed, true)
  assert.equal(none.showPrivateKeyImportWarning, false)
  assert.deepEqual(none.defaultSelection, { type: 'create-named' })

  const namedAndBound = page({
    namedAccounts: [account('alice.near', false)],
    boundImplicitAccounts: [account(boundId, false)]
  })
  assert.equal(namedAndBound.showPrivateKeyImportWarning, true)
  assert.equal(namedAndBound.showCreateNamed, false)
})

test('a matching wallet name disables every NEAR account choice', () => {
  const boundId = 'ab'.repeat(32)
  const account = (accountId, alreadyImported) => ({
    accountId,
    balanceYocto: ONE_NEAR,
    alreadyImported,
    balanceState: 'ready'
  })
  const base = {
    network: 'mainnet',
    implicitAddress: IMPLICIT_ID,
    implicitExists: true,
    implicitBalanceYocto: ONE_NEAR,
    implicitBalanceState: 'ready',
    implicitAlreadyImported: false,
    implicitEd25519FullAccess: true,
    namedAccounts: [],
    boundImplicitAccounts: [],
    truncated: false,
    namedLookup: 'ready'
  }
  const listed = nearImportPageView({
    ...base,
    matchingWalletName: 'Savings',
    namedAccounts: [account('alice.near', false)],
    boundImplicitAccounts: [account(boundId, false)]
  })
  assert.equal(listed.blockedWalletName, 'Savings')
  const listedAccount = nearImportPageView({
    ...base,
    matchingWalletName: 'Wallet 1797430071471',
    matchingNearAccountId: 'alice.near',
    namedAccounts: [account('alice.near', true), account('bob.near', false)],
    boundImplicitAccounts: [account(boundId, false)]
  })
  assert.equal(listedAccount.blockedWalletName, 'alice.near')
  assert.equal(
    listedAccount.rows.every(row => row.disabled),
    true
  )
  const unnamed = nearImportPageView({
    ...base,
    matchingWalletName: 'Wallet 1',
    matchingNearAccountId: 'missing.near',
    namedAccounts: [account('alice.near', true)]
  })
  assert.equal(unnamed.blockedWalletName, 'Wallet 1')
  assert.equal(listed.defaultSelection, null)
  assert.equal(listed.showPrivateKeyImportWarning, false)
  assert.equal(listed.showCreateNamed, false)
  assert.deepEqual(
    listed.rows.map(row => row.selection),
    [
      { type: 'named', accountId: 'alice.near' },
      { type: 'bound-implicit', accountId: boundId },
      { type: 'implicit' }
    ]
  )
  assert.equal(
    listed.rows.every(row => row.disabled),
    true
  )

  const createNamed = nearImportPageView({
    ...base,
    implicitExists: false,
    implicitBalanceYocto: '0',
    implicitEd25519FullAccess: null,
    matchingWalletName: 'Savings'
  })
  assert.equal(createNamed.blockedWalletName, 'Savings')
  assert.equal(createNamed.showCreateNamed, true)
  assert.equal(createNamed.defaultSelection, null)
  assert.equal(createNamed.showPrivateKeyImportWarning, false)
  assert.deepEqual(
    createNamed.rows.map(row => row.selection.type),
    ['create-named', 'implicit']
  )
  assert.equal(
    createNamed.rows.every(row => row.disabled),
    true
  )
})

test('without a matching wallet the single-account warning still appears', () => {
  const view = nearImportPageView({
    network: 'mainnet',
    implicitAddress: IMPLICIT_ID,
    implicitExists: true,
    implicitBalanceYocto: ONE_NEAR,
    implicitBalanceState: 'ready',
    implicitAlreadyImported: false,
    implicitEd25519FullAccess: true,
    namedAccounts: [
      {
        accountId: 'alice.near',
        balanceYocto: ONE_NEAR,
        alreadyImported: false,
        balanceState: 'ready'
      }
    ],
    boundImplicitAccounts: [
      {
        accountId: 'ab'.repeat(32),
        balanceYocto: ONE_NEAR,
        alreadyImported: false,
        balanceState: 'ready'
      }
    ],
    truncated: false,
    matchingWalletName: null
  })
  assert.equal(view.blockedWalletName, null)
  assert.equal(view.showPrivateKeyImportWarning, true)
  assert.equal(
    view.rows.some(row => row.disabled === false),
    true
  )
  assert.notEqual(view.defaultSelection, null)
})

test('an unavailable named-account lookup hides create-named and keeps the implicit row', () => {
  const page = nearImportPageView({
    network: 'mainnet',
    implicitAddress: IMPLICIT_ID,
    implicitExists: false,
    implicitBalanceYocto: null,
    implicitBalanceState: 'error',
    implicitAlreadyImported: false,
    implicitEd25519FullAccess: null,
    namedAccounts: [],
    boundImplicitAccounts: [],
    truncated: false,
    namedLookup: 'unavailable'
  })
  assert.equal(page.showCreateNamed, false)
  assert.equal(
    page.rows.some(row => row.selection.type === 'implicit' && row.accountId === IMPLICIT_ID),
    true
  )
  assert.equal(
    page.rows.some(row => row.selection.type === 'create-named'),
    false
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
    nearMnemonicPrivateKeyImportWarning:
      'This recovery phrase imports one NEAR account. To import more than one account, use private key import.',
    nearMnemonicAlreadyUsed:
      '{wallet} already uses this recovery phrase. To import another account from it, delete that wallet or import the account with its private key.',
    nearOpenImportedAccount: 'Open {account}',
    nearDiscoveryEmptyMlDsa: 'No NEAR account uses this key.',
    nearDiscoveryEmptyEd25519: 'No named NEAR account was found.',
    nearDiscoveryEmptyPrivateKeyTitle: 'No Account Found',
    nearDiscoveryEmptyPrivateKey: "Couldn't find any account linked to that private key.",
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
    nearNamedAccountsUnavailable: 'Named accounts could not be loaded.',
    nearPhraseKeyRemoved:
      "This recovery phrase's key was removed from this account and cannot be imported.",
    nearPrivateKeyRemoved: 'This private key was removed from this account and cannot be imported.',
    nearKeyUnsupported: 'Set an Ed25519 key as primary to use Shield',
    nearKeyUnsupportedSwitch: 'Set the Ed25519 key as primary to use Shield'
  }
  assert.deepEqual(onboardingMessages.nearPhraseKeyRemoved, [
    "This recovery phrase's key was removed from this account and cannot be imported.",
    '이 복구 구문의 키가 이 계정에서 제거되어 가져올 수 없습니다.',
    '此助記詞的金鑰已從該帳戶移除，無法匯入。'
  ])
  assert.deepEqual(onboardingMessages.nearPrivateKeyRemoved, [
    'This private key was removed from this account and cannot be imported.',
    '이 개인 키가 이 계정에서 제거되어 가져올 수 없습니다.',
    '此私鑰已從該帳戶移除，無法匯入。'
  ])
  assert.deepEqual(onboardingMessages.nearMnemonicPrivateKeyImportWarning, [
    'This recovery phrase imports one NEAR account. To import more than one account, use private key import.',
    '이 복구 구문은 NEAR 계정을 하나만 가져옵니다. 둘 이상을 가져오려면 개인 키 가져오기를 사용하세요.',
    '此助記詞只能匯入一個 NEAR 帳戶。若要一次匯入多個帳戶，請使用私鑰匯入。'
  ])
  assert.deepEqual(onboardingMessages.nearMnemonicAlreadyUsed, [
    '{wallet} already uses this recovery phrase. To import another account from it, delete that wallet or import the account with its private key.',
    '{wallet} 지갑이 이미 이 복구 구문을 사용합니다. 다른 계정을 가져오려면 해당 지갑을 삭제하거나 개인 키로 가져오세요.',
    '{wallet} 已使用這組助記詞。若要匯入其中的其他帳戶，請刪除該錢包，或改用私鑰匯入。'
  ])
  assert.deepEqual(onboardingMessages.nearOpenImportedAccount, [
    'Open {account}',
    '{account} 지갑 열기',
    '進入 {account} 錢包'
  ])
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

test('an imported bound account leaves the uncreated implicit row selectable', () => {
  const boundId = 'a'.repeat(64)
  const view = nearImportPageView({
    network: 'mainnet',
    implicitAddress: IMPLICIT_ID,
    implicitExists: false,
    implicitBalanceYocto: '0',
    implicitBalanceState: 'ready',
    implicitAlreadyImported: false,
    implicitEd25519FullAccess: false,
    namedLookup: 'ready',
    namedAccounts: [],
    boundImplicitAccounts: [
      {
        accountId: boundId,
        balanceYocto: ONE_NEAR,
        alreadyImported: true,
        balanceState: 'ready'
      }
    ],
    truncated: false
  })
  const implicit = view.rows.find(row => row.selection.type === 'implicit')
  const bound = view.rows.find(row => row.selection.type === 'bound-implicit')
  assert.equal(bound?.disabled, true)
  assert.equal(implicit?.disabled, false)
  assert.deepEqual(view.defaultSelection, { type: 'implicit' })
  assert.equal(
    nearImportPageAction({
      selection: { type: 'implicit' },
      implicitExists: false,
      implicitBalanceReady: true
    }),
    'start-implicit'
  )
  assert.equal(nearImportPageButtonKey('start-implicit'), 'nearCreateAccount')
  assert.equal(nearImportPageButtonKey('adopt'), 'continue')
  assert.equal(
    nearImportRequestsImplicitCreation({ action: 'start-implicit', network: 'mainnet' }),
    true
  )
  assert.equal(
    nearImportRequestsImplicitCreation({ action: 'start-implicit', network: 'testnet' }),
    false
  )
  assert.equal(nearImportRequestsImplicitCreation({ action: 'adopt', network: 'mainnet' }), false)
  assert.equal(nearImportRequestsImplicitCreation({ action: null, network: 'mainnet' }), false)
})

test('the create page keeps the calculated 64-character NEAR address', () => {
  const privateExecution = 'b'.repeat(64)
  assert.equal(nearCalculatedImplicitAddress([IMPLICIT_ID, 'alice.near']), IMPLICIT_ID)
  assert.equal(
    nearCalculatedImplicitAddress([privateExecution, IMPLICIT_ID], privateExecution),
    IMPLICIT_ID
  )
  assert.equal(nearCalculatedImplicitAddress([privateExecution], privateExecution), null)
  assert.equal(nearCalculatedImplicitAddress(['alice.near', IMPLICIT_ID.toUpperCase()]), null)
})

function nearImportAccount(accountId, alreadyImported) {
  return {
    accountId,
    balanceYocto: ONE_NEAR,
    alreadyImported,
    balanceState: 'ready'
  }
}

function heldImportView(overrides = {}) {
  return nearImportPageView({
    network: 'mainnet',
    implicitAddress: IMPLICIT_ID,
    implicitExists: true,
    implicitBalanceYocto: ONE_NEAR,
    implicitBalanceState: 'ready',
    implicitAlreadyImported: false,
    implicitEd25519FullAccess: true,
    namedAccounts: [],
    boundImplicitAccounts: [],
    truncated: false,
    namedLookup: 'ready',
    matchingWalletName: null,
    ...overrides
  })
}

test('an added named account stays above the implicit row when the private key does not hold it', () => {
  const view = heldImportView({
    indexZeroKeyHeldByPrivateKey: false,
    namedAccounts: [nearImportAccount('boblili.near', true)]
  })
  assert.equal(view.showCreateNamed, false)
  assert.deepEqual(
    view.rows.map(row => row.selection),
    [{ type: 'named', accountId: 'boblili.near' }, { type: 'implicit' }]
  )
})

test('a held index-0 key offers create-named under an added account and selects it', () => {
  const view = heldImportView({
    indexZeroKeyHeldByPrivateKey: true,
    namedAccounts: [nearImportAccount('boblili.near', true)]
  })
  assert.deepEqual(
    view.rows.map(row => row.selection),
    [{ type: 'named', accountId: 'boblili.near' }, { type: 'create-named' }, { type: 'implicit' }]
  )
  assert.deepEqual(view.defaultSelection, { type: 'create-named' })
  assert.equal(view.rows[1]?.disabled, false)
  assert.equal(view.rows[2]?.disabled, false)
  assert.equal(
    view.rows.every(row => row.disabled),
    false
  )
})

test('a held index-0 key keeps an unimported named account selected', () => {
  const view = heldImportView({
    indexZeroKeyHeldByPrivateKey: true,
    namedAccounts: [nearImportAccount('boblili.near', true), nearImportAccount('alice.near', false)]
  })
  assert.deepEqual(
    view.rows.map(row => row.selection),
    [
      { type: 'named', accountId: 'boblili.near' },
      { type: 'named', accountId: 'alice.near' },
      { type: 'create-named' },
      { type: 'implicit' }
    ]
  )
  assert.deepEqual(view.defaultSelection, { type: 'named', accountId: 'alice.near' })
})

test('a held index-0 key does not offer create-named on testnet', () => {
  const view = heldImportView({
    network: 'testnet',
    indexZeroKeyHeldByPrivateKey: true,
    namedAccounts: [nearImportAccount('boblili.near', true)]
  })
  assert.equal(view.showCreateNamed, false)
  assert.deepEqual(
    view.rows.map(row => row.selection),
    [{ type: 'named', accountId: 'boblili.near' }, { type: 'implicit' }]
  )
})

test('a held index-0 key does not offer create-named when named lookup is unavailable', () => {
  const view = heldImportView({
    indexZeroKeyHeldByPrivateKey: true,
    namedLookup: 'unavailable'
  })
  assert.equal(view.showCreateNamed, false)
  assert.equal(
    view.rows.some(row => row.selection.type === 'create-named'),
    false
  )
})

test('an omitted private-key hold keeps create-named before the implicit account', () => {
  const view = heldImportView({})
  assert.deepEqual(
    view.rows.map(row => row.selection),
    [{ type: 'create-named' }, { type: 'implicit' }]
  )
  assert.deepEqual(view.defaultSelection, { type: 'create-named' })
})

test('a matching wallet disables every row when the index-0 key is held', () => {
  const view = heldImportView({
    indexZeroKeyHeldByPrivateKey: true,
    matchingWalletName: 'Savings',
    namedAccounts: [nearImportAccount('boblili.near', true)]
  })
  assert.deepEqual(
    view.rows.map(row => row.selection),
    [{ type: 'named', accountId: 'boblili.near' }, { type: 'create-named' }, { type: 'implicit' }]
  )
  assert.equal(
    view.rows.every(row => row.disabled),
    true
  )
  assert.equal(view.defaultSelection, null)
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

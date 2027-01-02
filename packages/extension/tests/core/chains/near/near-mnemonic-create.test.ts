import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { nearImplicitAccountIdFromPublicKey } from '../../../../src/core/chains/near/identifiers.ts'
import {
  NEAR_NAME_AVAILABILITY_DEBOUNCE_MS,
  NEAR_NAMED_ACCOUNT_PATH,
  ONBOARDING_CONGRATULATIONS_PATH,
  applyNearMnemonicCreatePlan,
  createNearMnemonicCreateFinish,
  nearMnemonicCreateOpensAccountPage,
  nearAddedAccountPath,
  nearMnemonicWordCount,
  nearNamedAccountFinishPath,
  readNearNamedAccountScope,
  planNearMnemonicCreate,
  readNearDerivedPublicAccount,
  deleteNearMlDsaRecords,
  nearCreateDuplicateForOpenedChain,
  planNearMnemonicCreateAfterChainOpen,
  recoverableNamedAccount,
  type NearMnemonicCreateEffect,
  type NearMnemonicCreateInput,
  type NearMnemonicSavedKey
} from '../../../../src/core/chains/near/mnemonic-create.ts'
import { NearAccountCreationVaultError } from '../../../../src/background/chains/near/near-account-creation-key.ts'
import { createNearAccountCreationController } from '../../../../src/background/chains/near/near-named-account.ts'
import type { NearAccountCreationIntent } from '@/core/chains/near/account-creation'
import { NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY } from '@/infrastructure/persistence/near-account-creation-intent-reader'
import {
  nearNamedAccountErrorView,
  nearNamedAccountSubmitState
} from '../../../../src/popup/components/near/near-account-ui-model.ts'
import {
  namedAccountCreationView,
  namedAccountRecoveryPath
} from '@/popup/pages/near/near-named-account-view'
import {
  nearNamedAccountAbandonMessage,
  nearNamedAccountCheckMessage,
  nearNamedAccountCreateMessage,
  nearNamedAccountStatusMessage,
  readNearNamedAccountResult
} from '@/services/chains/near/near-named-account-client'
import {
  INITIAL_NEAR_NAMED_ACCOUNT_FORM,
  reduceNearNamedAccountForm
} from '../../../../src/popup/pages/near/near-named-account-state.ts'
import {
  nearOpenPageDecision,
  type NearOpenPageDecisionInput
} from '../../../../src/popup/pages/near/near-open-page-decision.ts'
import {
  familiesAfterSkippingNear,
  nearOnboardingSkipDisabled,
  nearOnboardingSkipVisible,
  type NearOnboardingSkipEntry
} from '../../../../src/core/chains/near/near-onboarding-skip.ts'

const PUBLIC_KEY = 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'
const IMPLICIT = nearImplicitAccountIdFromPublicKey(PUBLIC_KEY)
const ML_DSA_KEY = 'ml-dsa-65:test'

const base: NearMnemonicCreateInput = {
  source: 'mnemonic',
  mode: 'create',
  network: 'mainnet',
  nearSelected: true,
  kind: 'named',
  wordCount: 24,
  duplicate: false,
  accountIndex: 0
}

describe('NEAR mnemonic account creation', () => {
  it('opens the account page only for a new mainnet mnemonic with NEAR selected', () => {
    assert.equal(
      nearMnemonicCreateOpensAccountPage({
        network: 'mainnet',
        nearSelected: true,
        wordCount: 12
      }),
      true
    )
    assert.equal(
      nearMnemonicCreateOpensAccountPage({
        network: 'mainnet',
        nearSelected: true,
        wordCount: 24
      }),
      true
    )
    assert.equal(
      nearMnemonicCreateOpensAccountPage({
        network: 'testnet',
        nearSelected: true,
        wordCount: 12
      }),
      false
    )
    assert.equal(
      nearMnemonicCreateOpensAccountPage({
        network: 'mainnet',
        nearSelected: false,
        wordCount: 24
      }),
      false
    )
    assert.equal(
      nearMnemonicCreateOpensAccountPage({
        network: 'mainnet',
        nearSelected: true,
        wordCount: 15
      }),
      false
    )
  })

  it('writes one ML-DSA record for a new 24-word named mainnet account and does not start implicit creation', async () => {
    const outcome = await run(base)
    assert.equal(outcome.plan.route, 'near-named-account')
    assert.equal(outcome.routeName, 'named')
    assert.deepEqual(outcome.derives, ['ed25519', 'ml-dsa-65'])
    assert.equal(outcome.saves.filter(record => record.scheme === 'ml-dsa-65').length, 1)
    assert.equal(outcome.saves[0]?.scheme, 'ed25519')
    assert.equal(outcome.saves[1]?.scheme, 'ml-dsa-65')
    assert.deepEqual(outcome.saves[0]?.signer, { kind: 'account' })
    assert.deepEqual(outcome.saves[1]?.signer, { kind: 'wallet-seed', accountIndex: 0 })
    assert.equal(outcome.saves[0]?.nearAccountId, IMPLICIT)
    assert.equal(outcome.saves[1]?.nearAccountId, IMPLICIT)
    assert.equal('addedAt' in outcome.saves[0]!, false)
    assert.equal('addedAt' in outcome.saves[1]!, false)
    assert.deepEqual(outcome.primaries, [{ scheme: 'ml-dsa-65', publicKey: ML_DSA_KEY }])
    assert.deepEqual(outcome.pins, [])
    assert.equal(outcome.starts, 0)
    assert.equal(outcome.plan.startImplicit, false)
  })

  it('keeps a 12-word named account on ed25519 and opens the named page', async () => {
    const outcome = await run({ ...base, wordCount: 12 })
    assert.equal(outcome.plan.route, 'near-named-account')
    assert.deepEqual(outcome.derives, ['ed25519'])
    assert.deepEqual(
      outcome.saves.map(record => record.scheme),
      ['ed25519']
    )
    assert.deepEqual(outcome.primaries, [{ scheme: 'ed25519', publicKey: PUBLIC_KEY }])
    assert.deepEqual(outcome.pins, [])
    assert.equal(outcome.starts, 0)
  })

  it('starts implicit creation once for a new mainnet account and does not derive ML-DSA', async () => {
    for (const wordCount of [12, 24]) {
      const outcome = await run({ ...base, kind: 'implicit', wordCount })
      assert.equal(outcome.plan.route, 'congratulations')
      assert.equal(outcome.routeName, 'congratulations')
      assert.deepEqual(outcome.derives, ['ed25519'])
      assert.equal(
        outcome.saves.some(record => record.scheme === 'ml-dsa-65'),
        false
      )
      assert.deepEqual(outcome.primaries, [{ scheme: 'ed25519', publicKey: PUBLIC_KEY }])
      assert.deepEqual(outcome.pins, [IMPLICIT])
      assert.equal(outcome.starts, 1)
    }
  })

  it('skips key setup, the named page, and implicit creation', async () => {
    const skipped: NearMnemonicCreateInput[] = [
      { ...base, network: 'testnet' },
      { ...base, duplicate: true },
      { ...base, source: 'private-key' },
      { ...base, source: 'hardware' },
      { ...base, accountIndex: 1 },
      { ...base, nearSelected: false },
      { ...base, mode: 'import' },
      { ...base, wordCount: 18 },
      { ...base, kind: 'implicit', network: 'testnet' },
      { ...base, kind: 'implicit', duplicate: true },
      { ...base, kind: 'implicit', accountIndex: 1 }
    ]
    for (const input of skipped) {
      const outcome = await run(input)
      assert.equal(outcome.plan.route, 'congratulations')
      assert.deepEqual(outcome.derives, [])
      assert.deepEqual(outcome.saves, [])
      assert.deepEqual(outcome.pins, [])
      assert.equal(outcome.starts, 0)
    }
  })

  it('routes the named page only after the wallet save', () => {
    assert.equal(NEAR_NAMED_ACCOUNT_PATH, '/onboarding/near-named-account')
    assert.equal(NEAR_NAME_AVAILABILITY_DEBOUNCE_MS, 400)
    const recovery = { walletId: 'wallet', accountId: 'account', nearAccountId: 'alice.near' }
    assert.equal(namedAccountRecoveryPath(recovery, '/'), NEAR_NAMED_ACCOUNT_PATH)
    assert.equal(
      namedAccountRecoveryPath(recovery, '/onboarding/congratulations'),
      NEAR_NAMED_ACCOUNT_PATH
    )
    assert.equal(namedAccountRecoveryPath(recovery, '/?tab=activity'), NEAR_NAMED_ACCOUNT_PATH)
    assert.equal(namedAccountRecoveryPath(recovery, NEAR_NAMED_ACCOUNT_PATH), null)
    assert.equal(namedAccountRecoveryPath(recovery, '/send'), null)
    assert.equal(namedAccountRecoveryPath(null, '/'), null)
  })

  it('returns to the named page only for a non-rejected named intent', () => {
    const named = {
      kind: 'named',
      phase: 'submitted',
      walletId: 'wallet',
      accountId: 'account',
      nearAccountId: 'alice.near',
      publicKey: PUBLIC_KEY
    }
    assert.deepEqual(recoverableNamedAccount([named]), {
      walletId: 'wallet',
      accountId: 'account',
      nearAccountId: 'alice.near'
    })
    assert.equal(recoverableNamedAccount([{ ...named, phase: 'rejected' }]), null)
    assert.equal(recoverableNamedAccount([{ ...named, kind: 'implicit', phase: 'unsent' }]), null)
  })

  it('accepts the short NEAR path and rejects the long path', () => {
    const derived = readNearDerivedPublicAccount(publicAccount("m/44'/397'/0'"), 0)
    assert.equal(derived.address, IMPLICIT)
    assert.equal(derived.publicKey, PUBLIC_KEY)
    assert.equal(derived.derivationPath, "m/44'/397'/0'")
    assert.throws(() => readNearDerivedPublicAccount(publicAccount("m/44'/397'/0'/0'/1'"), 0))
  })

  it('deletes only ML-DSA records and leaves the primary and pin untouched', async () => {
    const deleted: string[] = []
    await deleteNearMlDsaRecords({
      records: [
        { scheme: 'ml-dsa-65', publicKey: ML_DSA_KEY },
        { scheme: 'ed25519', publicKey: PUBLIC_KEY }
      ],
      async deleteRecord(publicKey) {
        deleted.push(publicKey)
      }
    })
    assert.deepEqual(deleted, [ML_DSA_KEY])
  })

  it('keeps the implicit pin when a chain-opened account is already the current wallet', () => {
    const skipped = planNearMnemonicCreate({ ...base, kind: 'implicit', duplicate: true })
    assert.equal(skipped.pinImplicit, false)
    assert.equal(skipped.startImplicit, false)
    const opened = planNearMnemonicCreateAfterChainOpen(
      planNearMnemonicCreate({
        ...base,
        kind: 'implicit',
        duplicate: nearCreateDuplicateForOpenedChain(true, true)
      })
    )
    assert.equal(opened.pinImplicit, true)
    assert.equal(opened.startImplicit, false)
  })

  it('keeps popup named-account messages free of keys and secrets', () => {
    const create = nearNamedAccountCreateMessage({
      walletId: 'wallet',
      accountId: 'account',
      nearAccountId: 'alice.near'
    })
    assert.deepEqual(Object.keys(create).sort(), ['accountId', 'nearAccountId', 'type', 'walletId'])
    const check = nearNamedAccountCheckMessage({
      walletId: 'wallet',
      accountId: 'account',
      nearAccountId: 'alice.near'
    })
    const status = nearNamedAccountStatusMessage({ walletId: 'wallet', accountId: 'account' })
    const abandon = nearNamedAccountAbandonMessage({ walletId: 'wallet', accountId: 'account' })
    assert.deepEqual(Object.keys(check).sort(), ['accountId', 'nearAccountId', 'type', 'walletId'])
    assert.equal(check.type, 'NEAR_NAMED_ACCOUNT_CHECK')
    assert.deepEqual(Object.keys(status).sort(), ['accountId', 'type', 'walletId'])
    assert.deepEqual(Object.keys(abandon).sort(), ['accountId', 'type', 'walletId'])
    for (const message of [create, check, status, abandon]) {
      assert.equal('publicKey' in message, false)
      assert.equal('mnemonic' in message, false)
      assert.equal('password' in message, false)
    }
    assert.deepEqual(namedAccountCreationView({ status: 'created' }), { type: 'success' })
    assert.deepEqual(namedAccountCreationView({ status: 'abandoned' }), { type: 'ignore' })
    assert.deepEqual(namedAccountCreationView({ status: 'idle' }), { type: 'ignore' })
    assert.deepEqual(
      namedAccountCreationView({
        status: 'rejected',
        message: 'invalid ed25519 public key'
      }),
      { type: 'failure', error: 'rejected', message: 'invalid ed25519 public key' }
    )
    assert.deepEqual(
      namedAccountCreationView({
        status: 'unavailable',
        message: 'Per-minute request limit exceeded'
      }),
      { type: 'failure', error: 'unavailable', message: 'Per-minute request limit exceeded' }
    )
    assert.deepEqual(
      readNearNamedAccountResult({
        result: { status: 'rejected', message: 'invalid ed25519 public key' }
      }),
      { status: 'rejected', message: 'invalid ed25519 public key' }
    )
    assert.deepEqual(
      readNearNamedAccountResult({
        result: {
          status: 'unavailable',
          message: 'Per-minute request limit exceeded'
        }
      }),
      { status: 'unavailable', message: 'Per-minute request limit exceeded' }
    )
    assert.deepEqual(
      readNearNamedAccountResult({
        result: { status: 'unavailable', message: '   ' }
      }),
      { status: 'unavailable' }
    )
  })

  it('lets a failed name stay editable and still be abandoned', () => {
    const failed = reduceNearNamedAccountForm(INITIAL_NEAR_NAMED_ACCOUNT_FORM, {
      type: 'failure',
      error: 'timeout'
    })
    assert.equal(failed.canAbandon, true)
    assert.equal(failed.phase, 'idle')
    const edited = reduceNearNamedAccountForm(failed, { type: 'prefix', namePrefix: 'alice' })
    assert.equal(edited.error, null)
    assert.equal(edited.canAbandon, true)
    const creating = reduceNearNamedAccountForm(edited, { type: 'creating' })
    assert.equal(creating.canAbandon, false)
    assert.equal(creating.phase, 'creating')
    const idle = reduceNearNamedAccountForm({ ...creating, error: 'unavailable' }, { type: 'idle' })
    assert.equal(idle.phase, 'idle')
    assert.equal(idle.error, null)
    assert.equal(idle.availability, 'idle')
    assert.equal(idle.namePrefix, 'alice')
    assert.equal(idle.canAbandon, true)
  })

  it('clears a stale taken error when availability is checked again', () => {
    const taken = reduceNearNamedAccountForm(INITIAL_NEAR_NAMED_ACCOUNT_FORM, {
      type: 'failure',
      error: 'taken'
    })
    assert.equal(taken.error, 'taken')
    assert.equal(taken.availability, 'taken')
    const checking = reduceNearNamedAccountForm(taken, { type: 'checking' })
    assert.equal(checking.error, null)
    assert.equal(checking.availability, 'checking')
    const available = reduceNearNamedAccountForm(taken, { type: 'available' })
    assert.equal(available.error, null)
    assert.equal(available.availability, 'available')
  })

  it('keeps a creation failure on screen when the name is checked again', () => {
    for (const error of ['unavailable', 'timeout', 'rejected'] as const) {
      const failed = reduceNearNamedAccountForm(INITIAL_NEAR_NAMED_ACCOUNT_FORM, {
        type: 'failure',
        error
      })
      assert.equal(failed.phase, 'idle')
      assert.equal(failed.canAbandon, true)
      const checking = reduceNearNamedAccountForm(failed, { type: 'checking' })
      const available = reduceNearNamedAccountForm(checking, { type: 'available' })
      const ended = reduceNearNamedAccountForm(available, { type: 'ended' })
      assert.equal(ended.error, error)
      assert.equal(ended.availability, 'idle')
      assert.equal(ended.phase, 'idle')
      assert.equal(ended.canAbandon, true)
      const submit = nearNamedAccountSubmitState({
        validation: 'valid',
        availability: ended.availability,
        phase: ended.phase
      })
      assert.equal(submit.disabled, true)
      assert.equal(submit.labelKey, 'nearCreateAccount')
      assert.equal(
        nearNamedAccountErrorView(ended.error, ended.availability)?.retry,
        error !== 'rejected'
      )
    }
    const serverFailed = reduceNearNamedAccountForm(INITIAL_NEAR_NAMED_ACCOUNT_FORM, {
      type: 'failure',
      error: 'unavailable',
      message: 'Per-minute request limit exceeded'
    })
    assert.equal(serverFailed.error, 'unavailable')
    assert.equal(serverFailed.message, 'Per-minute request limit exceeded')
    const serverEnded = reduceNearNamedAccountForm(serverFailed, { type: 'ended' })
    assert.equal(serverEnded.message, 'Per-minute request limit exceeded')
    assert.deepEqual(
      nearNamedAccountErrorView(serverEnded.error, serverEnded.availability, serverEnded.message),
      {
        kind: 'server',
        text: 'Per-minute request limit exceeded',
        retry: true
      }
    )
    const creating = reduceNearNamedAccountForm(INITIAL_NEAR_NAMED_ACCOUNT_FORM, {
      type: 'creating'
    })
    const released = reduceNearNamedAccountForm(creating, { type: 'ended' })
    assert.equal(released.phase, 'idle')
    assert.equal(released.error, null)
    assert.equal(released.availability, 'idle')
    assert.equal(released.canAbandon, true)
  })

  it('counts mnemonic words and builds the named-account paths', () => {
    const words = (count: number) => Array.from({ length: count }, () => 'abandon').join(' ')
    assert.equal(nearMnemonicWordCount(words(24)), 24)
    assert.equal(nearMnemonicWordCount(`  ${words(12)}  `), 12)
    assert.equal(nearMnemonicWordCount(null), 0)
    assert.equal(nearNamedAccountFinishPath(0), ONBOARDING_CONGRATULATIONS_PATH)
    assert.equal(nearNamedAccountFinishPath(2), '/')
    assert.equal(
      nearAddedAccountPath('wallet', 'account'),
      '/onboarding/near-named-account?walletId=wallet&accountId=account'
    )
    assert.deepEqual(readNearNamedAccountScope('?walletId=wallet&accountId=account'), {
      walletId: 'wallet',
      accountId: 'account'
    })
    assert.equal(readNearNamedAccountScope('?walletId=wallet'), null)
    assert.equal(readNearNamedAccountScope(''), null)
  })

  it('abandons a named account by deleting the intent without changing keys or the pin', async () => {
    const deleted: string[] = []
    const primaries: string[] = []
    const pins: string[] = []
    const intentDeletes: string[] = []
    const controller = controllerWith(deleted, primaries, pins, null, intentDeletes)
    const abandoned = await controller.abandon({ walletId: 'wallet', accountId: 'account' })
    assert.equal(abandoned.status, 'abandoned')
    assert.deepEqual(deleted, [])
    assert.deepEqual(primaries, [])
    assert.deepEqual(pins, [])
    assert.deepEqual(intentDeletes, ['account'])

    const blockedDeletes: string[] = []
    const blocked = await controllerWith(
      [],
      [],
      [],
      { kind: 'implicit' } as NearAccountCreationIntent,
      blockedDeletes
    ).abandon({ walletId: 'wallet', accountId: 'account' })
    assert.equal(blocked.status, 'unsupported')
    assert.deepEqual(blockedDeletes, [])
  })
})

describe('NEAR open page entry', () => {
  const opening: NearOpenPageDecisionInput = {
    surface: 'new-wallet',
    pending: false,
    phraseInMemory: true,
    chainCreated: false,
    write: 'idle',
    kind: 'named',
    commitCreated: false
  }

  it('keeps back available until the local write succeeds', () => {
    assert.deepEqual(nearOpenPageDecision(opening), {
      showBack: true,
      backDisabled: false,
      mayWrite: false,
      mayLeave: false
    })
    assert.deepEqual(nearOpenPageDecision({ ...opening, pending: true }), {
      showBack: true,
      backDisabled: false,
      mayWrite: false,
      mayLeave: false
    })
    assert.deepEqual(nearOpenPageDecision({ ...opening, pending: true, phraseInMemory: false }), {
      showBack: false,
      backDisabled: false,
      mayWrite: false,
      mayLeave: false
    })
    assert.deepEqual(nearOpenPageDecision({ ...opening, write: 'writing', chainCreated: true }), {
      showBack: true,
      backDisabled: true,
      mayWrite: false,
      mayLeave: false
    })
    assert.deepEqual(
      nearOpenPageDecision({ ...opening, surface: 'choice', write: 'writing', chainCreated: true }),
      {
        showBack: true,
        backDisabled: true,
        mayWrite: false,
        mayLeave: false
      }
    )
  })

  it('writes the wallet only after the chain account exists and leaves only after that write', () => {
    assert.deepEqual(nearOpenPageDecision({ ...opening, chainCreated: true }), {
      showBack: true,
      backDisabled: false,
      mayWrite: true,
      mayLeave: false
    })
    assert.deepEqual(
      nearOpenPageDecision({ ...opening, chainCreated: true, write: 'written', kind: 'implicit' }),
      {
        showBack: false,
        backDisabled: false,
        mayWrite: false,
        mayLeave: true
      }
    )
    assert.deepEqual(nearOpenPageDecision({ ...opening, chainCreated: true, write: 'written' }), {
      showBack: false,
      backDisabled: false,
      mayWrite: false,
      mayLeave: false
    })
    assert.deepEqual(
      nearOpenPageDecision({
        ...opening,
        chainCreated: true,
        write: 'written',
        commitCreated: true
      }),
      {
        showBack: false,
        backDisabled: false,
        mayWrite: false,
        mayLeave: true
      }
    )
  })

  it('hides back on a recovery page and still waits for the chain before writing', () => {
    assert.deepEqual(nearOpenPageDecision({ ...opening, surface: 'recovery' }), {
      showBack: false,
      backDisabled: false,
      mayWrite: false,
      mayLeave: false
    })
    assert.deepEqual(
      nearOpenPageDecision({ ...opening, surface: 'recovery', chainCreated: true }),
      {
        showBack: false,
        backDisabled: false,
        mayWrite: true,
        mayLeave: false
      }
    )
    assert.deepEqual(
      nearOpenPageDecision({
        ...opening,
        surface: 'recovery',
        chainCreated: true,
        commitCreated: true
      }),
      {
        showBack: false,
        backDisabled: false,
        mayWrite: true,
        mayLeave: true
      }
    )
    assert.deepEqual(
      nearOpenPageDecision({
        ...opening,
        surface: 'choice',
        chainCreated: true,
        write: 'written',
        kind: 'implicit'
      }),
      {
        showBack: false,
        backDisabled: false,
        mayWrite: false,
        mayLeave: true
      }
    )
  })
})

describe('NEAR onboarding skip', () => {
  it('binds abandonment to the requested account and rejects missing targets before mutation', async () => {
    const first = { walletId: 'wallet', accountId: 'first' }
    const second = { walletId: 'wallet', accountId: 'second' }
    const messages: { type: string; walletId?: string; accountId?: string }[] = []
    const intents = [first, { ...second, walletId: 'other' }, second].map(scope => ({
      ...scope,
      version: 2,
      network: 'mainnet',
      kind: 'named',
      nearAccountId: `${scope.accountId}.near`,
      keys: [{ scheme: 'ed25519', publicKey: PUBLIC_KEY, signer: { kind: 'account' } }],
      implicitAddress: null,
      phase: 'unsent',
      transactionHash: null,
      signerId: null,
      startedAt: 1,
      submittedAt: null
    }))
    const previous = globalThis.chrome
    Object.assign(globalThis, {
      chrome: {
        storage: {
          local: {
            get: async () => ({
              [NEAR_ACCOUNT_CREATION_INTENT_STORAGE_KEY]: { version: 1, intents }
            }),
            set: async () => {}
          },
          session: {},
          onChanged: { addListener() {} }
        },
        runtime: {
          async sendMessage(message: (typeof messages)[number]) {
            messages.push(message)
            return { result: { status: 'unavailable' } }
          }
        }
      }
    })
    try {
      const { persistNearOnboardingSkip } =
        await import('@/services/chains/near/near-onboarding-skip-persist')
      const { useWalletStore } = await import('@/store/wallet-store')
      const original = useWalletStore.getState()
      const accounts = [first, second].map(({ accountId }, derivationIndex) => ({
        id: accountId,
        derivationIndex,
        networkSelections: { mainnet: ['zcash', 'near'] }
      }))
      try {
        useWalletStore.setState({
          currentWalletId: first.walletId,
          currentAccountId: first.accountId,
          wallets: [{ id: first.walletId, accounts }] as typeof original.wallets
        })
        for (const [target, expected] of [
          [second, second],
          [{}, first]
        ] as const) {
          messages.length = 0
          await assert.rejects(
            persistNearOnboardingSkip({ status: 'written', ...target }),
            /could not abandon/
          )
          assert.deepEqual(
            messages.filter(message => message.type !== 'NEAR_CHAIN_OPEN_ABORT'),
            [nearNamedAccountAbandonMessage(expected)]
          )
        }
        messages.length = 0
        await assert.rejects(
          persistNearOnboardingSkip({ status: 'written', ...second, accountId: 'missing' }),
          /missing the wallet account/
        )
        assert.deepEqual(messages, [])
        intents.pop()
        await assert.rejects(
          persistNearOnboardingSkip({ status: 'written', ...second }),
          /Account switch failed/
        )
        assert.deepEqual(
          messages.filter(message => message.type !== 'NEAR_CHAIN_OPEN_ABORT'),
          [{ type: 'SWITCH_ACCOUNT', ...second }]
        )
      } finally {
        useWalletStore.setState(original, true)
      }
    } finally {
      if (previous === undefined) Reflect.deleteProperty(globalThis, 'chrome')
      else globalThis.chrome = previous
    }
  })

  const otherFamily = ['evm', 'near'] as const
  const nearOnly = ['near'] as const
  const skippable: NearOnboardingSkipEntry[] = [
    { kind: 'deferred-import' },
    { kind: 'deferred-create' },
    { kind: 'recovery-import' },
    { kind: 'recovery-create' },
    { kind: 'add-account' }
  ]

  it('shows Skip when another family remains selected', () => {
    for (const entry of skippable) {
      assert.equal(nearOnboardingSkipVisible({ entry, selected: otherFamily }), true)
    }
  })

  it('hides Skip when the selection is NEAR-only or not known yet', () => {
    for (const entry of skippable) {
      assert.equal(nearOnboardingSkipVisible({ entry, selected: nearOnly }), false)
      assert.equal(nearOnboardingSkipVisible({ entry, selected: null }), false)
    }
  })

  it('hides Skip for choice, pending, and private-key entries', () => {
    const hidden: NearOnboardingSkipEntry[] = [
      { kind: 'choice' },
      { kind: 'pending' },
      { kind: 'private-key' }
    ]
    for (const entry of hidden) {
      assert.equal(nearOnboardingSkipVisible({ entry, selected: otherFamily }), false)
    }
  })

  it('drops NEAR and rejects a NEAR-only selection', () => {
    assert.deepEqual(familiesAfterSkippingNear(['evm', 'near']), ['evm'])
    assert.throws(() => familiesAfterSkippingNear(['near']), {
      message: 'Select at least one supported network'
    })
  })

  it('disables Skip while create or continue is pending', () => {
    assert.equal(
      nearOnboardingSkipDisabled({ write: 'idle', skipping: false, pending: true }),
      true
    )
    assert.equal(
      nearOnboardingSkipDisabled({ write: 'idle', skipping: false, pending: false }),
      false
    )
    assert.equal(
      nearOnboardingSkipDisabled({ write: 'writing', skipping: false, pending: false }),
      true
    )
    assert.equal(
      nearOnboardingSkipDisabled({ write: 'idle', skipping: true, pending: false }),
      true
    )
  })
})

async function run(input: NearMnemonicCreateInput) {
  const plan = planNearMnemonicCreate(input)
  const derives: string[] = []
  const saves: NearMnemonicSavedKey[] = []
  const primaries: { scheme: string; publicKey: string }[] = []
  const pins: string[] = []
  let starts = 0
  const hanging = new Promise<void>(() => undefined)
  await applyNearMnemonicCreatePlan(plan, effect(derives, saves, primaries, pins))
  const finish = createNearMnemonicCreateFinish({
    plan,
    start() {
      starts += 1
      return hanging
    }
  })
  const routeName = finish()
  finish()
  return { plan, derives, saves, primaries, pins, starts, routeName }
}

function effect(
  derives: string[],
  saves: NearMnemonicSavedKey[],
  primaries: { scheme: string; publicKey: string }[],
  pins: string[]
): NearMnemonicCreateEffect {
  return {
    async derive(scheme) {
      derives.push(scheme)
      if (scheme === 'ml-dsa-65') {
        return { publicKey: ML_DSA_KEY, publicKeyHash: 'hash', implicitAddress: '' }
      }
      return { publicKey: PUBLIC_KEY, implicitAddress: IMPLICIT }
    },
    async save(record) {
      saves.push(record)
    },
    async setPrimary(scheme, publicKey) {
      primaries.push({ scheme, publicKey })
    },
    async pinImplicit(address) {
      pins.push(address)
    }
  }
}

function publicAccount(path: string) {
  return {
    chainId: 'near:mainnet',
    derivation: { scheme: 'slip10', path },
    identity: { kind: 'account-identifier', value: IMPLICIT },
    addresses: [
      {
        value: IMPLICIT,
        scheme: 'near',
        purpose: 'identity',
        derivation: { scheme: 'slip10', path }
      }
    ],
    publicKey: PUBLIC_KEY
  }
}

function controllerWith(
  deleted: string[],
  primaries: string[],
  pins: string[],
  intent: NearAccountCreationIntent | null,
  intentDeletes: string[] = []
) {
  return createNearAccountCreationController({
    now: () => 1,
    async sleep() {},
    async network() {
      return 'mainnet'
    },
    loadKey() {
      return Promise.reject(new NearAccountCreationVaultError('unsupported'))
    },
    chain: {
      async viewAccessKey() {
        return 'missing-account'
      },
      async transactionStatus() {
        return 'confirming'
      }
    },
    async submit() {
      throw new Error('named account creation must not call the live API')
    },
    intents: {
      async read() {
        return intent
      },
      async write() {},
      async delete() {
        intentDeletes.push('account')
      },
      async list() {
        return []
      }
    },
    keys: {
      async save() {},
      async setPrimary(_walletId, _accountId, _chainId, publicKey) {
        primaries.push(publicKey)
      },
      async read() {
        return [accessKey('ml-dsa-65', ML_DSA_KEY), accessKey('ed25519', PUBLIC_KEY)]
      },
      async deleteRecord(_walletId, _accountId, _chainId, publicKey) {
        deleted.push(publicKey)
      }
    },
    pins: {
      async write(pin) {
        pins.push(pin.address)
      }
    },
    async notifyAccountsChanged() {},
    recordDiagnostic() {}
  })
}

function accessKey(scheme: 'ed25519' | 'ml-dsa-65', publicKey: string) {
  return {
    walletId: 'wallet',
    accountId: 'account',
    chainId: 'near:mainnet' as const,
    nearAccountId: IMPLICIT,
    scheme,
    publicKey,
    ...(scheme === 'ml-dsa-65' ? { publicKeyHash: 'hash' } : {}),
    signer:
      scheme === 'ml-dsa-65'
        ? { kind: 'wallet-seed' as const, accountIndex: 0 as const }
        : { kind: 'account' as const }
  }
}

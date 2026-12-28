import assert from 'node:assert/strict'
import { describe, it } from 'node:test'

import { nearImportContinueIntent } from '../../../../src/core/chains/near/mnemonic-import.ts'
import {
  decideSoftwareAddAccount,
  executeNearAccountChoiceCommit,
  mergeNearAddAccountChoice,
  parseNearAddAccountChoice,
  parseNearChoiceQuery,
  planAccountNetworkFamilySave,
  planNearAccountChoiceCommit,
  softwareMnemonicNearIsOn,
  type NearAccountChoiceCommitPlan,
  type NearAddAccountEntry,
  type NearChoiceEntry
} from '../../../../src/core/chains/near/near-choice-entry.ts'
import {
  accountNetworkFamiliesIncludingNear,
  isAccountNetworkEnabled,
  type AccountNetworkFamily
} from '../../../../src/core/wallet/account-network-selection.ts'

const IMPLICIT = 'ab'.repeat(32)
const NAMED = 'alice.near'
const NEAR_CHAIN = 'near:mainnet'

describe('NEAR account choice', () => {
  it('keeps NEAR off until the chosen identity is confirmed', async () => {
    const save = planAccountNetworkFamilySave({
      initial: ['zcash', 'evm'],
      selected: ['zcash', 'evm', 'near']
    })
    assert.equal(save.action, 'choose-near')
    assert.deepEqual(save.families, ['zcash', 'evm'])
    const wallet = memoryWallet([
      { id: 'account-1', derivationIndex: 2, families: ['zcash', 'evm'] }
    ])
    assert.equal(wallet.accounts[0]?.near, undefined)
    assert.equal(wallet.accounts[0]?.pin, undefined)
    assert.equal(wallet.accounts[0]?.families.includes('near'), false)

    const plan = choicePlan({
      entry: { kind: 'enable', walletId: 'wallet-1', accountId: 'account-1' },
      accountIndex: 2,
      selection: 'named',
      nearAccountId: NAMED,
      currentFamilies: ['zcash', 'evm'],
      currentChainIds: ['zcash:mainnet', 'eip155:1'],
      existingAccountId: null
    })
    assert.ok(plan)
    const committed = await executeNearAccountChoiceCommit(
      { entry: { kind: 'enable', walletId: 'wallet-1', accountId: 'account-1' }, plan },
      wallet.effects
    )
    assert.deepEqual(committed, { status: 'committed', accountId: 'account-1' })
    assert.equal(wallet.accounts.length, 1)
    assert.equal(wallet.created, 0)
    assert.equal(wallet.accounts[0]?.near?.identity, NAMED)
    assert.equal(wallet.accounts[0]?.near?.implicitAddress, IMPLICIT)
    assert.equal(wallet.accounts[0]?.pin?.address, NAMED)
    assert.equal(wallet.selectionBeforePin, false)
    assert.deepEqual(wallet.accounts[0]?.families, ['zcash', 'evm', 'near'])
    assert.deepEqual(wallet.accounts[0]?.chainIds, ['zcash:mainnet', 'eip155:1', NEAR_CHAIN])
  })

  it('does not create an account before add-account confirm, then keeps the selected families', async () => {
    assert.equal(
      decideSoftwareAddAccount(
        softwareMnemonicNearIsOn({
          nearChainEnabled: true,
          keySource: 'software',
          network: 'mainnet',
          accounts: [{ networkSelections: { mainnet: ['zcash', 'near'] } }]
        })
      ),
      'choose-near-account'
    )
    const wallet = memoryWallet([
      { id: 'account-0', derivationIndex: 0, families: ['zcash', 'near'] }
    ])
    const entry: NearAddAccountEntry = {
      kind: 'add-account',
      walletId: 'wallet-1',
      derivationIndex: 1,
      birthdayHeight: 100,
      selectedNetworkFamilies: ['evm', 'near']
    }
    assert.deepEqual(parseNearAddAccountChoice(entry)?.selectedNetworkFamilies, ['evm', 'near'])
    assert.equal(parseNearAddAccountChoice({ ...entry, selectedNetworkFamilies: [] }), null)
    const before = wallet.accounts.map(account => account.id)
    assert.equal(leaveAddAccount(entry), null)
    assert.deepEqual(
      wallet.accounts.map(account => account.id),
      before
    )

    const plan = choicePlan({
      entry,
      accountIndex: 1,
      selection: 'named',
      nearAccountId: NAMED,
      currentFamilies: undefined,
      currentChainIds: undefined,
      existingAccountId: null
    })
    assert.ok(plan)
    assert.equal(plan.allocateAccount, true)
    const committed = await executeNearAccountChoiceCommit({ entry, plan }, wallet.effects)
    assert.equal(committed.status, 'committed')
    assert.equal(wallet.accounts.length, 2)
    assert.equal(wallet.created, 1)
    const added = wallet.accounts[1]
    assert.equal(added?.derivationIndex, 1)
    assert.equal(added?.near?.identity, NAMED)
    assert.equal(added?.families.includes('near'), true)
    assert.equal(added?.families.includes('evm'), true)
    assert.deepEqual(added?.families, ['evm', 'near'])
    assert.equal(added?.chainIds, undefined)
    assert.deepEqual(
      planNearAccountChoiceCommit({
        ...planInput({ kind: 'add-account', walletId: 'wallet-1', derivationIndex: 1 }, 1, null),
        currentFamilies: undefined
      })?.families,
      accountNetworkFamiliesIncludingNear(undefined)
    )
    assert.equal(wallet.birthdays[0], 100)
    assert.equal(wallet.session, null)
  })

  it('creates immediately and writes no NEAR account when NEAR is off', () => {
    assert.equal(decideSoftwareAddAccount(false), 'create-now')
    assert.equal(
      softwareMnemonicNearIsOn({
        nearChainEnabled: true,
        keySource: 'software',
        network: 'mainnet',
        accounts: [{ networkSelections: { mainnet: ['zcash', 'evm'] } }]
      }),
      false
    )
    assert.equal(
      softwareMnemonicNearIsOn({
        nearChainEnabled: false,
        keySource: 'software',
        network: 'mainnet',
        accounts: [{ networkSelections: { mainnet: ['near'] } }]
      }),
      false
    )
    assert.equal(
      softwareMnemonicNearIsOn({
        nearChainEnabled: true,
        keySource: 'ledger',
        network: 'mainnet',
        accounts: [{ networkSelections: { mainnet: ['near'] } }]
      }),
      false
    )
    assert.equal(
      isAccountNetworkEnabled({ networkSelections: undefined }, 'mainnet', 'near'),
      false
    )
    assert.equal(isAccountNetworkEnabled({ networkSelections: undefined }, 'mainnet', 'evm'), true)
    const turnedOff = planAccountNetworkFamilySave({
      initial: ['zcash', 'evm', 'near'],
      selected: ['zcash', 'evm']
    })
    assert.equal(turnedOff.action, 'save')
    assert.deepEqual(turnedOff.families, ['zcash', 'evm'])
  })

  it('finishes a partial add-account without allocating another index', async () => {
    const wallet = memoryWallet([{ id: 'account-0', derivationIndex: 0 }])
    wallet.failSaves = 1
    const entry: NearAddAccountEntry = {
      kind: 'add-account',
      walletId: 'wallet-1',
      derivationIndex: 3
    }
    const plan = choicePlan({
      entry,
      accountIndex: 3,
      selection: 'named',
      nearAccountId: NAMED,
      currentFamilies: undefined,
      currentChainIds: undefined,
      existingAccountId: null
    })
    assert.ok(plan)
    await assert.rejects(() => executeNearAccountChoiceCommit({ entry, plan }, wallet.effects))
    assert.equal(wallet.created, 1)
    assert.equal(wallet.accounts.length, 2)
    assert.equal(wallet.accounts[1]?.near, undefined)
    const createdId = wallet.accounts[1]?.id
    assert.equal(wallet.session?.createdAccountId, createdId)
    assert.equal(mergeNearAddAccountChoice(entry, wallet.session)?.createdAccountId, createdId)
    assert.equal(
      planNearAccountChoiceCommit({
        ...planInput(entry, 3, null),
        entry: { ...entry, createdAccountId: 'other-account' },
        existingAccountId: createdId ?? null
      }),
      null
    )
    assert.equal(
      planNearAccountChoiceCommit({
        ...planInput(entry, 3, null),
        entry: { ...entry, createdAccountId: createdId },
        existingAccountId: null
      }),
      null
    )

    const retryEntry = mergeNearAddAccountChoice(entry, wallet.session)
    assert.ok(retryEntry)
    const retry = choicePlan({
      entry: retryEntry,
      accountIndex: 3,
      selection: 'named',
      nearAccountId: NAMED,
      currentFamilies: undefined,
      currentChainIds: undefined,
      existingAccountId: createdId ?? null
    })
    assert.ok(retry)
    assert.equal(retry.allocateAccount, false)
    const committed = await executeNearAccountChoiceCommit(
      { entry: retryEntry, plan: retry },
      wallet.effects
    )
    assert.deepEqual(committed, { status: 'committed', accountId: createdId })
    assert.equal(wallet.created, 1)
    assert.equal(wallet.accounts.length, 2)
    assert.equal(wallet.accounts[1]?.near?.identity, NAMED)
    assert.equal(wallet.accounts[1]?.families.includes('evm'), true)
    assert.equal(wallet.session, null)
  })

  it('shows the chooser for a missing testnet account and still shortcuts onboarding import', async () => {
    assert.deepEqual(
      nearImportContinueIntent({
        network: 'testnet',
        namedCandidateCount: 0,
        boundImplicitCandidateCount: 0,
        mlDsaFullAccess: false
      }),
      { type: 'implicit', mlDsaFullAccess: false }
    )
    assert.equal(
      planNearAccountChoiceCommit({
        ...planInput({ kind: 'enable', walletId: 'wallet-1', accountId: 'account-1' }, 0, null),
        network: 'testnet',
        selection: 'implicit',
        implicitExists: false
      }),
      null
    )
    const adopt = planNearAccountChoiceCommit({
      ...planInput({ kind: 'add-account', walletId: 'wallet-1', derivationIndex: 4 }, 4, null),
      network: 'testnet',
      selection: 'named',
      implicitExists: false
    })
    assert.equal(adopt?.startOnChain, null)
    assert.equal(adopt?.identity, NAMED)
    const explicit = planNearAccountChoiceCommit({
      ...planInput({ kind: 'enable', walletId: 'wallet-1', accountId: 'account-1' }, 2, null),
      selection: 'implicit',
      implicitExists: false,
      nearAccountId: IMPLICIT
    })
    assert.equal(explicit?.startOnChain, 'implicit')
    assert.equal(explicit?.accountIndex, 2)
    const wallet = memoryWallet([{ id: 'account-0', derivationIndex: 0 }])
    const before = wallet.accounts.length
    const missing = planNearAccountChoiceCommit({
      ...planInput({ kind: 'add-account', walletId: 'wallet-1', derivationIndex: 4 }, 4, null),
      selection: 'implicit',
      implicitExists: false,
      nearAccountId: IMPLICIT,
      ed25519FullAccess: false
    })
    assert.equal(missing?.startOnChain, 'implicit')
    assert.ok(missing)
    wallet.openResult = false
    const blocked = await executeNearAccountChoiceCommit(
      {
        entry: { kind: 'add-account', walletId: 'wallet-1', derivationIndex: 4 },
        plan: missing
      },
      wallet.effects
    )
    assert.equal(blocked.status, 'unavailable')
    assert.equal(wallet.accounts.length, before)
    assert.equal(wallet.created, 0)
    assert.equal(wallet.opens, 1)
    assert.equal(
      wallet.accounts.some(account => account.pin !== undefined),
      false
    )
    const nearOnly = planNearAccountChoiceCommit({
      ...planInput(
        { kind: 'enable', walletId: 'wallet-1', accountId: 'account-1', nearOnly: true },
        0,
        null
      ),
      selection: 'implicit',
      implicitExists: true,
      currentFamilies: ['zcash', 'evm'],
      currentChainIds: ['zcash:mainnet', 'eip155:1']
    })
    assert.deepEqual(nearOnly?.families, ['near'])
    assert.deepEqual(nearOnly?.chainIds, ['near:mainnet'])
    const parsed = parseNearChoiceQuery(
      '?source=enable&walletId=wallet-1&accountId=account-1&nearOnly=1'
    )
    assert.equal(parsed.status, 'ready')
    if (parsed.status === 'ready' && parsed.entry.kind === 'enable') {
      assert.equal(parsed.entry.nearOnly, true)
    }
    assert.equal(parseNearChoiceQuery('').status, 'onboarding')
    assert.equal(parseNearChoiceQuery('?source=enable&walletId=wallet-1').status, 'invalid')
    const ready = parseNearChoiceQuery('?source=add-account&walletId=wallet-1&derivationIndex=4')
    assert.equal(ready.status, 'ready')
    if (ready.status === 'ready') assert.equal(ready.entry.kind, 'add-account')
  })
})

function choicePlan(input: {
  readonly entry: Exclude<NearChoiceEntry, { kind: 'onboarding' }>
  readonly accountIndex: number
  readonly selection: 'named' | 'implicit'
  readonly nearAccountId: string
  readonly currentFamilies: readonly AccountNetworkFamily[] | undefined
  readonly currentChainIds: readonly string[] | undefined
  readonly existingAccountId: string | null
  readonly network?: 'mainnet' | 'testnet'
  readonly implicitExists?: boolean
}): NearAccountChoiceCommitPlan | null {
  return planNearAccountChoiceCommit({
    ...planInput(input.entry, input.accountIndex, input.existingAccountId),
    selection: input.selection,
    nearAccountId: input.nearAccountId,
    currentFamilies: input.currentFamilies,
    currentChainIds: input.currentChainIds,
    ...(input.network === undefined ? {} : { network: input.network }),
    ...(input.implicitExists === undefined ? {} : { implicitExists: input.implicitExists })
  })
}

function planInput(
  entry: Exclude<NearChoiceEntry, { kind: 'onboarding' }>,
  accountIndex: number,
  existingAccountId: string | null
) {
  return {
    entry,
    accountIndex,
    network: 'mainnet' as const,
    wordCount: 12 as const,
    selection: 'named' as const,
    nearAccountId: NAMED,
    mlDsaFullAccess: false,
    implicitAddress: IMPLICIT,
    implicitExists: true,
    ed25519FullAccess: true,
    blocked: false,
    currentFamilies: undefined,
    currentChainIds: undefined,
    nearChainId: NEAR_CHAIN,
    existingAccountId
  }
}

function leaveAddAccount(entry: NearAddAccountEntry): NearAddAccountEntry | null {
  const stored = parseNearAddAccountChoice(entry)
  if (!stored?.createdAccountId) return null
  return stored
}

interface MemoryAccount {
  id: string
  derivationIndex: number
  families: AccountNetworkFamily[]
  chainIds?: readonly string[]
  near?: { identity: string; implicitAddress: string }
  pin?: { address: string; implicitAddress: string }
}

function memoryWallet(
  seed: readonly { id: string; derivationIndex: number; families?: AccountNetworkFamily[] }[]
) {
  const accounts: MemoryAccount[] = seed.map(account => ({
    id: account.id,
    derivationIndex: account.derivationIndex,
    families: [...(account.families ?? [])]
  }))
  let created = 0
  let failSaves = 0
  let opens = 0
  let openResult = true
  let session: NearAddAccountEntry | null = null
  const birthdays: number[] = []
  let selectionBeforePin = false
  const effects = {
    async createAccount(input: {
      walletId: string
      derivationIndex: number
      birthdayHeight?: number
    }) {
      created += 1
      if (input.birthdayHeight !== undefined) birthdays.push(input.birthdayHeight)
      const account = {
        id: `account-${input.derivationIndex}`,
        derivationIndex: input.derivationIndex,
        families: []
      }
      accounts.push(account)
      return { accountId: account.id, derivationIndex: account.derivationIndex }
    },
    async rememberCreatedAccount(entry: NearAddAccountEntry) {
      session = entry
    },
    async saveNearIdentity(input: {
      accountId: string
      plan: { pin: 'implicit' | string | null }
      selectedAccountId: string | null
    }) {
      if (failSaves > 0) {
        failSaves -= 1
        throw new Error('NEAR commit failed')
      }
      const account = accounts.find(item => item.id === input.accountId)
      if (!account) throw new Error('missing account')
      const address =
        input.plan.pin === 'implicit' ? IMPLICIT : (input.selectedAccountId ?? input.plan.pin)
      if (address) account.pin = { address, implicitAddress: IMPLICIT }
    },
    async writeChainAccount(input: {
      accountId: string
      identity: string
      implicitAddress: string
    }) {
      const account = accounts.find(item => item.id === input.accountId)
      if (!account) throw new Error('missing account')
      account.near = { identity: input.identity, implicitAddress: input.implicitAddress }
    },
    async openChain() {
      opens += 1
      return openResult
    },
    async startOnChainAccount() {
      return true
    },
    async setSelection(input: {
      accountId: string
      families: readonly AccountNetworkFamily[]
      chainIds: readonly string[] | undefined
    }) {
      const account = accounts.find(item => item.id === input.accountId)
      if (!account?.pin) selectionBeforePin = true
      if (!account) throw new Error('missing account')
      account.families = [...input.families]
      account.chainIds = input.chainIds
    },
    async sync() {},
    async clearAddAccountChoice() {
      session = null
    }
  }
  return {
    accounts,
    birthdays,
    effects,
    get created() {
      return created
    },
    get opens() {
      return opens
    },
    set openResult(value: boolean) {
      openResult = value
    },
    get session() {
      return session
    },
    get selectionBeforePin() {
      return selectionBeforePin
    },
    set failSaves(value: number) {
      failSaves = value
    }
  }
}

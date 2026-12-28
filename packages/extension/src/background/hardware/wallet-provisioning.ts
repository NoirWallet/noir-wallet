import { assertNewPassword } from '@/core/wallet/password-policy'
import {
  createLedgerMultichainHardwareCredential,
  parseKeystoneHardwareCredential,
  parseLedgerHardwareCredential,
  type LedgerHardwareCredential
} from '@/core/wallet/hardware-wallet-data'
import {
  alignLedgerAccountsToRetainedZcashIndex,
  ledgerPublicAccountEquals,
  type LedgerMultichainHardwareCredential,
  type LedgerPublicAccount
} from '@/core/wallet/ledger-hardware-credential'
import {
  assertRetainedDisabledLedgerAccounts,
  assertRetainedDisabledLedgerProjections
} from '@/core/wallet/ledger-feature-policy'
import {
  IndexedDbCredentialRepository,
  IndexedDbStorageV2Repository
} from '@/infrastructure/persistence/repositories'
import { readActiveLedgerHardwareCredential } from '@/infrastructure/keyring/active-hardware-credential-inventory'
import {
  newLedgerZcashIdentity,
  type LedgerHardwareProvisioningResult
} from '@/infrastructure/keyring/ledger-hardware-provisioning-coordinator'
import {
  newKeystoneZcashIdentity,
  type KeystoneHardwareProvisioningResult
} from '@/infrastructure/keyring/keystone-hardware-provisioning-coordinator'
import { readActiveStorageV2Snapshot } from '@/core/keyring/application/active-storage-v2-snapshot'
import { parseKeyDomainId } from '@/core/keyring/domain'
import { getZcashChainId } from '@/core/chains/registry'
import { areNewHardwareWalletFamiliesEnabled } from '@/core/chains/feature-runtime-policy'
import { SecureStorage } from '@/infrastructure/keyring/secure-storage'
import { DEFAULT_NETWORK } from '@/infrastructure/chains/runtime-network'
import { getZip32AccountPath } from '@/lib/zcash-derivation'
import { rehydrateWalletStore, useWalletStore } from '@/store/wallet-store'
import { credentialLifecycle } from '../wallet/credential-lifecycle'
import { credentialSession } from '../wallet/credential-session'
import { backgroundZcashWalletRuntime } from '../chains/zcash/zcash-wallet-runtime'
import { syncScheduler } from '../sync/sync-scheduler'

export interface ProvisionHardwareWalletInput {
  readonly credential: unknown
  readonly displayName: string
  readonly password?: string
  readonly birthdayHeight?: number
  readonly existingKeyDomainId?: string
  readonly anchorProof?: LedgerPublicAccount
}

export type HardwareProvisioningResult =
  | LedgerHardwareProvisioningResult
  | KeystoneHardwareProvisioningResult

async function refreshHardwareSession(password: string, firstWallet: boolean) {
  const descriptor = await credentialSession.unlock(password)
  if (!descriptor) throw new Error('Hardware Wallet provisioning produced an empty session')
  if (firstWallet) {
    await Promise.all([SecureStorage.resetLoginAttempts(), SecureStorage.saveLastActivityTime()])
  }
}

async function activeLedgerAccountForZcash(
  keyDomainId: string,
  password: string,
  anchorProof: LedgerPublicAccount | undefined,
  zcashAccount: Extract<LedgerPublicAccount, { family: 'zcash' }>
): Promise<string> {
  const snapshot = await readActiveStorageV2Snapshot(new IndexedDbStorageV2Repository())
  const domain = snapshot?.keyDomains.find(item => item.id === keyDomainId)
  if (
    !snapshot ||
    !domain ||
    domain.source.kind !== 'hardware' ||
    domain.source.vendor !== 'ledger'
  ) {
    throw new Error('Existing Ledger Wallet was not found')
  }
  const active = await readActiveLedgerHardwareCredential(
    new IndexedDbCredentialRepository(),
    snapshot,
    domain.id,
    password
  )
  if (
    active.schemaVersion !== 3 ||
    !anchorProof ||
    !active.accountExport.accounts.some(account => ledgerPublicAccountEquals(account, anchorProof))
  ) {
    throw new Error('A fresh Ledger anchor matching the active Wallet is required')
  }
  const account = snapshot.accounts.find(
    item => item.keyDomainId === domain.id && item.accountIndex === zcashAccount.accountIndex
  )
  if (!account) throw new Error('Ledger Zcash projection requires an existing logical Account')
  if (
    snapshot.chainAccounts.some(
      item =>
        item.scope.keyDomainId === keyDomainId &&
        item.scope.chainId === getZcashChainId(DEFAULT_NETWORK)
    ) &&
    !active.accountExport.accounts.some(item => ledgerPublicAccountEquals(item, zcashAccount))
  ) {
    throw new Error('Ledger Zcash projection does not match the active credential')
  }
  return account.id
}

function ledgerCredential(
  credential: LedgerHardwareCredential
): LedgerMultichainHardwareCredential {
  if (credential.schemaVersion === 3) return credential
  const { accountHdIndex, ufvk } = credential.accountExport
  return createLedgerMultichainHardwareCredential({
    deviceModel: credential.deviceModel,
    deviceName: credential.deviceName,
    ledgerSigningTransport: credential.ledgerSigningTransport,
    accounts: [
      {
        family: 'zcash',
        accountIndex: accountHdIndex,
        accountHdIndex,
        ufvk,
        derivationPath: getZip32AccountPath(DEFAULT_NETWORK, accountHdIndex),
        network: DEFAULT_NETWORK
      }
    ]
  })
}

async function provisionLedgerMultichain(
  input: ProvisionHardwareWalletInput,
  credential: LedgerMultichainHardwareCredential,
  password: string,
  isFirstWallet: boolean
) {
  if (
    !areNewHardwareWalletFamiliesEnabled(credential.capabilities, __ENABLED_CHAIN_FEATURE_FLAGS__)
  ) {
    if (!input.existingKeyDomainId) {
      throw new Error('Ledger account chain is not enabled in this build')
    }
    const snapshot = await readActiveStorageV2Snapshot(new IndexedDbStorageV2Repository())
    if (!snapshot) throw new Error('Active Ledger Wallet is unavailable')
    const prior = await readActiveLedgerHardwareCredential(
      new IndexedDbCredentialRepository(),
      snapshot,
      parseKeyDomainId(input.existingKeyDomainId),
      password
    )
    if (prior.schemaVersion !== 3) {
      throw new Error('Ledger account chain is not enabled in this build')
    }
    const disabled = assertRetainedDisabledLedgerAccounts(
      prior.accountExport.accounts,
      credential.accountExport.accounts,
      input.anchorProof,
      __ENABLED_CHAIN_FEATURE_FLAGS__
    )
    assertRetainedDisabledLedgerProjections(
      snapshot,
      input.existingKeyDomainId,
      DEFAULT_NETWORK,
      disabled
    )
  }
  const zcashAccounts = credential.accountExport.accounts.filter(
    (account): account is Extract<LedgerPublicAccount, { family: 'zcash' }> =>
      account.family === 'zcash' && account.network === DEFAULT_NETWORK
  )
  if (zcashAccounts.length > 1)
    throw new Error('Only one Zcash account per Ledger Wallet can be projected')
  const zcash = zcashAccounts[0]
  if (!zcash && input.birthdayHeight !== undefined) {
    throw new Error('Birthday height requires a Zcash Ledger account')
  }
  const birthdayHeight = validateBirthdayHeight(zcash?.birthdayHeight ?? input.birthdayHeight)
  const { existingKeyDomainId, anchorProof, displayName } = input
  const options = {
    displayName,
    password,
    network: DEFAULT_NETWORK,
    existingKeyDomainId,
    anchorProof
  }
  if (!zcash) {
    if (isFirstWallet) await credentialLifecycle.assertWalletSetupAvailable()
    const result = await credentialLifecycle.provisionLedgerHardware({ ...options, credential })
    await refreshHardwareSession(password, isFirstWallet)
    return result
  }
  const aligned = existingKeyDomainId
    ? { credential, anchor: zcash }
    : alignLedgerAccountsToRetainedZcashIndex(credential, zcash)
  const retained = existingKeyDomainId && useWalletStore.getState().getWallet(existingKeyDomainId)
  if (retained) {
    const data = await credentialLifecycle.readHardwareWalletData(retained.id, password)
    if (
      retained.keySource !== 'ledger' ||
      data?.ufvk !== zcash.ufvk ||
      data.accountHdIndex !== zcash.accountHdIndex
    ) {
      throw new Error('Ledger Zcash Wallet does not match the device export')
    }
    const account = retained.accounts.find(item => item.derivationIndex === zcash.accountHdIndex)
    if (!account) throw new Error('Ledger Zcash account is missing')
    const result = await credentialLifecycle.provisionLedgerHardware({
      ...options,
      credential,
      zcashProjection: {
        accountId: account.id,
        accountIndex: zcash.accountIndex,
        addresses: account.addresses
      }
    })
    await refreshHardwareSession(password, false)
    return result
  }
  const identity = existingKeyDomainId
    ? {
        walletId: existingKeyDomainId,
        accountId: await activeLedgerAccountForZcash(
          existingKeyDomainId,
          password,
          anchorProof,
          zcash
        )
      }
    : await newLedgerZcashIdentity(aligned.credential, aligned.anchor.accountIndex)
  return provisionZcashHardware(password, {
    ...identity,
    name: displayName,
    ufvk: zcash.ufvk,
    seedFingerprintHex: '0'.repeat(64),
    accountHdIndex: zcash.accountHdIndex,
    keySource: 'ledger',
    existingLedgerWalletId: existingKeyDomainId,
    birthdayHeight,
    async provision({ walletId, accountId, addresses, reconnect }) {
      if (isFirstWallet) await credentialLifecycle.assertWalletSetupAvailable()
      return credentialLifecycle.provisionLedgerHardware({
        ...options,
        credential: aligned.credential,
        ...(reconnect && !existingKeyDomainId
          ? { existingKeyDomainId: walletId, anchorProof: aligned.anchor }
          : {}),
        zcashProjection: { accountId, accountIndex: aligned.anchor.accountIndex, addresses }
      })
    }
  })
}

function validateBirthdayHeight(value: number | undefined): number | undefined {
  if (value === undefined) return undefined
  if (!Number.isSafeInteger(value) || value < 0) throw new Error('Invalid birthday height')
  return value
}

async function ensureZcashRuntimePassword(password: string): Promise<void> {
  await backgroundZcashWalletRuntime.initialize()
  const sessionPassword = backgroundZcashWalletRuntime.getSessionPassword()
  if (sessionPassword === password) return
  if (sessionPassword !== null) throw new Error('Hardware Wallet session changed')
  if (useWalletStore.getState().wallets.length === 0) {
    backgroundZcashWalletRuntime.establishProvisioningPasswordForEmptyRetainedInventory(password)
    return
  }
  const unlocked = await backgroundZcashWalletRuntime.unlock(password, {
    skipFailCount: true,
    allowMissingCredentialRecovery: true
  })
  if (!unlocked.success) throw new Error('Hardware Wallet provisioning session is invalid')
}

async function provisionZcashHardware(
  password: string,
  params: Parameters<typeof backgroundZcashWalletRuntime.createHardwareWallet>[0]
) {
  syncScheduler.pauseForTx()
  syncScheduler.abortSync()
  try {
    await ensureZcashRuntimePassword(password)
    let result: HardwareProvisioningResult
    credentialSession.holdDescriptorRemoval()
    try {
      result = await backgroundZcashWalletRuntime.createHardwareWallet(params)
      await refreshHardwareSession(password, false)
    } finally {
      credentialSession.releaseDescriptorRemoval()
    }
    const unlocked = await backgroundZcashWalletRuntime.unlock(password, { skipFailCount: true })
    if (!unlocked.success) throw new Error('Hardware Wallet provisioning could not restore Wallet')
    await Promise.all([SecureStorage.resetLoginAttempts(), SecureStorage.saveLastActivityTime()])
    syncScheduler.onRequestSync()
    return result
  } catch (error) {
    await Promise.allSettled([backgroundZcashWalletRuntime.lock(), credentialSession.lock()])
    throw error
  } finally {
    syncScheduler.resumeAfterTx()
  }
}

export async function provisionHardwareWallet(
  input: ProvisionHardwareWalletInput,
  vendor: 'keystone' | 'ledger'
) {
  const credential =
    vendor === 'keystone'
      ? parseKeystoneHardwareCredential(input.credential)
      : parseLedgerHardwareCredential(input.credential)
  if (
    credential.vendor === 'keystone' &&
    !areNewHardwareWalletFamiliesEnabled(credential.capabilities, __ENABLED_CHAIN_FEATURE_FLAGS__)
  ) {
    throw new Error('Hardware Wallet chain is not enabled in this build')
  }
  const birthdayHeight = validateBirthdayHeight(input.birthdayHeight)
  if (
    credential.vendor === 'keystone' &&
    credential.accountExport.protocol !== 'zcash-accounts-v1' &&
    birthdayHeight !== undefined
  ) {
    throw new Error('Birthday height is only valid for Zcash hardware Wallets')
  }
  if (
    typeof input.displayName !== 'string' ||
    input.displayName.length === 0 ||
    input.displayName.length > 128 ||
    input.displayName.trim() !== input.displayName
  ) {
    throw new Error('Invalid hardware Wallet name')
  }

  await rehydrateWalletStore()
  const hasZcashWallet = useWalletStore.getState().wallets.length > 0
  const activeWalletSetMode = await credentialLifecycle.getActiveWalletSetMode()
  const isFirstWallet = !hasZcashWallet && activeWalletSetMode === 'inactive'
  if (isFirstWallet) await credentialLifecycle.assertWalletSetupAvailable()
  const isInterruptedFirstWalletRecovery =
    !hasZcashWallet &&
    activeWalletSetMode === 'native-v2-hardware-only' &&
    !(await credentialSession.hasUnlockSession()) &&
    input.password !== undefined
  let password: string
  if (isFirstWallet || isInterruptedFirstWalletRecovery) {
    if (input.password === undefined) throw new Error('A password is required for the first Wallet')
    assertNewPassword(input.password)
    password = input.password
    if (isInterruptedFirstWalletRecovery) {
      const descriptor = await credentialSession.unlock(password)
      if (!descriptor) throw new Error('Hardware Wallet recovery produced an empty session')
    }
  } else {
    if (input.password !== undefined) {
      throw new Error('An existing Wallet must use the active global password session')
    }
    if (!(await credentialSession.hasUnlockSession())) {
      throw new Error('Wallet is locked. Please unlock and try again.')
    }
    password = await credentialSession.getProvisioningPassword()
  }

  if (
    credential.vendor === 'keystone' &&
    credential.accountExport.protocol === 'zcash-accounts-v1'
  ) {
    const { ufvk, accountHdIndex, seedFingerprintHex } = credential.accountExport
    return provisionZcashHardware(password, {
      ...(await newKeystoneZcashIdentity(credential, DEFAULT_NETWORK)),
      name: input.displayName,
      keySource: 'keystone',
      ufvk,
      accountHdIndex,
      seedFingerprintHex,
      birthdayHeight,
      async provision({ walletId, accountId, addresses }) {
        if (isFirstWallet) await credentialLifecycle.assertWalletSetupAvailable()
        return credentialLifecycle.provisionKeystoneHardware({
          credential,
          displayName: input.displayName,
          password,
          network: DEFAULT_NETWORK,
          zcashProjection: { walletId, accountId, addresses }
        })
      }
    })
  }
  if (credential.vendor === 'ledger') {
    return provisionLedgerMultichain(input, ledgerCredential(credential), password, isFirstWallet)
  }
  const result = await credentialLifecycle.provisionKeystoneHardware({
    credential,
    displayName: input.displayName,
    password,
    network: DEFAULT_NETWORK
  })
  if (isFirstWallet) await refreshHardwareSession(password, true)
  return result
}

export function provisionKeystoneHardware(input: ProvisionHardwareWalletInput) {
  return provisionHardwareWallet(input, 'keystone')
}

export async function provisionLedgerHardware(input: ProvisionHardwareWalletInput) {
  const result = await provisionHardwareWallet(input, 'ledger')
  void chrome.runtime.sendMessage({ type: 'ACCOUNT_CONTEXT_CHANGED' }).catch(() => {})
  return result
}

interface LedgerProvisionAccountSnapshot {
  readonly accounts: readonly {
    readonly id: string
    readonly keyDomainId: string
    readonly accountIndex: number
  }[]
  readonly chainAccounts: readonly {
    readonly scope: { readonly keyDomainId: string; readonly accountId: string }
  }[]
}

function lowestLogicalAccount<Account extends { readonly accountIndex: number }>(
  accounts: readonly Account[]
): Account {
  return accounts.reduce((best, account) =>
    account.accountIndex < best.accountIndex ? account : best
  )
}

function ledgerAccountChainCount(
  snapshot: LedgerProvisionAccountSnapshot | null,
  keyDomainId: string,
  accountId: string
): number {
  return (
    snapshot?.chainAccounts.filter(
      chain => chain.scope.keyDomainId === keyDomainId && chain.scope.accountId === accountId
    ).length ?? 0
  )
}

/** Resolve the logical Account created or extended by the latest Ledger provision. */
export function provisionedLedgerAccountId(input: {
  readonly keyDomainId: string
  readonly previous: LedgerProvisionAccountSnapshot | null
  readonly next: LedgerProvisionAccountSnapshot
}): string {
  const domainAccounts = input.next.accounts.filter(
    account => account.keyDomainId === input.keyDomainId
  )
  if (domainAccounts.length === 0) throw new Error('Ledger provisioning produced no account')
  const previousIds = new Set(
    (input.previous?.accounts ?? [])
      .filter(account => account.keyDomainId === input.keyDomainId)
      .map(account => account.id)
  )
  const added = domainAccounts.filter(account => !previousIds.has(account.id))
  if (added.length > 0) return lowestLogicalAccount(added).id
  const grown = domainAccounts.filter(
    account =>
      ledgerAccountChainCount(input.next, input.keyDomainId, account.id) >
      ledgerAccountChainCount(input.previous, input.keyDomainId, account.id)
  )
  if (grown.length > 0) return lowestLogicalAccount(grown).id
  return lowestLogicalAccount(domainAccounts).id
}

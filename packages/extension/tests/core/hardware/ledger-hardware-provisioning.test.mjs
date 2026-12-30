import assert from 'node:assert/strict'
import { it } from 'node:test'
import { secp256k1 } from '@noble/curves/secp256k1'
import { ed25519 } from '@noble/curves/ed25519'
import { HDKey } from '@scure/bip32'
import { utils } from 'near-api-js'
import { publicKeyToAddress } from 'viem/accounts'
import { deriveLedgerBitcoinAddress } from '../../../src/lib/ledger/bitcoin-model.ts'
import {
  createLedgerMultichainHardwareCredential,
  parseLedgerMultichainHardwareCredential
} from '../../../src/core/wallet/ledger-hardware-credential.ts'
import { getZcashChainId } from '../../../src/core/chains/registry/index.ts'
import { encodeSolanaBase58 } from '../../../src/infrastructure/chains/solana/solana-rpc-codecs.ts'
import {
  LedgerHardwareProvisioningCoordinator,
  newLedgerZcashIdentity,
  repairLedgerNamedNearImplicitAddresses,
  storageNeedsLedgerNamedNearImplicitRepair
} from '../../../src/infrastructure/keyring/ledger-hardware-provisioning-coordinator.ts'
import { CredentialPasswordChangeCoordinator } from '../../../src/infrastructure/keyring/migration/credential-password-change-coordinator.ts'
import { CredentialRemovalCoordinator } from '../../../src/infrastructure/keyring/migration/credential-removal-coordinator.ts'
import { readActiveLedgerHardwareCredential } from '../../../src/infrastructure/keyring/active-hardware-credential-inventory.ts'
import {
  ledgerMultichainCredentialEquals,
  readHardwareCredentialEnvelope
} from '../../../src/infrastructure/keyring/migration/hardware-credential-password-change.ts'
import { InMemoryCredentialRepository } from '../../../src/infrastructure/persistence/repositories/in-memory-credential-repository.ts'
import { SecureStorage } from '../../../src/infrastructure/keyring/secure-storage.ts'
import {
  HardwareEvmSigningContextResolver,
  provisionHardwarePrivateAccount
} from '../../../src/infrastructure/keyring/hardware-evm-signing-context.ts'

class MemoryStorage {
  pointer = null
  snapshots = new Map()
  failCommit = false
  interruptAfterCommit = false
  async getActivePointer() {
    return this.pointer
  }
  async getSnapshot(id) {
    return this.snapshots.get(id) ?? null
  }
  async stage(snapshot) {
    const current = this.snapshots.get(snapshot.manifest.generationId)
    if (current && JSON.stringify(current) !== JSON.stringify(snapshot))
      throw new Error('generation conflict')
    this.snapshots.set(snapshot.manifest.generationId, snapshot)
  }
  async commit(pointer, expected) {
    if (this.failCommit) {
      this.failCommit = false
      throw new Error('injected commit failure')
    }
    if ((this.pointer?.generationId ?? null) !== expected) return 'active-generation-changed'
    this.pointer = pointer
    if (this.interruptAfterCommit) {
      this.interruptAfterCommit = false
      throw new Error('worker stopped')
    }
    return 'committed'
  }
  async discardUncommittedGeneration(id) {
    this.snapshots.delete(id)
  }
}

const solanaBytes = ed25519.getPublicKey(new Uint8Array(32).fill(7))
const solanaKey = encodeSolanaBase58(solanaBytes)
const nearBytes = ed25519.getPublicKey(new Uint8Array(32).fill(8))
const evmPublicKey = `0x${secp256k1.getPublicKey(new Uint8Array(32).fill(3), false).reduce((hex, byte) => hex + byte.toString(16).padStart(2, '0'), '')}`
const evmAccount = {
  family: 'evm',
  accountIndex: 0,
  derivationPath: "m/44'/60'/7'/0/2",
  publicKey: evmPublicKey,
  address: publicKeyToAddress(evmPublicKey).toLowerCase()
}
const solanaAccount = {
  family: 'solana',
  accountIndex: 0,
  derivationPath: "m/44'/501'/0'",
  publicKey: solanaKey,
  address: solanaKey
}
const nearAccount = {
  family: 'near',
  accountIndex: 0,
  derivationPath: "m/44'/397'/0'/0'/1'",
  publicKey: `ed25519:${utils.serialize.base_encode(nearBytes)}`,
  address: Buffer.from(nearBytes).toString('hex')
}
const bitcoinMaster = HDKey.fromMasterSeed(new Uint8Array(32).fill(5))
const bitcoinRoot = bitcoinMaster.derive("m/84'/0'/8'")
const bitcoinReceive = deriveLedgerBitcoinAddress(
  bitcoinRoot.publicExtendedKey,
  'mainnet',
  false,
  0
)
const bitcoinAccount = {
  family: 'bitcoin',
  accountIndex: 0,
  derivationPath: "m/84'/0'/8'",
  network: 'mainnet',
  xpub: bitcoinRoot.publicExtendedKey,
  masterFingerprintHex: bitcoinMaster.fingerprint.toString(16).padStart(8, '0'),
  publicKey: bitcoinReceive.publicKey,
  address: bitcoinReceive.address
}
const zcashAccount = {
  family: 'zcash',
  accountIndex: 0,
  derivationPath: "m/32'/133'/0'",
  network: 'mainnet',
  ufvk: 'uview1test-only',
  accountHdIndex: 0
}
const credential = accounts =>
  createLedgerMultichainHardwareCredential({
    accounts,
    deviceModel: 'nanoX',
    deviceName: 'Ledger Nano X'
  })
const input = value => ({
  credential: value,
  displayName: 'Ledger',
  password: 'test-ledger-password',
  network: 'mainnet'
})

const legacyEvmAccount = {
  family: 'evm',
  accountIndex: 0,
  alignedIndex: 7,
  derivationPath: "m/44'/60'/0'/7",
  publicKey: '0x0332e2bdf0ffcee4fc605593fdda43b3db0fab8226985a3402d6d196c2b91d591a',
  address: '0xbbc0490d911c118849f2460d80b190af02b3d64d'
}
const incognito = {
  derivationPath: "m/44'/60'/1000000'/7",
  publicKey: '0x022a8095985089829f6589b16b7711018839065d9a9aa1dad857508f2a8a6aea5c',
  address: '0xc8b0fb04c3729a6e99845f21995c1865a252e586'
}

function incognitoOptions(storageRepository, credentialRepository) {
  return {
    storageRepository,
    credentialRepository,
    network: 'mainnet',
    credentials: {
      getUnlockEpoch: async () => 'unlocked',
      getProvisioningPassword: async () => 'test-ledger-password'
    }
  }
}

function bindPrivate(options, account, confirmed = incognito) {
  return provisionHardwarePrivateAccount(options, account, {
    epoch: 'unlocked',
    enabled: true,
    available: () => true,
    withAccountLock: commit => commit(),
    resolveConfirmation: vendor =>
      vendor === 'ledger' &&
      (async ({ main: { derivationPath: path, address } }) => {
        assert.equal(path, legacyEvmAccount.derivationPath)
        assert.equal(address, legacyEvmAccount.address)
        return confirmed
      })
  })
}

it('protects the registered Ledger path and recovers a binding across interruption and account expansion', async () => {
  const storageRepository = new MemoryStorage()
  const credentialRepository = new InMemoryCredentialRepository()
  const options = incognitoOptions(storageRepository, credentialRepository)
  const resolver = new HardwareEvmSigningContextResolver(options)
  const coordinator = new LedgerHardwareProvisioningCoordinator(options)
  await assert.rejects(
    coordinator.provision(
      input(credential([{ ...legacyEvmAccount, derivationPath: "m/44'/60'/1000000'/0/7" }]))
    ),
    /reserved/
  )
  const original = await coordinator.provision(input(credential([legacyEvmAccount])))
  const snapshot = await storageRepository.getSnapshot(original.generationId)
  const account = snapshot.chainAccounts[0]
  await assert.rejects(
    bindPrivate(options, account, { ...incognito, derivationPath: "m/44'/60'/0'/2/7" }),
    /Invalid hardware Incognito binding/
  )
  for (const invalid of [
    { ...incognito, publicKey: legacyEvmAccount.publicKey },
    { ...incognito, publicKey: legacyEvmAccount.publicKey, address: legacyEvmAccount.address }
  ])
    await assert.rejects(bindPrivate(options, account, invalid), /conflicts/)
  const lockedDuringCommit = {
    ...options,
    credentials: {
      ...options.credentials,
      getUnlockEpoch: async () =>
        (await credentialRepository.findIncompleteJournal('migrate')) ? null : 'unlocked'
    }
  }
  await assert.rejects(bindPrivate(lockedDuringCommit, account), /session changed/)
  assert.equal(await credentialRepository.findIncompleteJournal('migrate'), null)
  assert.equal(await resolver.readPrivateAddress(account), undefined)
  storageRepository.interruptAfterCommit = true
  await assert.rejects(bindPrivate(options, account), /worker stopped/)
  const recovered = await new HardwareEvmSigningContextResolver(options).resolve(account, 'private')
  assert.equal(recovered.address, incognito.address)
  assert.equal(recovered.derivationPath, incognito.derivationPath)
  assert.equal(await credentialRepository.findIncompleteJournal('migrate'), null)
  assert.ok(await credentialRepository.getRetirement(snapshot.keyDomains[0].credentialRef))
  const current = await storageRepository.getSnapshot(storageRepository.pointer.generationId)
  assert.equal(await bindPrivate(options, account, null), false)
  assert.equal(storageRepository.pointer.generationId, current.manifest.generationId)
  assert.ok(!JSON.stringify(current).includes(incognito.address))
  const authenticated = await readActiveLedgerHardwareCredential(
    credentialRepository,
    current,
    original.keyDomainId,
    'test-ledger-password'
  )
  await assert.rejects(coordinator.provision(input(authenticated)), /Cannot import/)
  const binding = authenticated.incognitoBindings[0]
  assert.equal(binding.scheme, 'hardware-incognito-v2')
  const previous = {
    ...binding,
    scheme: 'hardware-incognito-v1',
    derivationPath: "m/44'/60'/0'/2/7"
  }
  assert.deepEqual(
    parseLedgerMultichainHardwareCredential({
      ...authenticated,
      incognitoBindings: [previous]
    }).incognitoBindings,
    [previous]
  )
  const additional = {
    ...legacyEvmAccount,
    accountIndex: 1,
    derivationPath: "m/44'/60'/3'/0/0",
    address: '0x6258914f17278d4618453529d33556c0d6fe797e',
    publicKey: '0x02f0e62263b1f3c571b79167cd6a9a1e092abdf166fb8da0b1449b22e18bc2ca6c'
  }
  const expanded = await coordinator.provision({
    ...input(credential([legacyEvmAccount, additional])),
    existingKeyDomainId: original.keyDomainId,
    anchorProof: authenticated.accountExport.accounts[0]
  })
  const after = await storageRepository.getSnapshot(expanded.generationId)
  assert.equal(after.keyDomains[0].source.confidentialPrincipal, 'evm')
  const appended = await readActiveLedgerHardwareCredential(
    credentialRepository,
    after,
    original.keyDomainId,
    'test-ledger-password'
  )
  assert.equal(appended.accountExport.accounts[0].alignedIndex, 7)
  const inactive = after.chainAccounts.find(item => item.identity.value === additional.address)
  assert.equal(await resolver.readPrivateAddress(inactive), undefined)
  await assert.rejects(resolver.resolve(inactive, 'private'), /metadata mismatch/)
  assert.equal(recovered.vendor, 'ledger')
  assert.deepEqual(await resolver.resolve(account, 'private'), recovered)
  const main = await resolver.resolve(account)
  assert.equal(main.vendor, 'ledger')
  assert.equal(main.address, legacyEvmAccount.address)
})

it('adds a chain to the same Ledger KeyDomain and keeps the original account ID', async () => {
  const storageRepository = new MemoryStorage()
  const credentialRepository = new InMemoryCredentialRepository()
  const coordinator = new LedgerHardwareProvisioningCoordinator({
    credentialRepository,
    storageRepository,
    now: () => 1_700_000_000_000
  })
  const first = await coordinator.provision(input(credential([solanaAccount])))
  assert.equal(
    (await coordinator.provision(input(credential([solanaAccount])))).status,
    'already-committed'
  )
  const source = await storageRepository.getSnapshot(first.generationId)
  assert.equal(source.chainAccounts.length, 1)
  assert.equal(source.chainAccounts[0].identity.value, solanaKey)

  const expanded = credential([solanaAccount, nearAccount])
  const second = await coordinator.provision({
    ...input(expanded),
    existingKeyDomainId: first.keyDomainId,
    anchorProof: solanaAccount
  })
  const target = await storageRepository.getSnapshot(second.generationId)
  assert.equal(second.keyDomainId, first.keyDomainId)
  assert.deepEqual(second.accountIds, first.accountIds)
  assert.equal(target.chainAccounts.length, 2)
  assert.equal(target.keyDomains.length, 1)
  assert.deepEqual(target.keyDomains[0].source.capabilities, ['solana', 'near'])
  assert.equal(target.keyDomains[0].source.confidentialPrincipal, 'near')
  assert.equal(
    (
      await coordinator.provision({
        ...input(expanded),
        existingKeyDomainId: first.keyDomainId,
        anchorProof: solanaAccount
      })
    ).status,
    'already-committed'
  )
  await assert.rejects(
    () =>
      coordinator.provision({
        ...input(credential([nearAccount])),
        existingKeyDomainId: first.keyDomainId,
        anchorProof: nearAccount
      }),
    /anchor|removed|changed/
  )
})

it('keeps the active Ledger credential when replacement cannot be confirmed', async () => {
  const storageRepository = new MemoryStorage()
  const credentialRepository = new InMemoryCredentialRepository()
  const coordinator = new LedgerHardwareProvisioningCoordinator({
    credentialRepository,
    storageRepository
  })
  const original = input(credential([solanaAccount]))
  const first = await coordinator.provision(original)
  storageRepository.commit = async () => 'committed'
  await assert.rejects(
    coordinator.provision({
      ...input(credential([solanaAccount, nearAccount])),
      existingKeyDomainId: first.keyDomainId,
      anchorProof: solanaAccount
    }),
    /replacement could not be confirmed/
  )
  const snapshot = await storageRepository.getSnapshot(first.generationId)
  assert.deepEqual(
    await readActiveLedgerHardwareCredential(
      credentialRepository,
      snapshot,
      first.keyDomainId,
      original.password
    ),
    original.credential
  )
})

it('commits a new Ledger Zcash projection and other chains as one credential', async () => {
  const storageRepository = new MemoryStorage()
  const credentialRepository = new InMemoryCredentialRepository()
  const coordinator = new LedgerHardwareProvisioningCoordinator({
    credentialRepository,
    storageRepository
  })
  const exported = credential([
    solanaAccount,
    {
      family: 'zcash',
      accountIndex: 0,
      derivationPath: "m/32'/133'/0'",
      network: 'mainnet',
      ufvk: 'uview1test-only',
      accountHdIndex: 0
    }
  ])
  const { walletId, accountId } = await newLedgerZcashIdentity(exported, 0)
  const projection = {
    accountId,
    accountIndex: 0,
    addresses: { fullUnified: 'u1full', shielded: 'u1shielded', transparent: 't1test' }
  }
  await assert.rejects(
    coordinator.provision({
      ...input(exported),
      zcashProjection: { ...projection, accountId: 'wrong-account' }
    }),
    /verified wallet projection/
  )
  assert.equal(await storageRepository.getActivePointer(), null)
  const result = await coordinator.provision({ ...input(exported), zcashProjection: projection })
  assert.equal(result.keyDomainId, walletId)
  assert.deepEqual(result.accountIds, [accountId])
  const snapshot = await storageRepository.getSnapshot(result.generationId)
  assert.equal(snapshot.chainAccounts.length, 2)
  assert.deepEqual(
    await readActiveLedgerHardwareCredential(
      credentialRepository,
      snapshot,
      walletId,
      input(exported).password
    ),
    exported
  )
})

it('projects Zcash onto an existing native Ledger Account without changing its ID', async () => {
  const storageRepository = new MemoryStorage()
  const coordinator = new LedgerHardwareProvisioningCoordinator({
    credentialRepository: new InMemoryCredentialRepository(),
    storageRepository,
    now: () => 1_700_000_000_000
  })
  const first = await coordinator.provision(input(credential([solanaAccount])))
  const zcash = {
    family: 'zcash',
    accountIndex: 0,
    derivationPath: "m/32'/133'/0'",
    network: 'mainnet',
    ufvk: 'uview1test-only',
    accountHdIndex: 0
  }
  const second = await coordinator.provision({
    ...input(credential([solanaAccount, zcash])),
    existingKeyDomainId: first.keyDomainId,
    anchorProof: solanaAccount,
    zcashProjection: {
      accountId: first.accountIds[0],
      accountIndex: 0,
      addresses: {
        fullUnified: 'u1test-only',
        shielded: 'u1shielded-test',
        transparent: 't1test-only'
      }
    }
  })
  assert.deepEqual(second.accountIds, first.accountIds)
  const snapshot = await storageRepository.getSnapshot(second.generationId)
  assert.equal(snapshot.chainAccounts.length, 2)
  assert.equal(snapshot.chainAccounts[1].scope.accountId, first.accountIds[0])
  assert.equal(snapshot.chainAccounts[1].scope.chainId, getZcashChainId('mainnet'))
  assert.deepEqual(snapshot.keyDomains[0].source.capabilities, ['zcash', 'solana'])
})

it('retries a staged Ledger credential after an interrupted pointer commit', async () => {
  const storageRepository = new MemoryStorage()
  const credentialRepository = new InMemoryCredentialRepository()
  const coordinator = new LedgerHardwareProvisioningCoordinator({
    credentialRepository,
    storageRepository,
    now: () => 1_700_000_000_000
  })
  storageRepository.failCommit = true
  const request = input(credential([solanaAccount]))
  await assert.rejects(() => coordinator.provision(request), /injected commit failure/)
  assert.equal(await storageRepository.getActivePointer(), null)
  const result = await coordinator.provision(request)
  assert.equal(result.status, 'committed')
  assert.equal((await storageRepository.getActivePointer()).generationId, result.generationId)
})

it('rotates and removes a native Ledger multichain Wallet without changing its account identity', async () => {
  const storageRepository = new MemoryStorage()
  const credentialRepository = new InMemoryCredentialRepository()
  const first = await new LedgerHardwareProvisioningCoordinator({
    credentialRepository,
    storageRepository,
    now: () => 1_700_000_000_000
  }).provision(input(credential([solanaAccount, nearAccount])))
  const second = await new LedgerHardwareProvisioningCoordinator({
    credentialRepository,
    storageRepository,
    now: () => 1_700_000_000_000
  }).provision(input(credential([nearAccount])))
  const previous = await storageRepository.getSnapshot(second.generationId)
  const rotation = await new CredentialPasswordChangeCoordinator({
    credentialRepository,
    storageRepository,
    now: () => 1_700_000_000_001
  }).changePassword({
    currentPassword: 'test-ledger-password',
    newPassword: 'next-ledger-password',
    chains: {
      zcashNetwork: 'mainnet',
      zcashChainId: getZcashChainId('mainnet'),
      evmChainId: 'eip155:1',
      bitcoinChainId: 'bip122:000000000019d6689c085ae165831e93'
    }
  })
  const rotated = await storageRepository.getSnapshot(rotation.generationId)
  assert.deepEqual(
    rotated.accounts.map(account => account.id),
    previous.accounts.map(account => account.id)
  )
  assert.deepEqual(
    rotated.chainAccounts.map(account => account.id),
    previous.chainAccounts.map(account => account.id)
  )
  assert.deepEqual(
    (
      await readActiveLedgerHardwareCredential(
        credentialRepository,
        rotated,
        first.keyDomainId,
        'next-ledger-password'
      )
    ).accountExport.accounts,
    [solanaAccount, nearAccount]
  )
  await assert.rejects(() =>
    readActiveLedgerHardwareCredential(
      credentialRepository,
      rotated,
      first.keyDomainId,
      'test-ledger-password'
    )
  )

  const removed = await new CredentialRemovalCoordinator({
    credentialRepository,
    storageRepository,
    now: () => 1_700_000_000_002
  }).removeWallet(first.keyDomainId)
  const afterRemoval = await storageRepository.getSnapshot(removed.generationId)
  assert.equal(
    afterRemoval.keyDomains.some(domain => domain.id === first.keyDomainId),
    false
  )
  assert.equal(
    afterRemoval.accounts.some(account => account.keyDomainId === first.keyDomainId),
    false
  )
  assert.equal(
    (
      await new CredentialRemovalCoordinator({
        credentialRepository,
        storageRepository
      }).removeWallet(first.keyDomainId)
    ).status,
    'already-removed'
  )
})

it('accepts independent V3 retained encryption only for an identical public inventory', async () => {
  const original = credential([solanaAccount, nearAccount])
  const first = await SecureStorage.encrypt(JSON.stringify(original), 'test-ledger-password')
  const second = await SecureStorage.encrypt(JSON.stringify(original), 'test-ledger-password')
  assert.notEqual(first.encryptedData, second.encryptedData)
  const firstCredential = await readHardwareCredentialEnvelope(first, 'test-ledger-password')
  const secondCredential = await readHardwareCredentialEnvelope(second, 'test-ledger-password')
  assert.equal(ledgerMultichainCredentialEquals(firstCredential, secondCredential), true)
  assert.equal(
    ledgerMultichainCredentialEquals(firstCredential, credential([solanaAccount])),
    false
  )
})

it('preserves a pending Incognito binding through Ledger password change recovery and cleanup', async () => {
  const storageRepository = new MemoryStorage()
  const credentialRepository = new InMemoryCredentialRepository()
  const coordinator = new LedgerHardwareProvisioningCoordinator({
    credentialRepository,
    storageRepository,
    now: () => 1_700_000_000_000
  })
  const original = await coordinator.provision(input(credential([solanaAccount])))
  const zcash = {
    family: 'zcash',
    accountIndex: 0,
    derivationPath: "m/32'/133'/0'",
    network: 'mainnet',
    ufvk: 'uview1test-only',
    accountHdIndex: 0
  }
  const expanded = credential([solanaAccount, zcash, legacyEvmAccount])
  const projected = await coordinator.provision({
    ...input(expanded),
    existingKeyDomainId: original.keyDomainId,
    anchorProof: solanaAccount,
    zcashProjection: {
      accountId: original.accountIds[0],
      accountIndex: 0,
      addresses: {
        fullUnified: 'u1test-only',
        shielded: 'u1shielded-test',
        transparent: 't1test-only'
      }
    }
  })
  const evm = (await storageRepository.getSnapshot(projected.generationId)).chainAccounts.find(
    account => account.scope.chainId === 'eip155:1'
  )
  storageRepository.interruptAfterCommit = true
  await assert.rejects(
    bindPrivate(incognitoOptions(storageRepository, credentialRepository), evm),
    /worker stopped/
  )
  const beforeRotation = await storageRepository.getActivePointer()
  let now = 1_700_000_000_001
  const rotationCoordinator = new CredentialPasswordChangeCoordinator({
    credentialRepository,
    storageRepository,
    now: () => now++
  })
  const rotationInput = {
    currentPassword: 'test-ledger-password',
    newPassword: 'next-ledger-password',
    chains: {
      zcashNetwork: 'mainnet',
      zcashChainId: getZcashChainId('mainnet'),
      evmChainId: 'eip155:1',
      bitcoinChainId: 'bip122:000000000019d6689c085ae165831e93'
    }
  }
  storageRepository.failCommit = true
  await assert.rejects(
    () => rotationCoordinator.changePassword(rotationInput),
    /injected commit failure/
  )
  assert.equal(
    (await storageRepository.getActivePointer()).generationId,
    beforeRotation.generationId
  )
  const recover = password =>
    rotationCoordinator.recoverPasswordChange({ password, chains: rotationInput.chains })
  await assert.rejects(() => recover(rotationInput.currentPassword), /authentication/)
  assert.equal(
    (await storageRepository.getActivePointer()).generationId,
    beforeRotation.generationId
  )
  const purge = credentialRepository.purgeRetiredEnvelopes.bind(credentialRepository)
  credentialRepository.purgeRetiredEnvelopes = async () => {
    throw new Error('injected cleanup failure')
  }
  await assert.rejects(() => recover(rotationInput.newPassword), /injected cleanup failure/)
  credentialRepository.purgeRetiredEnvelopes = purge
  const rotation = await recover(rotationInput.newPassword)
  assert.equal(rotation.status, 'recovered')
  assert.equal(await recover(rotationInput.newPassword), null)
  const rotated = await storageRepository.getSnapshot(rotation.generationId)
  const rotatedCredential = await readActiveLedgerHardwareCredential(
    credentialRepository,
    rotated,
    original.keyDomainId,
    rotationInput.newPassword
  )
  assert.equal(rotatedCredential.incognitoBindings[0].address, incognito.address)
  assert.equal(
    rotated.chainAccounts.length,
    (await storageRepository.getSnapshot(projected.generationId)).chainAccounts.length
  )
  assert.deepEqual(rotatedCredential.accountExport.accounts, expanded.accountExport.accounts)
})

function nearChain(snapshot, accountId) {
  return snapshot.chainAccounts.find(item => item.identity.value === accountId)
}

function nearAddresses(snapshot, accountId) {
  const chain = nearChain(snapshot, accountId)
  return snapshot.addresses.filter(
    item => item.chainAccountId === chain.id && item.scheme === 'near'
  )
}

it('names a new NEAR-only account with its chain identity and keeps other names', async () => {
  const storageRepository = new MemoryStorage()
  const coordinator = new LedgerHardwareProvisioningCoordinator({
    credentialRepository: new InMemoryCredentialRepository(),
    storageRepository,
    now: () => 1_700_000_000_000
  })
  const named = { ...nearAccount, nearAccountId: 'alice.near' }
  const created = await coordinator.provision(input(credential([named])))
  const namedSnapshot = await storageRepository.getSnapshot(created.generationId)
  assert.equal(namedSnapshot.accounts[0].displayName, 'alice.near')
  assert.equal(nearChain(namedSnapshot, 'alice.near').identity.value, 'alice.near')
  assert.deepEqual(
    nearAddresses(namedSnapshot, 'alice.near').map(item => ({
      value: item.value,
      preferredForReceive: item.preferredForReceive
    })),
    [
      { value: 'alice.near', preferredForReceive: true },
      { value: nearAccount.address, preferredForReceive: false }
    ]
  )
  assert.equal(nearChain(namedSnapshot, 'alice.near').derivation.path, named.derivationPath)

  const mixedStorage = new MemoryStorage()
  const mixedCoordinator = new LedgerHardwareProvisioningCoordinator({
    credentialRepository: new InMemoryCredentialRepository(),
    storageRepository: mixedStorage,
    now: () => 1_700_000_000_000
  })
  const mixed = await mixedCoordinator.provision(
    input(credential([solanaAccount, { ...nearAccount, nearAccountId: 'alice.near' }]))
  )
  const mixedSnapshot = await mixedStorage.getSnapshot(mixed.generationId)
  assert.equal(mixedSnapshot.accounts[0].displayName, 'Ledger')
  assert.equal(nearChain(mixedSnapshot, 'alice.near').identity.value, 'alice.near')
  assert.deepEqual(
    nearAddresses(mixedSnapshot, 'alice.near').map(item => item.value),
    ['alice.near', nearAccount.address]
  )
  assert.equal(
    mixedSnapshot.chainAccounts.find(item => item.identity.value === solanaKey).identity.value,
    solanaKey
  )

  const extendStorage = new MemoryStorage()
  const extendCoordinator = new LedgerHardwareProvisioningCoordinator({
    credentialRepository: new InMemoryCredentialRepository(),
    storageRepository: extendStorage,
    now: () => 1_700_000_000_000
  })
  const existing = await extendCoordinator.provision({
    ...input(credential([solanaAccount])),
    displayName: 'Ledger Wallet 1'
  })
  assert.equal(
    (await extendStorage.getSnapshot(existing.generationId)).accounts[0].displayName,
    solanaAccount.address
  )
  const added = await extendCoordinator.provision({
    ...input(credential([solanaAccount, { ...nearAccount, nearAccountId: 'bob.near' }])),
    existingKeyDomainId: existing.keyDomainId,
    anchorProof: solanaAccount
  })
  const addedSnapshot = await extendStorage.getSnapshot(added.generationId)
  assert.equal(addedSnapshot.accounts[0].displayName, solanaAccount.address)
  assert.equal(nearChain(addedSnapshot, 'bob.near').identity.value, 'bob.near')
  assert.deepEqual(
    nearAddresses(addedSnapshot, 'bob.near').map(item => item.value),
    ['bob.near', nearAccount.address]
  )
  assert.equal(nearChain(addedSnapshot, 'bob.near').derivation.path, nearAccount.derivationPath)

  const namedCoordinator = (storageRepository = new MemoryStorage()) =>
    new LedgerHardwareProvisioningCoordinator({
      credentialRepository: new InMemoryCredentialRepository(),
      storageRepository,
      now: () => 1_700_000_000_000
    })
  const evmStorage = new MemoryStorage()
  const evmCreated = await namedCoordinator(evmStorage).provision({
    ...input(credential([evmAccount])),
    displayName: 'Ledger Wallet 1'
  })
  assert.equal(
    (await evmStorage.getSnapshot(evmCreated.generationId)).accounts[0].displayName,
    evmAccount.address
  )
  const bitcoinStorage = new MemoryStorage()
  const bitcoinCreated = await namedCoordinator(bitcoinStorage).provision({
    ...input(credential([bitcoinAccount])),
    displayName: 'Ledger Wallet 1'
  })
  assert.equal(
    (await bitcoinStorage.getSnapshot(bitcoinCreated.generationId)).accounts[0].displayName,
    bitcoinAccount.address
  )
  const customStorage = new MemoryStorage()
  const customCreated = await namedCoordinator(customStorage).provision({
    ...input(credential([evmAccount])),
    displayName: 'Desk Ledger'
  })
  assert.equal(
    (await customStorage.getSnapshot(customCreated.generationId)).accounts[0].displayName,
    'Desk Ledger'
  )
  const multiStorage = new MemoryStorage()
  const multiCreated = await namedCoordinator(multiStorage).provision({
    ...input(credential([evmAccount, solanaAccount])),
    displayName: 'Ledger Wallet 2'
  })
  assert.equal(
    (await multiStorage.getSnapshot(multiCreated.generationId)).accounts[0].displayName,
    'Ledger Wallet 2'
  )
  const zcashStorage = new MemoryStorage()
  const zcashCredential = credential([zcashAccount])
  const zcashIdentity = await newLedgerZcashIdentity(zcashCredential, 0)
  const zcashCreated = await namedCoordinator(zcashStorage).provision({
    ...input(zcashCredential),
    displayName: 'Ledger Wallet 1',
    zcashProjection: {
      accountId: zcashIdentity.accountId,
      accountIndex: 0,
      addresses: {
        fullUnified: 'u1full-default',
        shielded: 'u1shielded-default',
        transparent: 't1default'
      }
    }
  })
  assert.equal(
    (await zcashStorage.getSnapshot(zcashCreated.generationId)).accounts[0].displayName,
    'Ledger Wallet 1'
  )
  const zcashCustomStorage = new MemoryStorage()
  const zcashCustomCreated = await namedCoordinator(zcashCustomStorage).provision({
    ...input(zcashCredential),
    displayName: 'Cold Zcash',
    zcashProjection: {
      accountId: zcashIdentity.accountId,
      accountIndex: 0,
      addresses: {
        fullUnified: 'u1full-default',
        shielded: 'u1shielded-default',
        transparent: 't1default'
      }
    }
  })
  assert.equal(
    (await zcashCustomStorage.getSnapshot(zcashCustomCreated.generationId)).accounts[0].displayName,
    'Cold Zcash'
  )
  const fanOutStorage = new MemoryStorage()
  const fanOutCreated = await namedCoordinator(fanOutStorage).provision({
    ...input(
      credential([
        solanaAccount,
        { ...nearAccount, nearAccountId: 'alice.near' },
        { ...nearAccount, accountIndex: 1, nearAccountId: 'bob.near' }
      ])
    ),
    displayName: 'Ledger Wallet 1'
  })
  const fanOutSnapshot = await fanOutStorage.getSnapshot(fanOutCreated.generationId)
  assert.equal(
    fanOutSnapshot.accounts.find(account => account.accountIndex === 0).displayName,
    'Ledger Wallet 1'
  )
  assert.equal(
    fanOutSnapshot.accounts.find(account => account.accountIndex === 1).displayName,
    'bob.near'
  )

  const implicitStorage = new MemoryStorage()
  const implicit = await new LedgerHardwareProvisioningCoordinator({
    credentialRepository: new InMemoryCredentialRepository(),
    storageRepository: implicitStorage,
    now: () => 1_700_000_000_000
  }).provision(input(credential([nearAccount])))
  const implicitSnapshot = await implicitStorage.getSnapshot(implicit.generationId)
  assert.equal(nearChain(implicitSnapshot, nearAccount.address).identity.value, nearAccount.address)
  assert.deepEqual(
    nearAddresses(implicitSnapshot, nearAccount.address).map(item => ({
      value: item.value,
      preferredForReceive: item.preferredForReceive
    })),
    [{ value: nearAccount.address, preferredForReceive: true }]
  )
  assert.equal(storageNeedsLedgerNamedNearImplicitRepair(implicitSnapshot), false)

  const boundId = 'cd'.repeat(32)
  const boundStorage = new MemoryStorage()
  const bound = await new LedgerHardwareProvisioningCoordinator({
    credentialRepository: new InMemoryCredentialRepository(),
    storageRepository: boundStorage,
    now: () => 1_700_000_000_000
  }).provision(input(credential([{ ...nearAccount, nearAccountId: boundId }])))
  const boundSnapshot = await boundStorage.getSnapshot(bound.generationId)
  assert.equal(nearChain(boundSnapshot, boundId).identity.value, boundId)
  assert.deepEqual(
    nearAddresses(boundSnapshot, boundId).map(item => ({
      value: item.value,
      preferredForReceive: item.preferredForReceive
    })),
    [
      { value: boundId, preferredForReceive: true },
      { value: nearAccount.address, preferredForReceive: false }
    ]
  )
})

it('backfills a named Ledger NEAR implicit address and stays idempotent', async () => {
  const storageRepository = new MemoryStorage()
  const credentialRepository = new InMemoryCredentialRepository()
  const coordinator = new LedgerHardwareProvisioningCoordinator({
    credentialRepository,
    storageRepository,
    now: () => 1_700_000_000_000
  })
  const named = { ...nearAccount, nearAccountId: 'alice.near' }
  const created = await coordinator.provision(input(credential([named])))
  const stripped = structuredClone(await storageRepository.getSnapshot(created.generationId))
  const chain = nearChain(stripped, 'alice.near')
  stripped.addresses = stripped.addresses.filter(
    item => !(item.chainAccountId === chain.id && item.value === nearAccount.address)
  )
  stripped.manifest.counts.addresses = stripped.addresses.length
  storageRepository.snapshots.set(created.generationId, stripped)
  assert.equal(storageNeedsLedgerNamedNearImplicitRepair(stripped), true)

  const repaired = await repairLedgerNamedNearImplicitAddresses({
    storageRepository,
    credentialRepository,
    password: 'test-ledger-password',
    now: () => 1_700_000_000_001
  })
  assert.equal(repaired.repaired, true)
  assert.notEqual(repaired.generationId, created.generationId)
  const repairedSnapshot = await storageRepository.getSnapshot(repaired.generationId)
  assert.deepEqual(
    nearAddresses(repairedSnapshot, 'alice.near').map(item => ({
      value: item.value,
      preferredForReceive: item.preferredForReceive
    })),
    [
      { value: 'alice.near', preferredForReceive: true },
      { value: nearAccount.address, preferredForReceive: false }
    ]
  )

  const repeated = await repairLedgerNamedNearImplicitAddresses({
    storageRepository,
    credentialRepository,
    password: 'test-ledger-password',
    now: () => 1_700_000_000_002
  })
  assert.equal(repeated.repaired, false)
  assert.equal(repeated.generationId, repaired.generationId)
  assert.equal(storageRepository.pointer.generationId, repaired.generationId)

  const boundId = 'cd'.repeat(32)
  const boundStorage = new MemoryStorage()
  const boundCredentials = new InMemoryCredentialRepository()
  const boundCoordinator = new LedgerHardwareProvisioningCoordinator({
    credentialRepository: boundCredentials,
    storageRepository: boundStorage,
    now: () => 1_700_000_000_000
  })
  const boundCreated = await boundCoordinator.provision(
    input(credential([{ ...nearAccount, nearAccountId: boundId }]))
  )
  const boundStripped = structuredClone(await boundStorage.getSnapshot(boundCreated.generationId))
  const boundChain = nearChain(boundStripped, boundId)
  boundStripped.addresses = boundStripped.addresses.filter(
    item => !(item.chainAccountId === boundChain.id && item.value === nearAccount.address)
  )
  boundStripped.manifest.counts.addresses = boundStripped.addresses.length
  boundStorage.snapshots.set(boundCreated.generationId, boundStripped)
  assert.equal(storageNeedsLedgerNamedNearImplicitRepair(boundStripped), false)
  const boundRepaired = await repairLedgerNamedNearImplicitAddresses({
    storageRepository: boundStorage,
    credentialRepository: boundCredentials,
    password: 'test-ledger-password',
    now: () => 1_700_000_000_001
  })
  assert.equal(boundRepaired.repaired, true)
  const boundRepairedSnapshot = await boundStorage.getSnapshot(boundRepaired.generationId)
  assert.deepEqual(
    nearAddresses(boundRepairedSnapshot, boundId).map(item => ({
      value: item.value,
      preferredForReceive: item.preferredForReceive
    })),
    [
      { value: boundId, preferredForReceive: true },
      { value: nearAccount.address, preferredForReceive: false }
    ]
  )
})

function ledgerCoordinator(storageRepository = new MemoryStorage()) {
  return {
    storageRepository,
    coordinator: new LedgerHardwareProvisioningCoordinator({
      credentialRepository: new InMemoryCredentialRepository(),
      storageRepository,
      now: () => 1_700_000_000_000
    })
  }
}

it('stores the EVM Confidential principal when a new Ledger includes EVM and NEAR', async () => {
  const { storageRepository, coordinator } = ledgerCoordinator()
  const committed = await coordinator.provision(input(credential([evmAccount, nearAccount])))
  const snapshot = await storageRepository.getSnapshot(committed.generationId)
  assert.equal(snapshot.keyDomains[0].source.confidentialPrincipal, 'evm')
  assert.deepEqual(snapshot.keyDomains[0].source.capabilities, ['evm', 'near'])
})

it('stores the NEAR Confidential principal when a new Ledger has NEAR and no EVM', async () => {
  const { storageRepository, coordinator } = ledgerCoordinator()
  const committed = await coordinator.provision(input(credential([nearAccount])))
  const snapshot = await storageRepository.getSnapshot(committed.generationId)
  assert.equal(snapshot.keyDomains[0].source.confidentialPrincipal, 'near')
  assert.deepEqual(snapshot.keyDomains[0].source.capabilities, ['near'])
})

it('keeps the EVM principal when NEAR is appended to that Ledger', async () => {
  const { storageRepository, coordinator } = ledgerCoordinator()
  const first = await coordinator.provision(input(credential([evmAccount])))
  const second = await coordinator.provision({
    ...input(credential([evmAccount, nearAccount])),
    existingKeyDomainId: first.keyDomainId,
    anchorProof: evmAccount
  })
  const snapshot = await storageRepository.getSnapshot(second.generationId)
  assert.equal(snapshot.keyDomains[0].source.confidentialPrincipal, 'evm')
  assert.deepEqual(snapshot.keyDomains[0].source.capabilities, ['evm', 'near'])
})

it('keeps the NEAR principal when EVM is appended to that Ledger', async () => {
  const { storageRepository, coordinator } = ledgerCoordinator()
  const first = await coordinator.provision(input(credential([nearAccount])))
  const second = await coordinator.provision({
    ...input(credential([nearAccount, evmAccount])),
    existingKeyDomainId: first.keyDomainId,
    anchorProof: nearAccount
  })
  const snapshot = await storageRepository.getSnapshot(second.generationId)
  assert.equal(snapshot.keyDomains[0].source.confidentialPrincipal, 'near')
  assert.deepEqual(snapshot.keyDomains[0].source.capabilities, ['evm', 'near'])
})

it('freezes a legacy EVM and NEAR Ledger on the NEAR principal when another chain is appended', async () => {
  const { storageRepository, coordinator } = ledgerCoordinator()
  const first = await coordinator.provision(input(credential([evmAccount, nearAccount])))
  const legacy = structuredClone(await storageRepository.getSnapshot(first.generationId))
  delete legacy.keyDomains[0].source.confidentialPrincipal
  storageRepository.snapshots.set(first.generationId, legacy)
  const second = await coordinator.provision({
    ...input(credential([evmAccount, nearAccount, solanaAccount])),
    existingKeyDomainId: first.keyDomainId,
    anchorProof: evmAccount
  })
  const snapshot = await storageRepository.getSnapshot(second.generationId)
  assert.equal(snapshot.keyDomains[0].source.confidentialPrincipal, 'near')
  assert.ok(snapshot.keyDomains[0].source.capabilities.includes('evm'))
  assert.ok(snapshot.keyDomains[0].source.capabilities.includes('near'))
  assert.ok(snapshot.keyDomains[0].source.capabilities.includes('solana'))
})

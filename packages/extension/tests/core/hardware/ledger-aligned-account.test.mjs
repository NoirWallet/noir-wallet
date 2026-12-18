import assert from 'node:assert/strict'
import { it } from 'node:test'
import { secp256k1 } from '@noble/curves/secp256k1'
import { ed25519 } from '@noble/curves/ed25519'
import { HDKey } from '@scure/bip32'
import { publicKeyToAddress } from 'viem/accounts'
import { parseLedgerDerivationIndex } from '../../../src/core/wallet/ledger-account-page.ts'
import {
  evmFollowerLockedField,
  evmFollowerSelection,
  evmPathsForSelection,
  evmSelectionPath,
  evmSharedIndexForContinue
} from '../../../src/core/wallet/evm-ledger-selection.ts'
import {
  ledgerChooserConstraint,
  ledgerFollowerConstraint,
  ledgerFollowerNotice,
  ledgerNewImportAlignedIndex,
  nearFirstChainSharedIndex,
  readSharedLedgerIndex
} from '../../../src/core/wallet/ledger-aligned-account.ts'
import {
  createLedgerHardwareCredential,
  createLedgerMultichainHardwareCredential
} from '../../../src/core/wallet/hardware-wallet-data.ts'
import { deriveLedgerBitcoinAddress } from '../../../src/lib/ledger/bitcoin-model.ts'
import { encodeSolanaBase58 } from '../../../src/infrastructure/chains/solana/solana-rpc-codecs.ts'
import { nearPublicKeyFromImplicitAccountId } from '../../../src/core/chains/near/identifiers.ts'

const device = { deviceModel: 'nanoX', deviceName: 'Ledger Test' }
const evmKey = `0x${secp256k1
  .getPublicKey(new Uint8Array(32).fill(3), false)
  .reduce((hex, byte) => hex + byte.toString(16).padStart(2, '0'), '')}`
const evmAddress = publicKeyToAddress(evmKey).toLowerCase()
const edKey = ed25519.getPublicKey(new Uint8Array(32).fill(8))
const solanaKey = encodeSolanaBase58(edKey)
const nearAddress = Buffer.from(edKey).toString('hex')
const nearKey = nearPublicKeyFromImplicitAccountId(nearAddress)
const bitcoinMaster = HDKey.fromMasterSeed(new Uint8Array(32).fill(5))

function derivationIndex(value) {
  const parsed = parseLedgerDerivationIndex(String(value))
  assert.equal(parsed.ok, true)
  if (!parsed.ok) throw new Error('Invalid test index')
  return parsed.index
}

function evm(derivationPath) {
  return {
    family: 'evm',
    accountIndex: 0,
    derivationPath,
    publicKey: evmKey,
    address: evmAddress
  }
}

function zcash(derivationPath, accountHdIndex) {
  return {
    family: 'zcash',
    accountIndex: 0,
    derivationPath,
    network: 'mainnet',
    ufvk: 'uview1public-unfunded-vector',
    accountHdIndex
  }
}

function solana(derivationPath) {
  return {
    family: 'solana',
    accountIndex: 0,
    derivationPath,
    publicKey: solanaKey,
    address: solanaKey
  }
}

function near(derivationPath) {
  return {
    family: 'near',
    accountIndex: 0,
    derivationPath,
    publicKey: nearKey,
    address: nearAddress
  }
}

function bitcoin(path) {
  const root = bitcoinMaster.derive(path)
  const receive = deriveLedgerBitcoinAddress(root.publicExtendedKey, 'mainnet', false, 0)
  return {
    family: 'bitcoin',
    accountIndex: 0,
    derivationPath: path,
    network: 'mainnet',
    xpub: root.publicExtendedKey,
    masterFingerprintHex: bitcoinMaster.fingerprint.toString(16).padStart(8, '0'),
    publicKey: receive.publicKey,
    address: receive.address
  }
}

function read(accounts, logicalAccountIndex = 0, network = 'mainnet') {
  return readSharedLedgerIndex({
    credential: createLedgerMultichainHardwareCredential({ ...device, accounts }),
    logicalAccountIndex,
    network
  })
}

function aligned(result) {
  assert.equal(result.status, 'aligned')
  if (result.status !== 'aligned') throw new Error('Expected an aligned Ledger account')
  return result
}

function follow(result, family, sourceOrigin = 'existing') {
  return ledgerFollowerConstraint({
    family,
    network: 'mainnet',
    sharedIndex: result.sharedIndex,
    sourceFamily: result.sourceFamily,
    sourcePath: result.sourcePath,
    sourceOrigin,
    otherPaths: result.otherPaths
  })
}

it('reads an EVM Ledger Live account and locks Zcash to that index on page 1', () => {
  const result = aligned(read([evm("m/44'/60'/3'/0/0")]))
  assert.equal(result.sharedIndex, 3)
  assert.equal(result.sourceFamily, 'evm')
  assert.equal(result.sourcePath, "m/44'/60'/3'/0/0")
  const follower = follow(result, 'zcash')
  assert.equal(follower.kind, 'index-locked')
  assert.equal(follower.mode, 'standard')
  assert.equal(follower.page, 1)
  assert.equal(follower.pagedIndex, 3)
  assert.equal(follower.derivationPath, "m/32'/133'/3'")
  assert.equal(follower.fixed, undefined)
})

it('reads an EVM standard account slot of 0 from the address index', () => {
  const result = aligned(read([evm("m/44'/60'/0'/0/4")]))
  assert.equal(result.sharedIndex, 4)
  assert.equal(follow(result, 'zcash').derivationPath, "m/32'/133'/4'")
})

it('reads a nonzero EVM standard account slot instead of the address index', () => {
  const result = aligned(read([evm("m/44'/60'/3'/0/5")]))
  assert.equal(result.sharedIndex, 3)
  assert.equal(follow(result, 'zcash').derivationPath, "m/32'/133'/3'")
  assert.equal(follow(result, 'zcash').page, 1)
})

it('keeps the stored EVM shared index for old paths and reads a legacy account', () => {
  assert.equal(aligned(read([evm("m/44'/60'/8'/0/0")])).sharedIndex, 8)
  assert.equal(aligned(read([evm("m/44'/60'/0'/0/6")])).sharedIndex, 6)
  assert.equal(aligned(read([evm("m/44'/60'/0'/9")])).sharedIndex, 9)
  assert.equal(aligned(read([evm("m/44'/60'/0'/0/3")])).sharedIndex, 3)
  assert.equal(aligned(read([evm("m/44'/60'/5'/0/0")])).sharedIndex, 5)
  assert.equal(aligned(read([evm("m/44'/60'/5'/0/3")])).sharedIndex, 5)
  assert.equal(aligned(read([evm("m/44'/60'/2'/7")])).sharedIndex, 2)
  assert.equal(aligned(read([evm("m/44'/60'/0'/7")])).sharedIndex, 7)
})

it('reads an EVM legacy account index', () => {
  const result = aligned(read([evm("m/44'/60'/0'/4")]))
  assert.equal(result.sharedIndex, 4)
  assert.equal(follow(result, 'zcash').derivationPath, "m/32'/133'/4'")
})

it('opens an EVM follower on the shared field and leaves the other field at 0', () => {
  const result = aligned(read([zcash("m/32'/133'/10'", 10)]))
  assert.equal(result.sharedIndex, 10)
  const follower = follow(result, 'evm')
  assert.equal(follower.kind, 'evm-field-locked')
  if (follower.kind !== 'evm-field-locked') return
  assert.equal(follower.sharedIndex, 10)
  assert.equal(evmFollowerLockedField('ledger-live'), 'address-index')
  const opened = evmFollowerSelection('ledger-live', follower.sharedIndex)
  assert.equal(evmSelectionPath(opened), "m/44'/60'/0'/0/10")
  assert.deepEqual(evmPathsForSelection(opened, 'follower'), [
    "m/44'/60'/0'/0/10",
    "m/44'/60'/1'/0/10",
    "m/44'/60'/2'/0/10",
    "m/44'/60'/3'/0/10",
    "m/44'/60'/4'/0/10"
  ])
  const standard = evmFollowerSelection('standard', follower.sharedIndex)
  assert.equal(evmFollowerLockedField('standard'), 'account')
  assert.equal(evmSelectionPath(standard), "m/44'/60'/10'/0/0")
  assert.equal(evmPathsForSelection(standard, 'follower')[0], "m/44'/60'/10'/0/0")
  assert.equal(evmPathsForSelection(standard, 'follower')[4], "m/44'/60'/10'/0/4")
  const legacy = evmFollowerSelection('legacy', follower.sharedIndex)
  assert.equal(evmSelectionPath(legacy), "m/44'/60'/10'/0")
  assert.equal(evmPathsForSelection(legacy, 'follower')[0], "m/44'/60'/10'/0")
  assert.equal(evmPathsForSelection(legacy, 'follower')[4], "m/44'/60'/10'/4")
  assert.equal(
    evmSharedIndexForContinue({
      paging: 'follower',
      selection: {
        mode: 'standard',
        account: follower.sharedIndex,
        addressIndex: derivationIndex(4)
      },
      previousSharedIndex: follower.sharedIndex
    }),
    10
  )
})

it('reads a NEAR account-slot address index and locks that index for a NEAR follower', () => {
  const result = aligned(read([near("m/44'/397'/0'/0'/4'")]))
  assert.equal(result.sharedIndex, 4)
  const evmFollower = follow(result, 'evm')
  assert.equal(evmFollower.kind, 'evm-field-locked')
  if (evmFollower.kind !== 'evm-field-locked') return
  assert.equal(
    evmSelectionPath(evmFollowerSelection('ledger-live', evmFollower.sharedIndex)),
    "m/44'/60'/0'/0/4"
  )
  const nearFollower = follow(result, 'near')
  assert.equal(nearFollower.kind, 'near-field-locked')
  if (nearFollower.kind !== 'near-field-locked') return
  assert.equal(nearFollower.sharedIndex, 4)
})

it('reads a NEAR Noir account index', () => {
  const accounts = [near("m/44'/397'/2'/0'/1'")]
  const credential = createLedgerMultichainHardwareCredential({ ...device, accounts })
  assert.equal(credential.schemaVersion, 3)
  assert.equal('alignedIndex' in credential.accountExport.accounts[0], false)
  const result = aligned(
    readSharedLedgerIndex({ credential, logicalAccountIndex: 0, network: 'mainnet' })
  )
  assert.equal(result.sharedIndex, 2)
  assert.equal(result.sourcePath, "m/44'/397'/2'/0'/1'")
})

it('exports the NEAR address index from a new path even when the account changed', () => {
  assert.equal(nearFirstChainSharedIndex("m/44'/397'/5'/0'/10'"), 10)
  assert.equal(nearFirstChainSharedIndex("m/44'/397'/0'/0'/10'"), 10)
  assert.equal(nearFirstChainSharedIndex("m/44'/397'/2'/0'/1'"), 1)
  assert.equal(nearFirstChainSharedIndex("m/44'/397'/5'/1'/10'"), null)
})

it('treats a Solana root account as shared index 0', () => {
  const result = aligned(read([solana("m/44'/501'")]))
  assert.equal(result.sharedIndex, 0)
  assert.equal(result.sourceFamily, 'solana')
  assert.equal(result.sourcePath, "m/44'/501'")
  const follower = follow(result, 'evm')
  assert.equal(follower.kind, 'evm-field-locked')
  if (follower.kind !== 'evm-field-locked') return
  assert.equal(
    evmSelectionPath(evmFollowerSelection('ledger-live', follower.sharedIndex)),
    "m/44'/60'/0'/0/0"
  )
  assert.equal(
    ledgerFollowerNotice({
      sourceOrigin: 'existing',
      sourceFamily: follower.sourceFamily,
      sourcePath: follower.sourcePath,
      followerFamily: 'evm',
      derivationPath: "m/44'/60'/0'/0/0",
      otherPaths: follower.otherPaths
    }),
    "This Solana account has no account index. New networks use account 0. Path: m/44'/60'/0'/0/0. To import a different path, import a single-chain EVM wallet."
  )
})

it('keeps the first readable index and records a later chain with a different index', () => {
  const result = aligned(
    read([zcash("m/32'/133'/7'", 7), solana("m/44'/501'/7'/0'"), evm("m/44'/60'/3'/0/0")])
  )
  assert.equal(result.sharedIndex, 7)
  assert.equal(result.sourceFamily, 'zcash')
  assert.equal(result.sourcePath, "m/32'/133'/7'")
  assert.deepEqual(result.otherPaths, [{ family: 'evm', derivationPath: "m/44'/60'/3'/0/0" }])
  const follower = follow(result, 'bitcoin')
  assert.equal(follower.derivationPath, "m/84'/0'/7'")
  assert.equal(
    ledgerFollowerNotice({
      sourceOrigin: 'existing',
      sourceFamily: follower.sourceFamily,
      sourcePath: follower.sourcePath,
      followerFamily: 'bitcoin',
      derivationPath: follower.derivationPath,
      otherPaths: result.otherPaths
    }),
    "Use the same Ledger and the same account path as the current Zcash address m/32'/133'/7'. Path: m/84'/0'/7'. To import a different path, import a single-chain Bitcoin wallet. Other chains on this account use a different index: EVM m/44'/60'/3'/0/0. New networks follow m/32'/133'/7'."
  )
})

it('reports an unreadable path when every chain on the account is skipped', () => {
  assert.equal(read([solana("m/44'/501'/0'/1'")]).status, 'unreadable')
})

it('reports no shared index when the logical account has no chains on this network', () => {
  assert.equal(read([zcash("m/32'/133'/7'", 7)], 1).status, 'none')
  const schema2 = createLedgerHardwareCredential({
    ufvk: 'uview1public-unfunded-vector',
    accountHdIndex: 4,
    ...device
  })
  const result = aligned(
    readSharedLedgerIndex({
      credential: schema2,
      logicalAccountIndex: 0,
      network: 'mainnet'
    })
  )
  assert.equal(result.sharedIndex, 4)
  assert.equal(result.sourceFamily, 'zcash')
  assert.equal(result.sourcePath, "m/32'/133'/4'")
  assert.equal(
    readSharedLedgerIndex({ credential: schema2, logicalAccountIndex: 0, network: 'testnet' })
      .status,
    'none'
  )
})

it('reads a Bitcoin native SegWit account index for the active network', () => {
  const result = aligned(read([bitcoin("m/84'/0'/6'")]))
  assert.equal(result.sharedIndex, 6)
  assert.equal(follow(result, 'zcash').derivationPath, "m/32'/133'/6'")
})

it('keeps Solana, Zcash, and Bitcoin followers index-locked', () => {
  const result = aligned(read([zcash("m/32'/133'/7'", 7)]))
  for (const [family, path] of [
    ['zcash', "m/32'/133'/7'"],
    ['solana', "m/44'/501'/7'/0'"],
    ['bitcoin', "m/84'/0'/7'"]
  ]) {
    const follower = follow(result, family)
    assert.equal(follower.kind, 'index-locked', family)
    if (follower.kind !== 'index-locked') continue
    assert.equal(follower.pagedIndex, 7, family)
    assert.equal(follower.derivationPath, path, family)
  }
})

it('leaves the first EVM picker free and mode-locks the first Solana page', () => {
  assert.deepEqual(ledgerChooserConstraint({ family: 'evm', multiChain: false }), {
    kind: 'free'
  })
  assert.deepEqual(ledgerChooserConstraint({ family: 'evm', multiChain: true }), {
    kind: 'free'
  })
  assert.deepEqual(ledgerChooserConstraint({ family: 'solana', multiChain: true }), {
    kind: 'mode-locked',
    mode: 'standard'
  })
  assert.deepEqual(ledgerChooserConstraint({ family: 'zcash', multiChain: true }), { kind: 'free' })
})

it('keeps the Zcash source path and follows the NEAR account the user is viewing', () => {
  const follower = ledgerFollowerConstraint({
    family: 'near',
    network: 'mainnet',
    sharedIndex: derivationIndex(10),
    sourceFamily: 'zcash',
    sourcePath: "m/32'/133'/10'",
    sourceOrigin: 'picked',
    otherPaths: []
  })
  assert.equal(follower.kind, 'near-field-locked')
  if (follower.kind !== 'near-field-locked') return
  assert.equal(follower.sharedIndex, 10)
  const source = {
    sourceOrigin: follower.sourceOrigin,
    sourceFamily: follower.sourceFamily,
    sourcePath: follower.sourcePath,
    followerFamily: 'near',
    otherPaths: follower.otherPaths
  }
  assert.equal(
    ledgerFollowerNotice({ ...source, derivationPath: "m/44'/397'/0'/0'/10'" }),
    "Use the same Ledger and the same account path as the Zcash address m/32'/133'/10'. Path: m/44'/397'/0'/0'/10'. To import a different path, import a single-chain NEAR wallet."
  )
  assert.equal(
    ledgerFollowerNotice({ ...source, derivationPath: "m/44'/397'/4'/0'/10'" }),
    "Use the same Ledger and the same account path as the Zcash address m/32'/133'/10'. Path: m/44'/397'/4'/0'/10'. To import a different path, import a single-chain NEAR wallet."
  )
})

it('names the picked Zcash path, the follower path, and a single-chain EVM import', () => {
  const follower = ledgerFollowerConstraint({
    family: 'evm',
    network: 'mainnet',
    sharedIndex: derivationIndex(7),
    sourceFamily: 'zcash',
    sourcePath: "m/32'/133'/7'",
    sourceOrigin: 'picked',
    otherPaths: []
  })
  assert.equal(follower.kind, 'evm-field-locked')
  if (follower.kind !== 'evm-field-locked') return
  assert.equal(
    evmSelectionPath(evmFollowerSelection('ledger-live', follower.sharedIndex)),
    "m/44'/60'/0'/0/7"
  )
  const source = {
    sourceOrigin: follower.sourceOrigin,
    sourceFamily: follower.sourceFamily,
    sourcePath: follower.sourcePath,
    followerFamily: 'evm',
    otherPaths: follower.otherPaths
  }
  assert.equal(
    ledgerFollowerNotice({ ...source, derivationPath: "m/44'/60'/0'/0/7" }),
    "Use the same Ledger and the same account path as the Zcash address m/32'/133'/7'. Path: m/44'/60'/0'/0/7. To import a different path, import a single-chain EVM wallet."
  )
  assert.equal(
    ledgerFollowerNotice({ ...source, derivationPath: "m/44'/60'/4'/0/7" }),
    "Use the same Ledger and the same account path as the Zcash address m/32'/133'/7'. Path: m/44'/60'/4'/0/7. To import a different path, import a single-chain EVM wallet."
  )
  assert.equal(
    ledgerFollowerNotice({ ...source, derivationPath: "m/44'/60'/7'/0/0" }),
    "Use the same Ledger and the same account path as the Zcash address m/32'/133'/7'. Path: m/44'/60'/7'/0/0. To import a different path, import a single-chain EVM wallet."
  )
})

it('records the shared field of a new import instead of the other path field', () => {
  const indexFor = (family, derivationPath, evmMode) =>
    ledgerNewImportAlignedIndex({ family, derivationPath, network: 'mainnet', evmMode })
  assert.equal(indexFor('evm', "m/44'/60'/123'/0/10", 'ledger-live'), 10)
  assert.equal(indexFor('evm', "m/44'/60'/5'/0/0", 'ledger-live'), 0)
  assert.equal(indexFor('evm', "m/44'/60'/10'/0/99", 'standard'), 10)
  assert.equal(indexFor('evm', "m/44'/60'/0'/0/4", 'standard'), 0)
  assert.equal(indexFor('evm', "m/44'/60'/10'/4", 'legacy'), 10)
  assert.equal(indexFor('near', "m/44'/397'/5'/0'/10'"), 10)
  assert.equal(indexFor('near', "m/44'/397'/2'/0'/1'"), 1)
  assert.equal(indexFor('zcash', "m/32'/133'/10'"), 10)
  assert.equal(indexFor('bitcoin', "m/84'/0'/8'"), 8)
  assert.equal(indexFor('solana', "m/44'/501'"), 0)
  assert.equal(indexFor('evm', "m/44'/60'/10'/4", 'ledger-live'), null)
})

it('uses a stored aligned index when the path would guess a different number', () => {
  const result = aligned(read([{ ...evm("m/44'/60'/0'/0/4"), alignedIndex: 10 }]))
  assert.equal(result.sharedIndex, 10)
  assert.equal(result.sourceFamily, 'evm')
  assert.equal(result.sourcePath, "m/44'/60'/0'/0/4")
  assert.deepEqual(result.otherPaths, [])
  assert.equal(
    aligned(read([{ ...near("m/44'/397'/2'/0'/1'"), alignedIndex: 1 }])).sharedIndex,
    1
  )
  const solanaCredential = createLedgerMultichainHardwareCredential({
    ...device,
    accounts: [{ ...solana("m/44'/501'"), alignedIndex: 4 }]
  })
  assert.equal(solanaCredential.accountExport.accounts[0].alignedIndex, 4)
  assert.equal(
    aligned(
      readSharedLedgerIndex({
        credential: solanaCredential,
        logicalAccountIndex: 0,
        network: 'mainnet'
      })
    ).sharedIndex,
    4
  )
})

it('rejects a logical account whose stored aligned indexes disagree', () => {
  assert.equal(
    read([
      { ...evm("m/44'/60'/0'/0/4"), alignedIndex: 10 },
      { ...zcash("m/32'/133'/10'", 10), alignedIndex: 4 }
    ]).status,
    'unreadable'
  )
})

it('keeps an unstamped chain beside a stored aligned index', () => {
  const matched = aligned(
    read([{ ...evm("m/44'/60'/0'/0/4"), alignedIndex: 10 }, zcash("m/32'/133'/10'", 10)])
  )
  assert.equal(matched.sharedIndex, 10)
  assert.deepEqual(matched.otherPaths, [])
  const different = aligned(
    read([{ ...evm("m/44'/60'/3'/0/0"), alignedIndex: 10 }, zcash("m/32'/133'/7'", 7)])
  )
  assert.equal(different.sharedIndex, 10)
  assert.equal(different.sourceFamily, 'evm')
  assert.deepEqual(different.otherPaths, [{ family: 'zcash', derivationPath: "m/32'/133'/7'" }])
  const bothStored = aligned(
    read([
      { ...evm("m/44'/60'/3'/0/0"), alignedIndex: 10 },
      { ...zcash("m/32'/133'/7'", 7), alignedIndex: 10 }
    ])
  )
  assert.equal(bothStored.sharedIndex, 10)
  assert.deepEqual(bothStored.otherPaths, [])
})

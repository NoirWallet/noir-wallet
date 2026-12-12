import assert from 'node:assert/strict'
import { it } from 'node:test'
import { secp256k1 } from '@noble/curves/secp256k1'
import { ed25519 } from '@noble/curves/ed25519'
import { HDKey } from '@scure/bip32'
import { publicKeyToAddress } from 'viem/accounts'
import { parseLedgerDerivationIndex } from '../../../src/core/wallet/ledger-account-page.ts'
import {
  ledgerChooserConstraint,
  ledgerFollowerConstraint,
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

it('reads an EVM legacy account index', () => {
  const result = aligned(read([evm("m/44'/60'/0'/4")]))
  assert.equal(result.sharedIndex, 4)
  assert.equal(follow(result, 'zcash').derivationPath, "m/32'/133'/4'")
})

it('locks an EVM follower of Zcash account 7 to Ledger Live on page 2', () => {
  const result = aligned(read([zcash("m/32'/133'/7'", 7)]))
  assert.equal(result.sharedIndex, 7)
  const follower = follow(result, 'evm')
  assert.equal(follower.mode, 'ledger-live')
  assert.equal(follower.page, 2)
  assert.equal(follower.pagedIndex, 7)
  assert.equal(follower.derivationPath, "m/44'/60'/7'/0/0")
  assert.equal(follower.fixed, undefined)
})

it('reads a NEAR account-slot path and keeps the follower on account slot 0', () => {
  const result = aligned(read([near("m/44'/397'/0'/0'/4'")]))
  assert.equal(result.sharedIndex, 4)
  const evmFollower = follow(result, 'evm')
  assert.equal(evmFollower.mode, 'ledger-live')
  assert.equal(evmFollower.derivationPath, "m/44'/60'/4'/0/0")
  const nearFollower = follow(result, 'near')
  assert.equal(nearFollower.mode, 'standard')
  assert.equal(nearFollower.page, 1)
  assert.equal(nearFollower.pagedIndex, 4)
  assert.equal(nearFollower.derivationPath, "m/44'/397'/0'/0'/4'")
  assert.deepEqual(nearFollower.fixed, { templateId: 'near', account: 0 })
})

it('reads a NEAR Noir account index', () => {
  const result = aligned(read([near("m/44'/397'/2'/0'/1'")]))
  assert.equal(result.sharedIndex, 2)
  assert.equal(result.sourcePath, "m/44'/397'/2'/0'/1'")
})

it('treats a Solana root account as shared index 0', () => {
  const result = aligned(read([solana("m/44'/501'")]))
  assert.equal(result.sharedIndex, 0)
  assert.equal(result.sourceFamily, 'solana')
  assert.equal(result.sourcePath, "m/44'/501'")
  const follower = follow(result, 'evm')
  assert.equal(follower.derivationPath, "m/44'/60'/0'/0/0")
  assert.equal(
    follower.notice,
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
    follower.notice,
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

it('leaves a single-chain picker free and mode-locks the first multi-chain EVM or Solana page', () => {
  assert.deepEqual(
    ledgerChooserConstraint({ family: 'evm', network: 'mainnet', multiChain: false }),
    {
      kind: 'free'
    }
  )
  assert.deepEqual(
    ledgerChooserConstraint({ family: 'evm', network: 'mainnet', multiChain: true }),
    {
      kind: 'mode-locked',
      mode: 'ledger-live'
    }
  )
  assert.deepEqual(
    ledgerChooserConstraint({ family: 'solana', network: 'testnet', multiChain: true }),
    { kind: 'mode-locked', mode: 'standard' }
  )
  assert.deepEqual(
    ledgerChooserConstraint({ family: 'zcash', network: 'mainnet', multiChain: true }),
    { kind: 'free' }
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
  assert.equal(follower.derivationPath, "m/44'/60'/7'/0/0")
  assert.equal(
    follower.notice,
    "Use the same Ledger and the same account path as the Zcash address m/32'/133'/7'. Path: m/44'/60'/7'/0/0. To import a different path, import a single-chain EVM wallet."
  )
})

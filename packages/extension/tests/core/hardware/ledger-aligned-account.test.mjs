import assert from 'node:assert/strict'
import { it } from 'node:test'
import { secp256k1 } from '@noble/curves/secp256k1'
import { ed25519 } from '@noble/curves/ed25519'
import { publicKeyToAddress } from 'viem/accounts'
import { nearPublicKeyFromImplicitAccountId } from '../../../src/core/chains/near/identifiers.ts'
import {
  ledgerAlignedExtension,
  ledgerChooserFamily,
  ledgerCreateAlignment
} from '../../../src/core/wallet/ledger-aligned-account.ts'
import { createLedgerMultichainHardwareCredential } from '../../../src/core/wallet/hardware-wallet-data.ts'
import { encodeSolanaBase58 } from '../../../src/infrastructure/chains/solana/solana-rpc-codecs.ts'

const evmKey = `0x${secp256k1
  .getPublicKey(new Uint8Array(32).fill(3), false)
  .reduce((hex, byte) => hex + byte.toString(16).padStart(2, '0'), '')}`
const evmAddress = publicKeyToAddress(evmKey).toLowerCase()
const solanaKey = encodeSolanaBase58(ed25519.getPublicKey(new Uint8Array(32).fill(8)))
const nearAddress = Buffer.from(ed25519.getPublicKey(new Uint8Array(32).fill(8))).toString('hex')
const nearKey = nearPublicKeyFromImplicitAccountId(nearAddress)

function credential(accounts) {
  return createLedgerMultichainHardwareCredential({
    deviceModel: 'nanoX',
    deviceName: 'Ledger Test',
    accounts
  })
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

function zcash(network, hdIndex, logicalAccountIndex = 0) {
  const mainnet = network === 'mainnet'
  return {
    family: 'zcash',
    accountIndex: logicalAccountIndex,
    derivationPath: `m/32'/${mainnet ? 133 : 1}'/${hdIndex}'`,
    network,
    ufvk: mainnet ? 'uview1public-unfunded-vector' : 'uviewtest1public-unfunded-vector',
    accountHdIndex: hdIndex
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

function plan(credentialValue, network, families, logicalAccountIndex = 0) {
  return ledgerAlignedExtension({
    credential: credentialValue,
    logicalAccountIndex,
    network,
    families
  })
}

it('adds the other families at the Zcash account index', () => {
  assert.deepEqual(
    plan(credential([zcash('mainnet', 2)]), 'mainnet', ['bitcoin', 'evm', 'solana', 'near']),
    {
      status: 'aligned',
      sharedAccountIndex: 2,
      source: {
        family: 'zcash',
        derivationPath: "m/32'/133'/2'",
        sharedAccountIndex: 2
      },
      additions: [
        { family: 'bitcoin', derivationPath: "m/84'/0'/2'", sharedAccountIndex: 2 },
        { family: 'evm', derivationPath: "m/44'/60'/2'/0/0", sharedAccountIndex: 2 },
        { family: 'solana', derivationPath: "m/44'/501'/2'/0'", sharedAccountIndex: 2 },
        { family: 'near', derivationPath: "m/44'/397'/2'/0'/0'", sharedAccountIndex: 2 }
      ],
      divergent: [],
      unindexed: []
    }
  )
  assert.deepEqual(plan(credential([zcash('testnet', 2)]), 'testnet', ['bitcoin']), {
    status: 'aligned',
    sharedAccountIndex: 2,
    source: {
      family: 'zcash',
      derivationPath: "m/32'/1'/2'",
      sharedAccountIndex: 2
    },
    additions: [{ family: 'bitcoin', derivationPath: "m/84'/1'/2'", sharedAccountIndex: 2 }],
    divergent: [],
    unindexed: []
  })
})

it('follows a leading Legacy EVM address index when adding Zcash', () => {
  assert.deepEqual(plan(credential([evm("m/44'/60'/0'/4")]), 'mainnet', ['zcash']), {
    status: 'aligned',
    sharedAccountIndex: 4,
    source: {
      family: 'evm',
      derivationPath: "m/44'/60'/0'/4",
      sharedAccountIndex: 4
    },
    additions: [{ family: 'zcash', derivationPath: "m/32'/133'/4'", sharedAccountIndex: 4 }],
    divergent: [],
    unindexed: []
  })
})

it('reads an EVM standard address index when the account slot is 0', () => {
  assert.deepEqual(plan(credential([evm("m/44'/60'/0'/0/4")]), 'mainnet', ['zcash']), {
    status: 'aligned',
    sharedAccountIndex: 4,
    source: {
      family: 'evm',
      derivationPath: "m/44'/60'/0'/0/4",
      sharedAccountIndex: 4
    },
    additions: [{ family: 'zcash', derivationPath: "m/32'/133'/4'", sharedAccountIndex: 4 }],
    divergent: [],
    unindexed: []
  })
})

it('reads a nonzero EVM account slot when both slots are set', () => {
  assert.deepEqual(plan(credential([evm("m/44'/60'/3'/0/5")]), 'mainnet', ['zcash']), {
    status: 'aligned',
    sharedAccountIndex: 3,
    source: {
      family: 'evm',
      derivationPath: "m/44'/60'/3'/0/5",
      sharedAccountIndex: 3
    },
    additions: [{ family: 'zcash', derivationPath: "m/32'/133'/3'", sharedAccountIndex: 3 }],
    divergent: [],
    unindexed: []
  })
})

it('reads the NEAR account slot from a Noir path', () => {
  assert.deepEqual(plan(credential([near("m/44'/397'/2'/0'/1'")]), 'mainnet', ['evm']), {
    status: 'aligned',
    sharedAccountIndex: 2,
    source: {
      family: 'near',
      derivationPath: "m/44'/397'/2'/0'/1'",
      sharedAccountIndex: 2
    },
    additions: [{ family: 'evm', derivationPath: "m/44'/60'/2'/0/0", sharedAccountIndex: 2 }],
    divergent: [],
    unindexed: []
  })
})

it('follows the first account index and reports a later mismatch', () => {
  assert.deepEqual(
    plan(credential([evm("m/44'/60'/0'/4"), zcash('mainnet', 1)]), 'mainnet', ['bitcoin']),
    {
      status: 'aligned',
      sharedAccountIndex: 4,
      source: {
        family: 'evm',
        derivationPath: "m/44'/60'/0'/4",
        sharedAccountIndex: 4
      },
      additions: [{ family: 'bitcoin', derivationPath: "m/84'/0'/4'", sharedAccountIndex: 4 }],
      divergent: [
        {
          family: 'zcash',
          derivationPath: "m/32'/133'/1'",
          sharedAccountIndex: 1
        }
      ],
      unindexed: []
    }
  )
})

it('uses account 0 when the only path is the Solana root', () => {
  assert.deepEqual(plan(credential([solana("m/44'/501'")]), 'mainnet', ['evm']), {
    status: 'aligned',
    sharedAccountIndex: 0,
    source: {
      family: 'solana',
      derivationPath: "m/44'/501'",
      sharedAccountIndex: null
    },
    additions: [{ family: 'evm', derivationPath: "m/44'/60'/0'/0/0", sharedAccountIndex: 0 }],
    divergent: [],
    unindexed: []
  })
})

it('stays on the picker when this logical account has no chains', () => {
  assert.deepEqual(plan(undefined, 'mainnet', ['evm']), { status: 'picker' })
  assert.deepEqual(plan(credential([zcash('mainnet', 2, 1)]), 'mainnet', ['evm']), {
    status: 'picker'
  })
})

it('refuses a populated account whose path has no reusable index', () => {
  assert.deepEqual(plan(credential([solana("m/44'/501'/2'/1'")]), 'mainnet', ['evm']), {
    status: 'unreadable'
  })
})

it('picks the chooser family in chain order', () => {
  assert.equal(ledgerChooserFamily(['evm', 'zcash']), 'zcash')
  assert.equal(ledgerChooserFamily(['evm']), null)
  assert.equal(ledgerChooserFamily(['solana', 'near']), 'solana')
})

it('reuses the picked Zcash account index for every other selected chain', () => {
  assert.deepEqual(
    ledgerCreateAlignment({
      sourceFamily: 'zcash',
      sourcePath: "m/32'/133'/2'",
      network: 'mainnet',
      families: ['evm', 'zcash']
    }),
    {
      status: 'aligned',
      sharedAccountIndex: 2,
      additions: [{ family: 'evm', derivationPath: "m/44'/60'/2'/0/0", sharedAccountIndex: 2 }]
    }
  )
  assert.deepEqual(
    ledgerCreateAlignment({
      sourceFamily: 'zcash',
      sourcePath: "m/32'/133'/2'",
      network: 'mainnet',
      families: ['near', 'solana', 'bitcoin', 'zcash']
    }),
    {
      status: 'aligned',
      sharedAccountIndex: 2,
      additions: [
        { family: 'bitcoin', derivationPath: "m/84'/0'/2'", sharedAccountIndex: 2 },
        { family: 'solana', derivationPath: "m/44'/501'/2'/0'", sharedAccountIndex: 2 },
        { family: 'near', derivationPath: "m/44'/397'/2'/0'/0'", sharedAccountIndex: 2 }
      ]
    }
  )
})

it('leaves a single selected chain on its own plan', () => {
  assert.deepEqual(
    ledgerCreateAlignment({
      sourceFamily: 'zcash',
      sourcePath: "m/32'/133'/2'",
      network: 'mainnet',
      families: ['zcash']
    }),
    { status: 'single' }
  )
})

it('refuses a Solana root path when another chain is selected', () => {
  assert.deepEqual(
    ledgerCreateAlignment({
      sourceFamily: 'solana',
      sourcePath: "m/44'/501'",
      network: 'mainnet',
      families: ['evm', 'solana']
    }),
    { status: 'unreadable' }
  )
})

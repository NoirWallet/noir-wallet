import { test } from 'node:test'
import { expect } from '@playwright/test'

import { parseSigningCommandId } from '../../../../src/core/keyring/ports/index.ts'
import { buildSolanaNativeTransfer } from '../../../../src/infrastructure/chains/solana/solana-transaction-builder.ts'
import { encodeSolanaBase58 } from '../../../../src/infrastructure/chains/solana/solana-rpc-codecs.ts'
import { PublicKey } from '@solana/web3.js'
import { parseSigningSummary } from '../../../../src/core/keyring/domain/signing-summary-validation.ts'
import {
  adaptSolanaPreparedSigning,
  interpretSolanaInstruction,
  parseSolanaPeaSigningPreparePayload
} from '../../../../src/infrastructure/keyring/multichain/signing-adapter-solana.ts'

const chainId = 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1'
const sender = 'HAgk14JpMQLgt6rVgv7cBQFJWFto5Dqxi472uT3DKpqk'
const computeProgram = 'ComputeBudget111111111111111111111111111111'
const systemProgram = '11111111111111111111111111111111'
const built = buildSolanaNativeTransfer({
  chainId,
  sender,
  recipient: 'SysvarRent111111111111111111111111111111111',
  recentBlockhash: 'SysvarC1ock11111111111111111111111111111111',
  lamports: '1'
})

function computeData(discriminator, value, bytes) {
  const data = Buffer.alloc(1 + bytes)
  data[0] = discriminator
  if (bytes === 4) data.writeUInt32LE(Number(value), 1)
  else data.writeBigUInt64LE(BigInt(value), 1)
  return data.toString('base64')
}

function rawPrepared() {
  return {
    requestId: 1,
    account: {
      accountId: `${chainId}:${sender}`,
      address: sender,
      derivationPath: "m/44'/501'/0'/0'",
      publicKey: sender,
      curve: 'ed25519',
      addressScheme: 'solana',
      derivationScheme: 'slip10'
    },
    messageHash: '11'.repeat(32),
    summary: {
      chainId,
      version: 'legacy',
      signer: sender,
      signerIndex: 0,
      feePayer: sender,
      recentBlockhash: 'SysvarC1ock11111111111111111111111111111111',
      requiredSignatures: 1,
      readonlySignedAccounts: 0,
      readonlyUnsignedAccounts: 2,
      existingSignatureIndexes: [],
      staticAccountKeys: [sender, computeProgram, systemProgram],
      instructions: [
        {
          programIdIndex: 1,
          programId: computeProgram,
          accountIndexes: [],
          data: computeData(2, 200_000, 4)
        },
        {
          programIdIndex: 1,
          programId: computeProgram,
          accountIndexes: [],
          data: computeData(3, 250, 8)
        },
        {
          programIdIndex: 2,
          programId: systemProgram,
          accountIndexes: [],
          data: 'AQ=='
        }
      ],
      addressTableLookups: []
    }
  }
}

const reviewContext = {
  messageBase64: built.messageBase64,
  feeLamports: '5050',
  feeContextSlot: 10,
  simulationUnitsConsumed: '12345',
  simulationStatus: 'succeeded',
  simulationContextSlot: 11,
  lookupTables: []
}

test('decodes Solana compute budget fees and cautions for an unknown program instruction', async () => {
  const adapted = await adaptSolanaPreparedSigning(
    rawPrepared(),
    {
      kind: 'solana-transaction',
      chainId,
      accountIndex: 0,
      transaction: built.transactionBase64,
      reviewContext
    },
    parseSigningCommandId('signing-command:solana:compute-budget'),
    Date.now() + 60_000,
    false
  )
  expect(adapted.prepared.summary).toMatchObject({
    review: {
      level: 'caution',
      issues: [{ code: 'unrecognized-instruction', subjectIndex: 2 }]
    },
    fields: {
      feeLamports: '5050',
      computeUnitLimit: '200000',
      computeUnitPriceMicroLamports: '250',
      maximumPriorityFeeLamports: '50',
      simulationUnitsConsumed: '12345',
      instructions: [
        { interpretation: { kind: 'compute-unit-limit', units: '200000' } },
        { interpretation: { kind: 'compute-unit-price', microLamports: '250' } },
        { interpretation: { kind: 'unrecognized' } }
      ]
    }
  })
})

test('rejects a fee quote bound to different Solana message bytes', async () => {
  await expect(
    adaptSolanaPreparedSigning(
      rawPrepared(),
      {
        kind: 'solana-transaction',
        chainId,
        accountIndex: 0,
        transaction: built.transactionBase64,
        reviewContext: { ...reviewContext, messageBase64: 'AQ==' }
      },
      parseSigningCommandId('signing-command:solana:wrong-fee-message'),
      Date.now() + 60_000,
      false
    )
  ).rejects.toThrow(/different transaction message/)
})

test('preserves a failed simulation as an explicit review warning', async () => {
  const adapted = await adaptSolanaPreparedSigning(
    rawPrepared(),
    {
      kind: 'solana-transaction',
      chainId,
      accountIndex: 0,
      transaction: built.transactionBase64,
      reviewContext: {
        ...reviewContext,
        simulationStatus: 'failed',
        simulationUnitsConsumed: null
      }
    },
    parseSigningCommandId('signing-command:solana:failed-simulation'),
    Date.now() + 60_000,
    false
  )
  expect(adapted.prepared.summary).toMatchObject({
    review: {
      level: 'caution',
      issues: [{ code: 'unrecognized-instruction', subjectIndex: 2 }, { code: 'simulation-failed' }]
    },
    fields: {
      simulationStatus: 'failed',
      simulationUnitsConsumed: null
    }
  })
})

test('resolves v0 lookup accounts before interpreting instructions', async () => {
  const tableBytes = Uint8Array.from({ length: 32 }, () => 7)
  const tableKey = encodeSolanaBase58(tableBytes)
  const transferData = Buffer.alloc(12)
  transferData.writeUInt32LE(2, 0)
  transferData.writeBigUInt64LE(9n, 4)
  const message = Buffer.concat([
    Buffer.from([0x80, 1, 0, 0, 1]),
    Buffer.alloc(32),
    Buffer.alloc(32),
    Buffer.from([1, 2, 2, 0, 1, transferData.length]),
    transferData,
    Buffer.from([1]),
    Buffer.from(tableBytes),
    Buffer.from([1, 1, 1, 3])
  ])
  const transactionBase64 = Buffer.concat([Buffer.from([1]), Buffer.alloc(64), message]).toString(
    'base64'
  )
  const raw = rawPrepared()
  raw.summary.version = 'v0'
  raw.summary.staticAccountKeys = [sender]
  raw.summary.readonlyUnsignedAccounts = 0
  raw.summary.instructions = [
    {
      programIdIndex: 2,
      programId: systemProgram,
      accountIndexes: [0, 1],
      data: transferData.toString('base64')
    }
  ]
  raw.summary.addressTableLookups = [
    { accountKey: tableKey, writableIndexes: [1], readonlyIndexes: [3] }
  ]
  const adapted = await adaptSolanaPreparedSigning(
    raw,
    {
      kind: 'solana-transaction',
      chainId,
      accountIndex: 0,
      transaction: transactionBase64,
      reviewContext: {
        messageBase64: message.toString('base64'),
        feeLamports: '5000',
        feeContextSlot: 20,
        simulationUnitsConsumed: '800',
        simulationStatus: 'succeeded',
        simulationContextSlot: 21,
        lookupTables: [
          {
            accountKey: tableKey,
            contextSlot: 19,
            addresses: [
              sender,
              'SysvarRent111111111111111111111111111111111',
              sender,
              systemProgram
            ]
          }
        ]
      }
    },
    parseSigningCommandId('signing-command:solana:v0-lookup'),
    Date.now() + 60_000,
    false
  )
  expect(adapted.prepared.summary).toMatchObject({
    review: { level: 'standard' },
    fields: {
      messageVersion: 'v0',
      addressTableLookups: [
        {
          accountKey: tableKey,
          writableAddresses: ['SysvarRent111111111111111111111111111111111'],
          readonlyAddresses: [systemProgram]
        }
      ],
      instructions: [
        {
          programId: systemProgram,
          accounts: [
            { address: sender, source: 'static', signer: true, writable: true },
            {
              address: 'SysvarRent111111111111111111111111111111111',
              source: 'lookup',
              signer: false,
              writable: true
            }
          ],
          interpretation: {
            kind: 'system-transfer',
            from: sender,
            to: 'SysvarRent111111111111111111111111111111111',
            lamports: '9'
          }
        }
      ]
    }
  })
})

// Public `public-abandon-12` Solana task PEA vector from upstream PEA v2 (feature/pea-multichain).
const taskPea = Object.freeze({
  address: 'GCY34d4fjJcL9bMi8pLow1mfN2VBXsx6dE4cM2dKLfJu',
  publicKey: 'GCY34d4fjJcL9bMi8pLow1mfN2VBXsx6dE4cM2dKLfJu',
  curve: 'ed25519',
  derivationScheme: 'pea_v2',
  parent: Object.freeze({ accountIndex: 0 }),
  appId: 'noir:task:v1:0:0',
  family: 'solana',
  addressScheme: 'solana'
})
const peaTransfer = buildSolanaNativeTransfer({
  chainId,
  sender: taskPea.address,
  recipient: 'SysvarRent111111111111111111111111111111111',
  recentBlockhash: 'SysvarC1ock11111111111111111111111111111111',
  lamports: '1'
})

function rawPeaPrepared(signer = taskPea.address) {
  const prepared = rawPrepared()
  return {
    ...prepared,
    account: {
      accountId: `${chainId}:${signer}`,
      address: signer,
      derivationPath: 'm',
      publicKey: signer,
      curve: 'ed25519',
      addressScheme: 'solana',
      derivationScheme: 'imported'
    },
    summary: {
      ...prepared.summary,
      signer,
      feePayer: signer,
      staticAccountKeys: [signer, computeProgram, systemProgram]
    }
  }
}

test('binds PEA Solana transactions to the task PEA derived for the same request', async () => {
  const payload = parseSolanaPeaSigningPreparePayload({
    kind: 'pea-solana-transaction',
    chainId,
    accountIndex: 0,
    appId: taskPea.appId,
    transaction: peaTransfer.transactionBase64
  })
  const commandId = parseSigningCommandId('signing-command:solana:task-pea')
  const adapted = await adaptSolanaPreparedSigning(
    rawPeaPrepared(),
    payload,
    commandId,
    Date.now() + 60_000,
    false,
    taskPea
  )
  expect(adapted).toMatchObject({
    kind: 'pea-solana-transaction',
    account: { address: taskPea.address, derivationScheme: 'imported' }
  })
  expect(adapted.prepared.summary.fields.requiredSigners).toEqual([taskPea.address])

  await expect(
    adaptSolanaPreparedSigning(
      rawPeaPrepared(sender),
      payload,
      commandId,
      Date.now() + 60_000,
      false,
      taskPea
    )
  ).rejects.toThrow(/does not match its task PEA/)
  await expect(
    adaptSolanaPreparedSigning(rawPeaPrepared(), payload, commandId, Date.now() + 60_000, false)
  ).rejects.toThrow(/exactly the PEA signing kinds/)
  await expect(
    adaptSolanaPreparedSigning(
      rawPrepared(),
      {
        kind: 'solana-transaction',
        chainId,
        accountIndex: 0,
        transaction: built.transactionBase64
      },
      commandId,
      Date.now() + 60_000,
      false,
      taskPea
    )
  ).rejects.toThrow(/exactly the PEA signing kinds/)
})

test('requires a canonical task appId on PEA Solana payloads', () => {
  const message = new TextEncoder().encode('Solana task PEA proof')
  const base = {
    kind: 'pea-solana-message',
    chainId,
    accountIndex: 0,
    appId: taskPea.appId,
    message
  }
  expect(parseSolanaPeaSigningPreparePayload(base)).toMatchObject({
    kind: 'pea-solana-message',
    accountIndex: 0,
    appId: taskPea.appId
  })
  const { appId: _appId, ...withoutAppId } = base
  for (const payload of [
    withoutAppId,
    { ...base, appId: 'noir:task:v1:00:0' },
    { ...base, kind: 'solana-message' },
    { ...base, chainId: 'eip155:1' },
    { ...base, extra: true }
  ]) {
    expect(() => parseSolanaPeaSigningPreparePayload(payload)).toThrow()
  }
})

const tokenProgram = 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA'
const tokenAccount = 'SysvarRent111111111111111111111111111111111'
const delegate = 'SysvarC1ock11111111111111111111111111111111'
const mint = 'So11111111111111111111111111111111111111112'

function account(address, signer, writable) {
  return { address, signer, writable, source: 'static' }
}

function bytes(...values) {
  return Uint8Array.from(
    values.flatMap(value => (typeof value === 'number' ? [value] : [...value]))
  )
}

function u64(value) {
  const buffer = Buffer.alloc(8)
  buffer.writeBigUInt64LE(BigInt(value))
  return buffer
}

test('decodes SPL token approvals, authority changes and account closures', () => {
  const owner = account(sender, true, true)
  const source = account(tokenAccount, false, true)
  const delegateAccount = account(delegate, false, false)
  const mintAccount = account(mint, false, false)

  expect(
    interpretSolanaInstruction(tokenProgram, [source, delegateAccount, owner], bytes(4, u64(500)))
  ).toEqual({
    kind: 'spl-token-approve',
    source: tokenAccount,
    delegate,
    owner: sender,
    amountRaw: '500',
    mint: null,
    decimals: null
  })
  expect(
    interpretSolanaInstruction(
      tokenProgram,
      [source, mintAccount, delegateAccount, owner],
      bytes(13, u64('18446744073709551615'), 6)
    )
  ).toEqual({
    kind: 'spl-token-approve',
    source: tokenAccount,
    delegate,
    owner: sender,
    amountRaw: '18446744073709551615',
    mint,
    decimals: 6
  })
  expect(
    interpretSolanaInstruction(
      tokenProgram,
      [source, owner],
      bytes(6, 2, 1, new PublicKey(delegate).toBytes())
    )
  ).toEqual({
    kind: 'spl-token-set-authority',
    target: tokenAccount,
    currentAuthority: sender,
    authorityType: 2,
    newAuthority: delegate
  })
  expect(interpretSolanaInstruction(tokenProgram, [source, owner], bytes(6, 0, 0))).toEqual({
    kind: 'spl-token-set-authority',
    target: tokenAccount,
    currentAuthority: sender,
    authorityType: 0,
    newAuthority: null
  })
  expect(
    interpretSolanaInstruction(tokenProgram, [source, account(sender, true, true), owner], bytes(9))
  ).toEqual({
    kind: 'spl-token-close-account',
    account: tokenAccount,
    destination: sender,
    owner: sender
  })

  // Multisig signers, malformed options, other programs and read-only targets stay unknown.
  for (const [programId, accounts, data] of [
    [
      tokenProgram,
      [source, delegateAccount, owner, account(delegate, true, false)],
      bytes(4, u64(1))
    ],
    [tokenProgram, [source, owner], bytes(6, 2, 2, new PublicKey(delegate).toBytes())],
    [tokenProgram, [source, owner], bytes(6, 2, 1)],
    [systemProgram, [source, owner], bytes(6, 0, 0)],
    [tokenProgram, [account(tokenAccount, false, false), owner], bytes(6, 0, 0)],
    [tokenProgram, [source, delegateAccount, account(sender, false, true)], bytes(9)]
  ]) {
    expect(interpretSolanaInstruction(programId, accounts, data)).toEqual({ kind: 'unrecognized' })
  }
})

test('warns on token approvals and authority changes by instruction index', async () => {
  const prepared = rawPrepared()
  const keys = [sender, tokenAccount, mint, delegate, tokenProgram]
  prepared.summary = {
    ...prepared.summary,
    readonlyUnsignedAccounts: 2,
    staticAccountKeys: keys,
    instructions: [
      {
        programIdIndex: 4,
        programId: tokenProgram,
        accountIndexes: [1, 3, 0],
        data: Buffer.from(bytes(4, u64(500))).toString('base64')
      },
      {
        programIdIndex: 4,
        programId: tokenProgram,
        accountIndexes: [1, 0],
        data: Buffer.from(bytes(6, 2, 1, new PublicKey(delegate).toBytes())).toString('base64')
      },
      {
        programIdIndex: 4,
        programId: tokenProgram,
        accountIndexes: [1, 0, 0],
        data: Buffer.from(bytes(9)).toString('base64')
      }
    ]
  }
  const adapted = await adaptSolanaPreparedSigning(
    prepared,
    { kind: 'solana-transaction', chainId, accountIndex: 0, transaction: built.transactionBase64 },
    parseSigningCommandId('signing-command:solana:token-control'),
    Date.now() + 60_000,
    false
  )
  const summary = adapted.prepared.summary
  expect(summary.review).toEqual({
    level: 'caution',
    issues: [
      { code: 'token-approval', subjectIndex: 0 },
      { code: 'authority-change', subjectIndex: 1 }
    ]
  })
  expect(summary.fields.instructions.map(instruction => instruction.interpretation.kind)).toEqual([
    'spl-token-approve',
    'spl-token-set-authority',
    'spl-token-close-account'
  ])

  const expectation = { family: 'solana', chainId, operation: 'transaction' }
  for (const review of [
    { level: 'caution', issues: [{ code: 'token-approval', subjectIndex: 0 }] },
    {
      level: 'caution',
      issues: [
        { code: 'token-approval', subjectIndex: 0 },
        { code: 'authority-change', subjectIndex: 2 }
      ]
    },
    { level: 'standard', issues: summary.review.issues }
  ]) {
    expect(() => parseSigningSummary({ ...summary, review }, expectation)).toThrow()
  }
})

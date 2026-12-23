import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { expect } from '@playwright/test'

import {
  createKeyringCommandSuccess,
  parseKeyringCommand
} from '../../../../src/core/keyring/ports/index.ts'
import { parseKeyDomainId } from '../../../../src/core/keyring/domain/index.ts'
import { parseSigningCommandId } from '../../../../src/core/keyring/ports/index.ts'
import { decodeChromeRuntimeCommand } from '../../../../src/infrastructure/keyring/multichain/chrome-runtime-codec.ts'
import * as utils from 'near-api-js/lib/utils/index.js'

import {
  NearMultichainSigningClient,
  nearSigningAccountIndex
} from '../../../../src/infrastructure/keyring/multichain/near-signing-client.ts'

const chainId = 'near:mainnet'
const signer = '5510e2b44cae6eb807e3e0e45d579dda058c274abcba15e5cb84636f5d1ee412'
const publicKey = 'ed25519:6j4b6zUaty6fD1awqcGCCU9JYGCWYUgdJhQrzfZhqE25'
const blockHash = 'SysvarC1ock11111111111111111111111111111111'
const keyDomainId = parseKeyDomainId('key-domain:near-signing-test')
const binding = {
  kind: 'credential',
  keyDomainId,
  credentialGenerationId: 'credential-generation:1',
  globalUnlockEpoch: 'global-unlock:1'
}
const transaction = {
  chainId,
  accountIndex: 0,
  signerId: signer,
  receiverId: 'alice.near',
  nonce: '1',
  blockHash,
  actions: [{ type: 'transfer', depositYocto: '1' }]
}
const payload = { kind: 'near-transaction', chainId, accountIndex: 0, transaction }

function preparedValue(commandId) {
  return {
    commandId,
    chainId,
    operation: 'transaction',
    summary: {
      schema: 'near.transaction.v1',
      chainId,
      operation: 'transaction',
      review: { level: 'standard', issues: [] },
      fields: {
        signerId: signer,
        publicKey,
        nonce: '1',
        receiverId: 'alice.near',
        blockHash,
        actions: [{ kind: 'transfer', depositYocto: '1' }]
      }
    },
    payloadFingerprint: { algorithm: 'sha256', digestHex: '1'.repeat(64) },
    execution: { kind: 'internal' },
    expiresAt: 1_800_000_000_000
  }
}

test('uses the credential binding for NEAR transaction prepare and confirm', async () => {
  const calls = []
  const client = new NearMultichainSigningClient({
    credentials: {
      getCredentialBinding: async requested => (calls.push(['binding', requested]), binding)
    },
    now: () => 1_000,
    createCommandId: (() => {
      let index = 0
      return () => `keyring-command:test:${++index}`
    })(),
    forward: async (_method, forwardedPayload) => {
      const command = parseKeyringCommand(decodeChromeRuntimeCommand(forwardedPayload.command))
      calls.push([command.operation, command.binding, command.payload])
      if (command.operation === 'signing.prepare') {
        return createKeyringCommandSuccess(
          command.commandId,
          preparedValue('signing-command:near:1')
        )
      }
      return createKeyringCommandSuccess(command.commandId, {
        kind: 'signed-payload',
        payload: { encoding: 'base64', value: 'AQ==' },
        transactionId: blockHash
      })
    }
  })

  const prepared = await client.prepare(keyDomainId, payload)
  expect(prepared).toMatchObject({
    commandId: 'signing-command:near:1',
    summary: { schema: 'near.transaction.v1', review: { level: 'standard' } }
  })
  await expect(
    client.confirm(keyDomainId, parseSigningCommandId('signing-command:near:1'))
  ).resolves.toEqual({
    kind: 'signed-payload',
    payload: { encoding: 'base64', value: 'AQ==' },
    transactionId: blockHash
  })
  expect(calls).toEqual([
    ['binding', keyDomainId],
    ['signing.prepare', binding, payload],
    ['binding', keyDomainId],
    ['signing.confirm', binding, { signingCommandId: 'signing-command:near:1' }]
  ])
  await client.destroy()
})

test('rejects a prepared response bound to another chain', async () => {
  const client = new NearMultichainSigningClient({
    credentials: { getCredentialBinding: async () => binding },
    now: () => 1_000,
    createCommandId: () => 'keyring-command:invalid-chain',
    forward: async (_method, forwardedPayload) => {
      const command = parseKeyringCommand(decodeChromeRuntimeCommand(forwardedPayload.command))
      return createKeyringCommandSuccess(command.commandId, {
        ...preparedValue('signing-command:near:invalid'),
        chainId: 'near:testnet'
      })
    }
  })

  await expect(client.prepare(keyDomainId, payload)).rejects.toMatchObject({
    code: 'INVALID_RESPONSE'
  })
  await client.destroy()
})

const peaAddress = 'b90b217039eed36162aef24e79ec0be08063210c65eff1a1c3d1af7c11fa8af4'
const peaPublicKey = 'ed25519:DTLGYm12WdyTMRtPRtYAhrudpDuQYvTJnfrgq3StWJfV'

test('derives a NEAR PEA and prepares private transaction and message signing', async () => {
  const calls = []
  let devicePrompts = 0
  const client = new NearMultichainSigningClient({
    credentials: { getCredentialBinding: async () => binding },
    device: {
      resolveAccount: async () => null,
      requestSignature: async () => {
        devicePrompts += 1
        throw new Error('Software Private must not prompt a device')
      }
    },
    now: () => 1_000,
    createCommandId: () => 'keyring-command:near-pea',
    forward: async (_method, forwardedPayload) => {
      const command = parseKeyringCommand(decodeChromeRuntimeCommand(forwardedPayload.command))
      calls.push([command.operation, command.payload])
      if (command.operation === 'account.derive-public') {
        return createKeyringCommandSuccess(command.commandId, {
          address: peaAddress,
          publicKey: peaPublicKey,
          curve: 'ed25519',
          derivationScheme: 'pea_v2',
          parent: { accountIndex: 0 },
          family: 'near',
          addressScheme: 'near'
        })
      }
      if (command.payload.kind === 'pea-near-message') {
        return createKeyringCommandSuccess(command.commandId, {
          ...preparedValue('signing-command:near:pea-message'),
          operation: 'message',
          summary: {
            schema: 'near.nep413-message.v1',
            chainId,
            operation: 'message',
            review: { level: 'standard', issues: [] },
            fields: {
              signerId: signer,
              publicKey,
              message: {
                encoding: 'utf8',
                value: 'hello',
                byteLength: 5,
                sha256: 'ab'.repeat(32)
              },
              nonceBase64: Buffer.alloc(32, 7).toString('base64'),
              recipient: 'alice.near',
              callbackUrl: null
            }
          }
        })
      }
      return createKeyringCommandSuccess(
        command.commandId,
        preparedValue('signing-command:near:pea')
      )
    }
  })

  await expect(client.deriveNearPea(keyDomainId, 0)).resolves.toEqual({
    address: peaAddress,
    publicKey: peaPublicKey,
    curve: 'ed25519',
    derivationScheme: 'pea_v2',
    parent: { accountIndex: 0 }
  })
  const peaTransaction = { ...payload, kind: 'pea-near-transaction' }
  await expect(client.prepare(keyDomainId, peaTransaction)).resolves.toMatchObject({
    operation: 'transaction',
    summary: { schema: 'near.transaction.v1' }
  })
  const messageRequest = {
    chainId,
    accountIndex: 0,
    accountId: peaAddress,
    message: 'hello',
    recipient: 'alice.near',
    nonce: 'AQ==',
    callbackUrl: null,
    state: null
  }
  await expect(
    client.prepare(keyDomainId, {
      kind: 'pea-near-message',
      chainId,
      accountIndex: 0,
      request: messageRequest
    })
  ).resolves.toMatchObject({ operation: 'message' })
  expect(calls).toEqual([
    ['account.derive-public', { family: 'near-pea', accountIndex: 0 }],
    ['signing.prepare', { kind: 'pea-near-transaction', chainId, accountIndex: 0, transaction }],
    [
      'signing.prepare',
      {
        kind: 'pea-near-message',
        chainId,
        accountIndex: 0,
        request: messageRequest
      }
    ]
  ])
  await expect(
    client.confirm(
      keyDomainId,
      parseSigningCommandId('signing-command:near:pea'),
      undefined,
      undefined,
      { kind: 'external', request: { encoding: 'base64', value: 'AQ==' } },
      {
        payload: peaTransaction,
        prepared: preparedValue('signing-command:near:pea'),
        accountId: 'account:near'
      }
    )
  ).rejects.toThrow(/Signing recovery binding: account changed/)
  expect(devicePrompts).toBe(0)
  await client.destroy()
})

function syntheticMlDsaPublicKey() {
  const bytes = new Uint8Array(1952)
  bytes[0] = 1
  return `ml-dsa-65:${utils.serialize.base_encode(bytes)}`
}

test('keeps an ed25519 primary on the existing prepare payload', async () => {
  const calls = []
  let accessReads = 0
  const client = new NearMultichainSigningClient({
    credentials: { getCredentialBinding: async () => binding },
    now: () => 1_000,
    createCommandId: () => 'keyring-command:test:ed25519',
    resolveSigner: async () => ({
      resolved: {
        scheme: 'ed25519',
        signer: { kind: 'account' },
        publicKey
      },
      walletKind: 'software'
    }),
    readAccessKey: async () => {
      accessReads += 1
      return { publicKey, permission: { kind: 'full-access' } }
    },
    forward: async (_method, forwardedPayload) => {
      const command = parseKeyringCommand(decodeChromeRuntimeCommand(forwardedPayload.command))
      calls.push(command.payload)
      return createKeyringCommandSuccess(
        command.commandId,
        preparedValue('signing-command:near:ed')
      )
    }
  })
  await client.prepare(keyDomainId, payload)
  expect(accessReads).toBe(0)
  expect(calls[0]).toEqual(payload)
  expect(Object.hasOwn(calls[0], 'scheme')).toBe(false)
  await client.destroy()
})

test('sends an ML-DSA wallet-seed primary through the ML-DSA prepare payload', async () => {
  const mlDsaKey = syntheticMlDsaPublicKey()
  const calls = []
  const client = new NearMultichainSigningClient({
    credentials: { getCredentialBinding: async () => binding },
    now: () => 1_000,
    createCommandId: () => 'keyring-command:test:mldsa',
    resolveSigner: async () => ({
      resolved: {
        scheme: 'ml-dsa-65',
        signer: { kind: 'wallet-seed', accountIndex: 4 },
        publicKey: mlDsaKey
      },
      walletKind: 'software'
    }),
    readAccessKey: async (accountId, key) => {
      expect(accountId).toBe(signer)
      expect(key === mlDsaKey).toBe(true)
      return { publicKey: key, permission: { kind: 'full-access' } }
    },
    forward: async (_method, forwardedPayload) => {
      const command = parseKeyringCommand(decodeChromeRuntimeCommand(forwardedPayload.command))
      calls.push(command.payload)
      return createKeyringCommandSuccess(
        command.commandId,
        preparedValue('signing-command:near:mldsa')
      )
    }
  })
  await client.prepare(keyDomainId, payload)
  expect(calls[0].scheme).toBe('ml-dsa-65')
  expect(calls[0].accountIndex).toBe(4)
  expect(calls[0].transaction.accountIndex).toBe(4)
  expect(calls[0].signingPublicKey === mlDsaKey).toBe(true)
  await client.destroy()
})

test('uses index 0 for an ML-DSA private-key vault', async () => {
  const mlDsaKey = syntheticMlDsaPublicKey()
  const calls = []
  const client = new NearMultichainSigningClient({
    credentials: { getCredentialBinding: async () => binding },
    now: () => 1_000,
    createCommandId: () => 'keyring-command:test:vault',
    resolveSigner: async () => ({
      resolved: {
        scheme: 'ml-dsa-65',
        signer: { kind: 'account' },
        publicKey: mlDsaKey
      },
      walletKind: 'private-key'
    }),
    readAccessKey: async (_accountId, key) => ({
      publicKey: key,
      permission: { kind: 'full-access' }
    }),
    forward: async (_method, forwardedPayload) => {
      const command = parseKeyringCommand(decodeChromeRuntimeCommand(forwardedPayload.command))
      calls.push(command.payload)
      return createKeyringCommandSuccess(
        command.commandId,
        preparedValue('signing-command:near:vault')
      )
    }
  })
  await client.prepare(keyDomainId, {
    ...payload,
    accountIndex: 2,
    transaction: { ...transaction, accountIndex: 2 }
  })
  expect(calls[0].accountIndex).toBe(0)
  expect(calls[0].transaction.accountIndex).toBe(0)
  await client.destroy()
})

test('refuses an ML-DSA primary when the access key was not read', async () => {
  const client = new NearMultichainSigningClient({
    credentials: { getCredentialBinding: async () => binding },
    resolveSigner: async () => ({
      resolved: {
        scheme: 'ml-dsa-65',
        signer: { kind: 'account' },
        publicKey: syntheticMlDsaPublicKey()
      },
      walletKind: 'software'
    })
  })
  await expect(client.prepare(keyDomainId, payload)).rejects.toThrow(
    /ML-DSA access key check is unavailable/
  )
  await client.destroy()
})

test('sends an attached ed25519 key at index 0 and skips the ledger', async () => {
  const vault = new Uint8Array([9, 8, 7])
  let ledgerReads = 0
  let accessReads = 0
  const calls = []
  const client = new NearMultichainSigningClient({
    credentials: { getCredentialBinding: async () => binding },
    now: () => 1_000,
    createCommandId: () => 'keyring-command:test:attached',
    device: {
      resolveAccount: async () => {
        ledgerReads += 1
        return null
      }
    },
    resolveSigner: async () => ({
      resolved: {
        scheme: 'ed25519',
        signer: { kind: 'attached-key', attachmentId: 'attachment-1', origin: 'generated' },
        publicKey
      },
      walletKind: 'software',
      accountId: 'account:attached',
      credentialGenerationId: binding.credentialGenerationId
    }),
    loadAttachedKey: async request => ({
      version: 1,
      slotId: 'slot',
      keyDomainId: request.keyDomainId,
      accountId: request.accountId,
      attachmentId: request.attachmentId,
      credentialGenerationId: binding.credentialGenerationId,
      scheme: 'ed25519',
      origin: 'generated',
      publicKey,
      authenticatedVault: vault
    }),
    readUnlockPassword: async () => 'attached-password',
    readAccessKey: async () => {
      accessReads += 1
      return { publicKey, permission: { kind: 'full-access' } }
    },
    forward: async (_method, forwardedPayload) => {
      const command = parseKeyringCommand(decodeChromeRuntimeCommand(forwardedPayload.command))
      calls.push(command.payload)
      return createKeyringCommandSuccess(
        command.commandId,
        preparedValue('signing-command:near:attached')
      )
    }
  })
  expect(
    nearSigningAccountIndex(
      { kind: 'attached-key', attachmentId: 'attachment-1', origin: 'imported' },
      4,
      'software'
    )
  ).toBe(0)
  await client.prepare(keyDomainId, {
    ...payload,
    accountIndex: 2,
    transaction: { ...transaction, accountIndex: 2 }
  })
  expect(ledgerReads).toBe(0)
  expect(accessReads).toBe(0)
  expect(calls[0].accountIndex).toBe(0)
  expect(calls[0].transaction.accountIndex).toBe(0)
  expect(calls[0].attachedKey.attachmentId).toBe('attachment-1')
  expect(Array.from(calls[0].attachedKey.authenticatedVault)).toEqual([9, 8, 7])
  expect(Object.hasOwn(calls[0], 'scheme')).toBe(false)
  await client.destroy()
})

test('signs an attached key from the unlocked session when the stored signer has no generation', async () => {
  const vault = new Uint8Array([4, 5, 6])
  const calls = []
  let loadedGeneration
  const client = new NearMultichainSigningClient({
    credentials: {
      getCredentialBinding: async () => binding,
      getProvisioningPassword: async () => 'session-password'
    },
    now: () => 1_000,
    createCommandId: () => 'keyring-command:test:attached-session',
    device: {
      resolveAccount: async () => null
    },
    resolveSigner: async () => ({
      resolved: {
        scheme: 'ed25519',
        signer: { kind: 'attached-key', attachmentId: 'attachment-b', origin: 'generated' },
        publicKey
      },
      walletKind: 'software',
      accountId: 'account:attached',
      credentialRef: 'credential:near-wallet'
    }),
    loadAttachedKey: async request => {
      loadedGeneration = request.credentialGenerationId
      return {
        version: 1,
        slotId: 'slot',
        keyDomainId: request.keyDomainId,
        accountId: request.accountId,
        attachmentId: request.attachmentId,
        credentialGenerationId: request.credentialGenerationId,
        scheme: 'ed25519',
        origin: 'generated',
        publicKey,
        authenticatedVault: vault
      }
    },
    forward: async (_method, forwardedPayload) => {
      const command = parseKeyringCommand(decodeChromeRuntimeCommand(forwardedPayload.command))
      calls.push(command.payload)
      return createKeyringCommandSuccess(
        command.commandId,
        preparedValue('signing-command:near:attached-session')
      )
    }
  })
  await client.prepare(keyDomainId, payload)
  expect(loadedGeneration).toBe(binding.credentialGenerationId)
  expect(calls[0].attachedKey.attachmentId).toBe('attachment-b')
  expect(calls[0].attachedKey.password).toBe('session-password')
  expect(Array.from(calls[0].attachedKey.authenticatedVault)).toEqual([4, 5, 6])
  await client.destroy()
})

const delegateAction = {
  chainId,
  accountIndex: 0,
  signerId: signer,
  receiverId: 'alice.near',
  nonce: '1',
  maxBlockHeight: '2000',
  actions: [{ type: 'transfer', depositYocto: '1' }]
}
const delegatePayload = {
  kind: 'near-delegate-action',
  chainId,
  accountIndex: 0,
  delegateAction
}

function preparedDelegateValue(commandId) {
  return {
    commandId,
    chainId,
    operation: 'transaction',
    summary: {
      schema: 'near.delegate-action.v1',
      chainId,
      operation: 'transaction',
      review: { level: 'standard', issues: [] },
      fields: {
        signerId: signer,
        publicKey,
        items: [
          {
            receiverId: 'alice.near',
            nonce: '1',
            maxBlockHeight: '2000',
            signingHash: `0x${'1'.repeat(64)}`,
            totalDepositYocto: '1',
            actions: [{ kind: 'transfer', depositYocto: '1' }]
          }
        ]
      }
    },
    payloadFingerprint: { algorithm: 'sha256', digestHex: '1'.repeat(64) },
    execution: { kind: 'internal' },
    expiresAt: 1_800_000_000_000
  }
}

test('prepares and confirms a NEAR delegate action without a transaction hash', async () => {
  const calls = []
  const client = new NearMultichainSigningClient({
    credentials: {
      getCredentialBinding: async requested => (calls.push(['binding', requested]), binding)
    },
    device: {
      resolveAccount: async () => null,
      requestSignature: async () => {
        throw new Error('Software delegate signing must not prompt a device')
      }
    },
    now: () => 1_000,
    createCommandId: () => 'keyring-command:test:delegate',
    forward: async (_method, forwardedPayload) => {
      const command = parseKeyringCommand(decodeChromeRuntimeCommand(forwardedPayload.command))
      calls.push([command.operation, command.payload])
      if (command.operation === 'signing.prepare') {
        return createKeyringCommandSuccess(
          command.commandId,
          preparedDelegateValue('signing-command:near:delegate')
        )
      }
      return createKeyringCommandSuccess(command.commandId, {
        kind: 'signed-payload',
        payload: { encoding: 'base64', value: 'AQ==' }
      })
    }
  })
  const prepared = await client.prepare(keyDomainId, delegatePayload)
  expect(prepared.summary.schema).toBe('near.delegate-action.v1')
  await expect(
    client.confirm(keyDomainId, parseSigningCommandId('signing-command:near:delegate'))
  ).resolves.toEqual({
    kind: 'signed-payload',
    payload: { encoding: 'base64', value: 'AQ==' }
  })
  expect(calls[1][1]).toMatchObject({ kind: 'near-delegate-action' })
  await client.destroy()
})

test('prepares a hardware NEAR delegate action through the device signer', async () => {
  const requests = []
  const client = new NearMultichainSigningClient({
    credentials: { getCredentialBinding: async () => binding },
    device: {
      resolveAccount: async () => ({
        mode: 'main',
        bindingId: 'ledger',
        path: "44'/397'/0'/0'/0'",
        publicKey,
        address: signer
      }),
      requestSignature: async request => {
        requests.push(request)
        throw new Error('prepare must not prompt the device')
      }
    },
    resolveSigner: async () => ({
      resolved: {
        scheme: 'ed25519',
        signer: { kind: 'hardware', vendor: 'ledger', derivationPath: "44'/397'/0'/0'/0'" },
        publicKey
      },
      walletKind: 'hardware'
    })
  })
  const prepared = await client.prepare(keyDomainId, delegatePayload)
  expect(prepared.summary.schema).toBe('near.delegate-action.v1')
  expect(prepared.execution.kind).toBe('external')
  expect(prepared.summary.fields.items).toHaveLength(1)
  expect(requests).toEqual([])
  await client.destroy()
})

test('the near signing client does not dynamically import inside the service worker', () => {
  const source = readFileSync(
    fileURLToPath(
      new URL(
        '../../../../src/infrastructure/keyring/multichain/near-signing-client.ts',
        import.meta.url
      )
    ),
    'utf8'
  )
  expect(source).not.toMatch(/\bimport\s*\(/)
})

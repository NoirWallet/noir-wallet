import assert from 'node:assert/strict'
import { it } from 'node:test'
import { ed25519 } from '@noble/curves/ed25519'
import { VersionedTransaction } from '@solana/web3.js'
import { transactions, utils } from 'near-api-js'
import { SCHEMA } from 'near-api-js/lib/transaction.js'
import { buildNearDeviceCheckPayloads } from '../../../src/infrastructure/keyring/multichain/near-signing-payload.ts'
import { bindHardwareAdapters } from '../../../src/background/hardware/registry.ts'
import { bindNativeDevice } from '../../../src/background/chains/native/native-signing.ts'
import { testDevice } from './test-device.mjs'
import { SecureStorage } from '../../../src/infrastructure/keyring/secure-storage.ts'
import {
  readHardwareCredentialEnvelope,
  rewrapHardwareCredentialEnvelope
} from '../../../src/infrastructure/keyring/migration/hardware-credential-password-change.ts'
import { parseChainId } from '../../../src/core/chains/registry/index.ts'
import { buildSolanaNativeTransfer } from '../../../src/infrastructure/chains/solana/solana-transaction-builder.ts'
import { encodeSolanaBase58 } from '../../../src/infrastructure/chains/solana/solana-rpc-codecs.ts'
import { SolanaMultichainSigningClient } from '../../../src/infrastructure/keyring/multichain/solana-signing-client.ts'
import { NearMultichainSigningClient } from '../../../src/infrastructure/keyring/multichain/near-signing-client.ts'

const credentials = {
  getCredentialBinding: async () => {
    throw new Error('software signer must not run')
  }
}
const keyDomainId = 'key-domain:device:test'
const accountId = 'account:device:test'
const privateKey = new Uint8Array(32).fill(7)
const publicKey = ed25519.getPublicKey(privateKey)

it('limits the offline NEAR device check to a zero self-transfer without a valid block and a fresh NEP-413 challenge', async () => {
  const address = Buffer.from(publicKey).toString('hex')
  const build = () =>
    buildNearDeviceCheckPayloads(
      parseChainId('near:mainnet').id,
      2,
      `ed25519:${utils.serialize.base_encode(publicKey)}`,
      address
    )
  const [transfer, challenge] = await build()
  const decoded = transactions.Transaction.decode(Buffer.from(transfer.payloadBase64, 'base64'))
  assert.equal(decoded.signerId, address)
  assert.equal(decoded.receiverId, address)
  assert.equal(decoded.actions.length, 1)
  assert.equal(decoded.actions[0].transfer.deposit.toString(), '0')
  assert.deepEqual(Buffer.from(decoded.blockHash), Buffer.alloc(32))
  const message = Buffer.from(challenge.payloadBase64, 'base64')
  assert.equal(message.readUInt32LE(), 0x8000019d)
  assert.ok(message.includes('noir-wallet.invalid'))
  assert.notEqual(challenge.payloadBase64, (await build())[1].payloadBase64)
})

function registeredDevice(family, adapter) {
  const resolve = bindHardwareAdapters({ [testDevice.vendor]: { [family]: adapter } })
  return bindNativeDevice(
    family,
    vendor => resolve(vendor)?.[family],
    async () => ({
      manifest: { activeAccount: { keyDomainId, accountId } },
      keyDomains: [{ id: keyDomainId, source: { kind: 'hardware', ...testDevice } }]
    })
  )
}

it('signs the exact Solana transfer bytes and discards a late device response after cancellation', async () => {
  const chainId = parseChainId('solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1').id
  const address = encodeSolanaBase58(publicKey)
  const transfer = buildSolanaNativeTransfer({
    chainId,
    sender: address,
    recipient: encodeSolanaBase58(new Uint8Array(32).fill(9)),
    recentBlockhash: encodeSolanaBase58(new Uint8Array(32).fill(8)),
    lamports: '1000'
  })
  const account = {
    protocol: 'test-v1',
    accountId,
    path: "m/44'/501'/4'",
    publicKey: address,
    address
  }
  const source = await SecureStorage.encrypt(
    JSON.stringify({ ...testDevice, schemaVersion: 2, accountExport: account }),
    'initial-test-password'
  )
  const { targetEnvelope } = await rewrapHardwareCredentialEnvelope(
    source,
    'initial-test-password',
    'changed-test-password'
  )
  await assert.rejects(
    readHardwareCredentialEnvelope(targetEnvelope, 'initial-test-password'),
    /password is invalid/
  )
  const invalid = await SecureStorage.encrypt(
    JSON.stringify({
      ...testDevice,
      schemaVersion: 2,
      accountExport: { ...account, publicKey: '' }
    }),
    'changed-test-password'
  )
  await assert.rejects(
    readHardwareCredentialEnvelope(invalid, 'changed-test-password'),
    /Invalid hardware credential payload/
  )
  let signingRequest
  let onRequest
  const client = new SolanaMultichainSigningClient({
    credentials,
    device: registeredDevice('solana', {
      resolveAccount: async () =>
        (await readHardwareCredentialEnvelope(targetEnvelope, 'changed-test-password'))
          .accountExport,
      requestSignature: async (request, binding, authenticated) => {
        assert.equal(authenticated.path, account.path)
        signingRequest = request
        await binding.validate()
        await onRequest?.(binding)
        const transaction = VersionedTransaction.deserialize(
          Buffer.from(request.transactionBase64, 'base64')
        )
        const signature = ed25519.sign(transaction.message.serialize(), privateKey)
        transaction.signatures[0] = signature
        return {
          kind: 'solana-transaction',
          publicKey: address,
          signature: encodeSolanaBase58(signature),
          signedTransactionBase64: Buffer.from(transaction.serialize()).toString('base64')
        }
      }
    })
  })
  const payload = {
    kind: 'solana-transaction',
    chainId,
    accountIndex: 4,
    transaction: transfer.transactionBase64
  }
  const prepared = await client.prepare(keyDomainId, payload)
  assert.equal(prepared.execution.kind, 'external')
  assert.equal(prepared.summary.schema, 'solana.transaction.v1')
  const signed = await client.confirm(keyDomainId, prepared.commandId)
  assert.equal('path' in signingRequest, false)
  assert.equal(signed.kind, 'signed-payload')
  assert.equal(
    signed.transactionId,
    encodeSolanaBase58(
      VersionedTransaction.deserialize(Buffer.from(signed.payload.value, 'base64')).signatures[0]
    )
  )
  const cancelled = await client.prepare(keyDomainId, payload)
  onRequest = async binding => {
    await client.cancel(keyDomainId, cancelled.commandId)
    assert.equal(binding.signal.aborted, true)
  }
  await assert.rejects(client.confirm(keyDomainId, cancelled.commandId), { name: 'AbortError' })
  await assert.rejects(
    client.confirm(keyDomainId, cancelled.commandId, undefined, undefined, cancelled.execution, {
      accountId,
      prepared: cancelled,
      payload
    }),
    /already consumed/
  )
  await client.destroy()
})

it('binds NEAR transaction and NEP-413 signatures to the registered public key', async () => {
  const chainId = parseChainId('near:mainnet').id
  const nearKey = `ed25519:${utils.serialize.base_encode(publicKey)}`
  const address = Buffer.from(publicKey).toString('hex')
  const account = { accountId, path: "m/44'/397'/0'/0'/1'", publicKey: nearKey, address }
  const requests = []
  const bindings = []
  const client = new NearMultichainSigningClient({
    credentials,
    device: registeredDevice('near', {
      resolveAccount: async () => account,
      requestSignature: async (request, binding) => {
        await binding.validate()
        requests.push(request)
        bindings.push(binding)
        const payload = Buffer.from(request.payloadBase64, 'base64')
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', payload))
        return {
          kind: request.kind,
          publicKey: nearKey,
          signatureBase64: Buffer.from(ed25519.sign(digest, privateKey)).toString('base64')
        }
      }
    })
  })
  const transaction = {
    chainId,
    accountIndex: 0,
    signerId: address,
    receiverId: 'recipient.near',
    nonce: '1',
    blockHash: utils.serialize.base_encode(new Uint8Array(32).fill(8)),
    actions: [{ type: 'transfer', depositYocto: '1000' }]
  }
  const preparedTx = await client.prepare(keyDomainId, {
    kind: 'near-transaction',
    chainId,
    accountIndex: 0,
    transaction
  })
  assert.equal(preparedTx.execution.kind, 'external')
  const signedTx = await client.confirm(keyDomainId, preparedTx.commandId)
  assert.equal(signedTx.kind, 'signed-payload')
  assert.ok(signedTx.payload.value.length > 0)
  const preparedMessage = await client.prepare(keyDomainId, {
    kind: 'near-nep413-message',
    chainId,
    accountIndex: 0,
    request: {
      chainId,
      accountIndex: 0,
      accountId: address,
      message: 'Sign in',
      recipient: 'example.near',
      nonce: Buffer.alloc(32, 3).toString('base64'),
      callbackUrl: null,
      state: null
    }
  })
  const signedMessage = await client.confirm(keyDomainId, preparedMessage.commandId)
  assert.equal(signedMessage.kind, 'signature')
  assert.equal(signedMessage.address, address)
  assert.deepEqual(
    Buffer.from(requests[1].payloadBase64, 'base64').subarray(0, 4),
    Buffer.from([0x9d, 1, 0, 0x80])
  )
  const byteNonce = Array.from({ length: 32 }, (_, index) => index)
  const preparedByteNonce = await client.prepare(keyDomainId, {
    kind: 'near-nep413-message',
    chainId,
    accountIndex: 0,
    request: {
      chainId,
      accountIndex: 0,
      accountId: address,
      message: 'Sign in',
      recipient: 'intents.near',
      nonce: byteNonce,
      callbackUrl: null,
      state: null
    }
  })
  const signedByteNonce = await client.confirm(keyDomainId, preparedByteNonce.commandId)
  assert.equal(signedByteNonce.kind, 'signature')
  assert.equal(signedByteNonce.address, address)
  assert.equal(
    preparedByteNonce.summary.fields.nonceBase64,
    Buffer.from(byteNonce).toString('base64')
  )
  assert.deepEqual(
    Buffer.from(requests[2].payloadBase64, 'base64').subarray(0, 4),
    Buffer.from([0x9d, 1, 0, 0x80])
  )
  assert.ok(bindings.every(binding => binding.purpose === undefined))
  const preparedSession = await client.prepare(keyDomainId, {
    kind: 'near-nep413-message',
    chainId,
    accountIndex: 0,
    request: {
      chainId,
      accountIndex: 0,
      accountId: address,
      message: 'Authorize NEAR Confidential',
      recipient: 'intents.near',
      nonce: Buffer.alloc(32, 4).toString('base64'),
      callbackUrl: null,
      state: null
    }
  })
  const signedSession = await client.confirm(
    keyDomainId,
    preparedSession.commandId,
    undefined,
    undefined,
    undefined,
    undefined,
    'confidential-session'
  )
  assert.equal(signedSession.kind, 'signature')
  assert.equal(bindings.at(-1).purpose, 'confidential-session')
  assert.equal(requests.at(-1).kind, 'near-nep413-message')
  const preparedPurposeTx = await client.prepare(keyDomainId, {
    kind: 'near-transaction',
    chainId,
    accountIndex: 0,
    transaction
  })
  await client.confirm(
    keyDomainId,
    preparedPurposeTx.commandId,
    undefined,
    undefined,
    undefined,
    undefined,
    'confidential-session'
  )
  assert.equal(bindings.at(-1).purpose, undefined)
  assert.equal(requests.at(-1).kind, 'near-transaction')
  const preparedDelegate = await client.prepare(keyDomainId, {
    kind: 'near-delegate-action',
    chainId,
    accountIndex: 0,
    delegateAction: {
      chainId,
      accountIndex: 0,
      signerId: address,
      receiverId: 'recipient.near',
      nonce: '1',
      maxBlockHeight: '2000',
      actions: [{ type: 'transfer', depositYocto: '1000' }]
    }
  })
  assert.equal(preparedDelegate.summary.schema, 'near.delegate-action.v1')
  assert.equal(preparedDelegate.summary.fields.items.length, 1)
  const signedDelegate = await client.confirm(keyDomainId, preparedDelegate.commandId)
  assert.equal(signedDelegate.kind, 'signed-payload')
  assert.equal('transactionId' in signedDelegate, false)
  assert.equal(requests.at(-1).kind, 'near-delegate-action')
  assert.deepEqual(
    Buffer.from(requests.at(-1).payloadBase64, 'base64').subarray(0, 4),
    Buffer.from([0x6e, 1, 0, 0x40])
  )
  const decodedDelegate = utils.serialize.deserialize(
    SCHEMA.SignedDelegate,
    Buffer.from(signedDelegate.payload.value, 'base64')
  )
  assert.equal(decodedDelegate.delegateAction.senderId, address)
  assert.equal(decodedDelegate.delegateAction.receiverId, 'recipient.near')
  const badClient = new NearMultichainSigningClient({
    credentials,
    device: registeredDevice('near', {
      resolveAccount: async () => account,
      requestSignature: async request => ({
        kind: request.kind,
        publicKey: nearKey,
        signatureBase64: Buffer.alloc(64, 1).toString('base64')
      })
    })
  })
  const rejectedDelegate = await badClient.prepare(keyDomainId, {
    kind: 'near-delegate-action',
    chainId,
    accountIndex: 0,
    delegateAction: {
      chainId,
      accountIndex: 0,
      signerId: address,
      receiverId: 'recipient.near',
      nonce: '2',
      maxBlockHeight: '2000',
      actions: [{ type: 'transfer', depositYocto: '1000' }]
    }
  })
  await assert.rejects(
    badClient.confirm(keyDomainId, rejectedDelegate.commandId),
    /signature is invalid/
  )
  await badClient.destroy()
  await client.destroy()
})

it('gives a NEAR hardware command a five-minute window and refreshes it at confirm', async () => {
  const chainId = parseChainId('near:mainnet').id
  const nearKey = `ed25519:${utils.serialize.base_encode(publicKey)}`
  const address = Buffer.from(publicKey).toString('hex')
  const account = {
    accountId,
    path: "m/44'/397'/0'/0'/0'",
    publicKey: nearKey,
    address
  }
  const payload = {
    kind: 'near-transaction',
    chainId,
    accountIndex: 0,
    transaction: {
      chainId,
      accountIndex: 0,
      signerId: address,
      receiverId: 'recipient.near',
      nonce: '1',
      blockHash: utils.serialize.base_encode(new Uint8Array(32).fill(8)),
      actions: [{ type: 'transfer', depositYocto: '1000' }]
    }
  }
  let current = 1_000
  let seenExpiry
  const client = new NearMultichainSigningClient({
    credentials,
    now: () => current,
    device: {
      resolveAccount: async () => account,
      requestSignature: async (request, binding) => {
        seenExpiry = binding.expiresAt
        await binding.validate()
        const digest = new Uint8Array(
          await crypto.subtle.digest('SHA-256', Buffer.from(request.payloadBase64, 'base64'))
        )
        return {
          kind: request.kind,
          publicKey: nearKey,
          signatureBase64: Buffer.from(ed25519.sign(digest, privateKey)).toString('base64')
        }
      }
    }
  })
  const prepared = await client.prepare(keyDomainId, payload)
  assert.equal(prepared.expiresAt, current + 5 * 60_000)
  current = prepared.expiresAt - 1
  const refreshed = client.refreshExpiry(keyDomainId, prepared.commandId, current + 60_000)
  assert.equal(refreshed, current + 60_000)
  const signed = await client.confirm(keyDomainId, prepared.commandId)
  assert.equal(signed.kind, 'signed-payload')
  assert.equal(seenExpiry, current + 60_000)
  const expired = await client.prepare(keyDomainId, {
    ...payload,
    transaction: { ...payload.transaction, nonce: '2' }
  })
  current = expired.expiresAt
  assert.throws(() => client.refreshExpiry(keyDomainId, expired.commandId), /expired/)
  await client.destroy()
})

it('resumes the original Solana device request once with its original expiry and account', async () => {
  const chainId = parseChainId('solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1').id
  const address = encodeSolanaBase58(publicKey)
  const transaction = buildSolanaNativeTransfer({
    chainId,
    sender: address,
    recipient: encodeSolanaBase58(new Uint8Array(32).fill(9)),
    recentBlockhash: encodeSolanaBase58(new Uint8Array(32).fill(8)),
    lamports: '1000'
  }).transactionBase64
  const payload = { kind: 'solana-transaction', chainId, accountIndex: 0, transaction }
  const account = { accountId, path: "m/44'/501'/0'", publicKey: address, address }
  let current = 1_000
  let release
  const wait = new Promise(resolve => {
    release = resolve
  })
  let seenExpiry
  const device = {
    resolveAccount: async () => account,
    requestSignature: async (request, binding) => {
      seenExpiry = binding.expiresAt
      await wait
      const signed = VersionedTransaction.deserialize(
        Buffer.from(request.transactionBase64, 'base64')
      )
      const signature = ed25519.sign(signed.message.serialize(), privateKey)
      signed.signatures[0] = signature
      return {
        kind: request.kind,
        publicKey: address,
        signature: encodeSolanaBase58(signature),
        signedTransactionBase64: Buffer.from(signed.serialize()).toString('base64')
      }
    }
  }
  const original = new SolanaMultichainSigningClient({
    credentials,
    device,
    now: () => current
  })
  const prepared = await original.prepare(keyDomainId, payload)
  await original.destroy()
  const resumed = new SolanaMultichainSigningClient({
    credentials,
    device,
    now: () => current
  })
  const recovery = { accountId, payload, prepared }
  const first = resumed.confirm(
    keyDomainId,
    prepared.commandId,
    undefined,
    undefined,
    prepared.execution,
    recovery
  )
  await assert.rejects(
    resumed.confirm(
      keyDomainId,
      prepared.commandId,
      undefined,
      undefined,
      prepared.execution,
      recovery
    ),
    /already confirming/
  )
  release()
  assert.equal((await first).kind, 'signed-payload')
  assert.equal(seenExpiry, prepared.expiresAt)
  const changedAccount = new SolanaMultichainSigningClient({
    credentials,
    device: {
      ...device,
      resolveAccount: async () => ({ ...account, accountId: 'account:other' })
    },
    now: () => current
  })
  await assert.rejects(
    changedAccount.confirm(
      keyDomainId,
      prepared.commandId,
      undefined,
      undefined,
      prepared.execution,
      recovery
    ),
    /recovery binding/
  )
  await assert.rejects(
    resumed.confirm(keyDomainId, prepared.commandId, undefined, undefined, prepared.execution, {
      ...recovery,
      payload: { ...payload, transaction: transaction.slice(0, -4) + 'AAAA' }
    }),
    /recovery binding|base64|transaction/
  )
  current = prepared.expiresAt
  await assert.rejects(
    resumed.confirm(
      keyDomainId,
      prepared.commandId,
      undefined,
      undefined,
      prepared.execution,
      recovery
    ),
    /expired/
  )
  await Promise.all([resumed.destroy(), changedAccount.destroy()])
})

it('rebuilds the private NEAR Borsh payload and rejects a public identity on resume', async () => {
  const chainId = parseChainId('near:mainnet').id
  const nearKey = `ed25519:${utils.serialize.base_encode(publicKey)}`
  const address = Buffer.from(publicKey).toString('hex')
  const account = {
    accountId,
    path: "m/44'/397'/1000000'/0'/0'",
    publicKey: nearKey,
    address,
    mode: 'private'
  }
  const payload = {
    kind: 'pea-near-transaction',
    chainId,
    accountIndex: 0,
    transaction: {
      chainId,
      accountIndex: 0,
      signerId: address,
      receiverId: 'recipient.near',
      nonce: '1',
      blockHash: utils.serialize.base_encode(new Uint8Array(32).fill(8)),
      actions: [{ type: 'transfer', depositYocto: '1000' }]
    }
  }
  let current = 2_000
  let seenExpiry
  const device = registeredDevice('near', {
    resolveAccount: async (_domain, _chain, _index, _snapshot, mode) =>
      mode === 'private' ? account : { ...account, mode: 'main', address: 'main.near' },
    requestSignature: async (request, binding) => {
      seenExpiry = binding.expiresAt
      await binding.validate()
      const digest = new Uint8Array(
        await crypto.subtle.digest('SHA-256', Buffer.from(request.payloadBase64, 'base64'))
      )
      return {
        kind: request.kind,
        publicKey: nearKey,
        signatureBase64: Buffer.from(ed25519.sign(digest, privateKey)).toString('base64')
      }
    }
  })
  const original = new NearMultichainSigningClient({
    credentials,
    device,
    now: () => current
  })
  assert.equal((await original.deriveNearPea(keyDomainId, 0)).address, address)
  await assert.rejects(
    original.prepare(keyDomainId, {
      ...payload,
      transaction: { ...payload.transaction, signerId: 'main.near' }
    })
  )
  const message = await original.prepare(keyDomainId, {
    kind: 'pea-near-message',
    chainId,
    accountIndex: 0,
    request: {
      chainId,
      accountIndex: 0,
      accountId: address,
      message: 'Status',
      recipient: 'intents.near',
      nonce: Buffer.alloc(32, 5).toString('base64'),
      callbackUrl: null,
      state: null
    }
  })
  const signed = await original.confirm(keyDomainId, message.commandId)
  assert.equal(signed.kind, 'signature')
  assert.equal(signed.address, address)
  const prepared = await original.prepare(keyDomainId, payload)
  await original.destroy()
  const resumed = new NearMultichainSigningClient({
    credentials,
    device,
    now: () => current
  })
  const recovery = { accountId, payload, prepared }
  assert.equal(
    (
      await resumed.confirm(
        keyDomainId,
        prepared.commandId,
        undefined,
        undefined,
        prepared.execution,
        recovery
      )
    ).kind,
    'signed-payload'
  )
  assert.equal(seenExpiry, prepared.expiresAt)
  await assert.rejects(
    resumed.confirm(keyDomainId, prepared.commandId, undefined, undefined, prepared.execution, {
      ...recovery,
      payload: { ...payload, transaction: { ...payload.transaction, nonce: '2' } }
    }),
    /recovery binding/
  )
  const changedAccount = new NearMultichainSigningClient({
    credentials,
    device: {
      ...device,
      resolveAccount: async () => ({ ...account, accountId: 'account:other' })
    },
    now: () => current
  })
  await assert.rejects(
    changedAccount.confirm(
      keyDomainId,
      prepared.commandId,
      undefined,
      undefined,
      prepared.execution,
      recovery
    ),
    /account changed/
  )
  current = prepared.expiresAt
  await assert.rejects(
    resumed.confirm(
      keyDomainId,
      prepared.commandId,
      undefined,
      undefined,
      prepared.execution,
      recovery
    ),
    /expired/
  )
  await Promise.all([resumed.destroy(), changedAccount.destroy()])
})

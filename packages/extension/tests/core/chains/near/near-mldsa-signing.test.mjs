import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { expect } from '@playwright/test'
import * as utils from 'near-api-js/lib/utils/index.js'
import { SCHEMA, encodeDelegateAction } from 'near-api-js/lib/transaction.js'
import {
  assembleNearSignedDelegateAction,
  buildNearDelegateActionPayload
} from '../../../../src/infrastructure/keyring/multichain/near-signing-payload.ts'

import init, {
  WalletEngine
} from '../../../../src/infrastructure/generated/wasm/multichain/wallet_wasm.js'
import { MultichainWorkerRuntime } from '../../../../src/infrastructure/keyring/multichain/worker-runtime.ts'

const CHAIN_ID = 'near:testnet'
const PASSWORD = 'near-mldsa-signing-test'
const BINDING = Object.freeze({
  kind: 'credential',
  keyDomainId: 'key-domain:near-mldsa',
  credentialGenerationId: 'credential-generation:near-mldsa',
  globalUnlockEpoch: 'global-unlock:near-mldsa'
})

let commandSequence = 0

function command(operation, payload) {
  commandSequence += 1
  return {
    protocolVersion: 2,
    commandId: `keyring-command:near-mldsa:${commandSequence}`,
    engine: 'multichain',
    operation,
    binding: BINDING,
    deadlineAt: Date.now() + 120_000,
    payload
  }
}

function requireValue(result, label) {
  if (!result.ok) throw new Error(`${label} failed: ${result.error?.code ?? 'unknown'}`)
  return result.value
}

function blockHash() {
  return utils.serialize.base_encode(new Uint8Array(32).fill(1))
}

function messageNonce() {
  return Array.from({ length: 32 }, (_value, index) => index + 1)
}

test(
  'signs an ML-DSA transaction and message and still signs ed25519',
  { timeout: 180_000 },
  async () => {
    const wasmBytes = await readFile(
      fileURLToPath(
        new URL(
          '../../../../src/infrastructure/generated/wasm/multichain/wallet_wasm_bg.wasm',
          import.meta.url
        )
      )
    )
    await init({ module_or_path: wasmBytes })
    const runtime = new MultichainWorkerRuntime(new WalletEngine(), {
      abiVersion: 'test',
      sourceCommit: 'test',
      capabilities: []
    })
    try {
      const created = requireValue(
        await runtime.execute(command('credential.create', { wordCount: 12, password: PASSWORD })),
        'create'
      )
      const vault = created.vault
      requireValue(
        await runtime.execute(command('credential.unlock', { vault, password: PASSWORD })),
        'unlock'
      )

      const hash = blockHash()
      const ed25519Prepared = requireValue(
        await runtime.execute(
          command('signing.prepare', {
            kind: 'near-transaction',
            chainId: CHAIN_ID,
            accountIndex: 0,
            transaction: {
              chainId: CHAIN_ID,
              accountIndex: 0,
              signerId: 'alice.near',
              receiverId: 'alice.near',
              nonce: '1',
              blockHash: hash,
              actions: [{ type: 'transfer', depositYocto: '1' }]
            }
          })
        ),
        'ed25519 prepare'
      )
      expect(ed25519Prepared.summary.fields.publicKey.startsWith('ed25519:')).toBe(true)
      const ed25519Signed = requireValue(
        await runtime.execute(
          command('signing.confirm', { signingCommandId: ed25519Prepared.commandId })
        ),
        'ed25519 confirm'
      )
      const ed25519Bytes = Buffer.from(ed25519Signed.payload.value, 'base64')
      expect(ed25519Bytes[ed25519Bytes.length - 65]).toBe(0)
      expect(ed25519Bytes.length > 65).toBe(true)

      const derived = requireValue(
        await runtime.execute(
          command('account.derive-public', {
            family: 'near-ml-dsa-65',
            chainId: CHAIN_ID,
            accountIndex: 0
          })
        ),
        'derive'
      )
      const publicKey = derived.publicKey
      expect(typeof publicKey === 'string' && publicKey.startsWith('ml-dsa-65:')).toBe(true)
      expect(publicKey === ed25519Prepared.summary.fields.publicKey).toBe(false)

      const mlTransaction = requireValue(
        await runtime.execute(
          command('signing.prepare', {
            kind: 'near-transaction',
            chainId: CHAIN_ID,
            accountIndex: 0,
            scheme: 'ml-dsa-65',
            signingPublicKey: publicKey,
            transaction: {
              chainId: CHAIN_ID,
              accountIndex: 0,
              signerId: 'alice.near',
              receiverId: 'alice.near',
              nonce: '1',
              blockHash: hash,
              actions: [{ type: 'transfer', depositYocto: '1' }]
            }
          })
        ),
        'ml-dsa transaction prepare'
      )
      expect(mlTransaction.summary.fields.publicKey === publicKey).toBe(true)
      const mlTransactionSigned = requireValue(
        await runtime.execute(
          command('signing.confirm', { signingCommandId: mlTransaction.commandId })
        ),
        'ml-dsa transaction confirm'
      )
      const mlTransactionBytes = Buffer.from(mlTransactionSigned.payload.value, 'base64')
      expect(mlTransactionBytes[mlTransactionBytes.length - 3309 - 1]).toBe(2)
      expect(mlTransactionBytes.length > 3309).toBe(true)

      const mlMessage = requireValue(
        await runtime.execute(
          command('signing.prepare', {
            kind: 'near-nep413-message',
            chainId: CHAIN_ID,
            accountIndex: 0,
            scheme: 'ml-dsa-65',
            signingPublicKey: publicKey,
            request: {
              chainId: CHAIN_ID,
              accountIndex: 0,
              accountId: 'alice.near',
              message: 'noir',
              recipient: 'alice.near',
              nonce: messageNonce(),
              callbackUrl: null,
              state: null
            }
          })
        ),
        'ml-dsa message prepare'
      )
      expect(mlMessage.summary.fields.publicKey === publicKey).toBe(true)
      const mlMessageSigned = requireValue(
        await runtime.execute(
          command('signing.confirm', { signingCommandId: mlMessage.commandId })
        ),
        'ml-dsa message confirm'
      )
      expect(mlMessageSigned.publicKey === publicKey).toBe(true)
      expect(Buffer.from(mlMessageSigned.signature.value, 'base64').length).toBe(3309)

      const ed25519Delegate = requireValue(
        await runtime.execute(
          command('signing.prepare', {
            kind: 'near-delegate-action',
            chainId: CHAIN_ID,
            accountIndex: 0,
            delegateAction: {
              chainId: CHAIN_ID,
              accountIndex: 0,
              signerId: 'alice.near',
              receiverId: 'alice.near',
              nonce: '1',
              maxBlockHeight: '2000',
              actions: [{ type: 'transfer', depositYocto: '1' }]
            }
          })
        ),
        'ed25519 delegate prepare'
      )
      expect(ed25519Delegate.summary.schema).toBe('near.delegate-action.v1')
      expect(ed25519Delegate.summary.fields.items).toHaveLength(1)
      const ed25519DelegateSigned = requireValue(
        await runtime.execute(
          command('signing.confirm', { signingCommandId: ed25519Delegate.commandId })
        ),
        'ed25519 delegate confirm'
      )
      const decoded = utils.serialize.deserialize(
        SCHEMA.SignedDelegate,
        Buffer.from(ed25519DelegateSigned.payload.value, 'base64')
      )
      expect(decoded.delegateAction.senderId).toBe('alice.near')
      expect(decoded.delegateAction.nonce.toString()).toBe('1')
      const hardwarePayload = await buildNearDelegateActionPayload(
        {
          kind: 'near-delegate-action',
          chainId: CHAIN_ID,
          accountIndex: 0,
          delegateAction: {
            chainId: CHAIN_ID,
            accountIndex: 0,
            signerId: 'alice.near',
            receiverId: 'alice.near',
            nonce: '1',
            maxBlockHeight: '2000',
            actions: [{ type: 'transfer', depositYocto: '1' }]
          }
        },
        ed25519Delegate.summary.fields.publicKey,
        'alice.near'
      )
      const wasmActionBytes = Buffer.from(encodeDelegateAction(decoded.delegateAction))
      expect(Buffer.from(hardwarePayload.payloadBase64, 'base64').equals(wasmActionBytes)).toBe(
        true
      )
      const assembled = await assembleNearSignedDelegateAction(
        hardwarePayload.payloadBase64,
        Buffer.alloc(64, 9).toString('base64')
      )
      const assembledDecoded = utils.serialize.deserialize(
        SCHEMA.SignedDelegate,
        Buffer.from(assembled, 'base64')
      )
      expect(
        Buffer.from(encodeDelegateAction(assembledDecoded.delegateAction)).equals(wasmActionBytes)
      ).toBe(true)

      const mlDelegate = requireValue(
        await runtime.execute(
          command('signing.prepare', {
            kind: 'near-delegate-action',
            chainId: CHAIN_ID,
            accountIndex: 0,
            scheme: 'ml-dsa-65',
            signingPublicKey: publicKey,
            delegateAction: {
              chainId: CHAIN_ID,
              accountIndex: 0,
              signerId: 'alice.near',
              receiverId: 'alice.near',
              nonce: '2',
              maxBlockHeight: '2000',
              actions: [{ type: 'transfer', depositYocto: '1' }]
            }
          })
        ),
        'ml-dsa delegate prepare'
      )
      expect(mlDelegate.summary.fields.publicKey === publicKey).toBe(true)
      const mlDelegateSigned = requireValue(
        await runtime.execute(
          command('signing.confirm', { signingCommandId: mlDelegate.commandId })
        ),
        'ml-dsa delegate confirm'
      )
      expect(Buffer.from(mlDelegateSigned.payload.value, 'base64').length > 3309).toBe(true)
    } finally {
      runtime.dispose()
    }
  }
)

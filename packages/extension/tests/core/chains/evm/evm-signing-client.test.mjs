import { test } from 'node:test'
import { expect } from '@playwright/test'

import {
  createKeyringCommandSuccess,
  parseKeyringCommand
} from '../../../../src/core/keyring/ports/index.ts'
import { parseKeyDomainId } from '../../../../src/core/keyring/domain/index.ts'
import { parseSigningCommandId } from '../../../../src/core/keyring/ports/index.ts'
import { decodeChromeRuntimeCommand } from '../../../../src/infrastructure/keyring/multichain/chrome-runtime-codec.ts'
import { EvmMultichainSigningClient } from '../../../../src/infrastructure/keyring/multichain/evm-signing-client.ts'

const chainId = 'eip155:1'
const keyDomainId = parseKeyDomainId('key-domain:evm-signing-test')
const binding = {
  kind: 'credential',
  keyDomainId,
  credentialGenerationId: 'credential-generation:1',
  globalUnlockEpoch: 'global-unlock:1'
}
const payload = {
  kind: 'evm-transaction',
  chainId,
  addressIndex: 0,
  transaction: {
    type: 'eip1559',
    chainId: '1',
    nonce: '7',
    maxFeePerGas: '5000000000',
    maxPriorityFeePerGas: '1000000000',
    gasLimit: '21000',
    to: '0x2222222222222222222222222222222222222222',
    value: '123',
    input: '0x',
    accessList: []
  }
}

function preparedValue(signingCommandId) {
  return {
    commandId: signingCommandId,
    chainId,
    operation: 'transaction',
    summary: {
      schema: 'evm.transaction.v1',
      chainId,
      operation: 'transaction',
      review: { level: 'standard', issues: [] },
      fields: {
        transactionType: 'eip1559',
        from: '0x1111111111111111111111111111111111111111',
        to: payload.transaction.to,
        nonce: '7',
        valueWei: '123',
        gasLimit: '21000',
        maximumFeeWei: '105000000000000',
        gasPriceWei: null,
        maxFeePerGasWei: '5000000000',
        maxPriorityFeePerGasWei: '1000000000',
        accessList: [],
        calldata: {
          encoding: 'hex',
          value: '0x',
          byteLength: 0,
          sha256: '0'.repeat(64)
        },
        methodSelector: null
      }
    },
    payloadFingerprint: { algorithm: 'sha256', digestHex: '1'.repeat(64) },
    execution: { kind: 'internal' },
    expiresAt: 1_800_000_000_000
  }
}

test('uses the attested credential binding for Background-only EVM prepare and confirm', async () => {
  const calls = []
  let signingCommandId
  const client = new EvmMultichainSigningClient({
    credentials: {
      getCredentialBinding: async requested => {
        calls.push(['binding', requested])
        return binding
      }
    },
    now: () => 1_000,
    createCommandId: (() => {
      let index = 0
      return () => `keyring-command:test:${++index}`
    })(),
    forward: async (method, forwardedPayload) => {
      expect(method).toBe('multichain.execute')
      const command = parseKeyringCommand(decodeChromeRuntimeCommand(forwardedPayload.command))
      calls.push([command.operation, command.binding, command.payload])
      if (command.operation === 'signing.prepare') {
        signingCommandId = 'signing-command:evm:1'
        return createKeyringCommandSuccess(command.commandId, preparedValue(signingCommandId))
      }
      if (command.operation === 'signing.confirm') {
        return createKeyringCommandSuccess(command.commandId, {
          kind: 'signed-payload',
          payload: { encoding: 'hex', value: '0x1234' },
          transactionId: `0x${'2'.repeat(64)}`
        })
      }
      throw new Error(`Unexpected operation: ${command.operation}`)
    }
  })

  const prepared = await client.prepare(keyDomainId, payload)
  expect(prepared).toMatchObject({
    commandId: signingCommandId,
    chainId,
    operation: 'transaction',
    execution: { kind: 'internal' },
    summary: { schema: 'evm.transaction.v1' }
  })
  const signed = await client.confirm(keyDomainId, parseSigningCommandId(signingCommandId))
  expect(signed).toEqual({
    kind: 'signed-payload',
    payload: { encoding: 'hex', value: '0x1234' },
    transactionId: `0x${'2'.repeat(64)}`
  })
  expect(calls).toEqual([
    ['binding', keyDomainId],
    ['signing.prepare', binding, payload],
    ['binding', keyDomainId],
    ['signing.confirm', binding, { signingCommandId: 'signing-command:evm:1' }]
  ])
  await client.destroy()
})

test('derives task PEAs only for the requested task scopes', async () => {
  // Public `public-abandon-12` task PEA vectors from the pinned multichain WASM package.
  const vectors = {
    'noir:task:v1:0:0': {
      address: '0x60d4E919c5e28c66C42B730F19D198ECC7b071d6',
      publicKey: '0x0306440ca2de2514e0c3b65d012a09f972ee9b0cd56c9f59f2a539c8540d5bda0d'
    },
    'noir:task:v1:0:1': {
      address: '0xe597F8581051088f79b915914Ed4D8BbAfbf7AFb',
      publicKey: '0x02394854e14e7d6fe49ff12e5c75890e67dc1546785f9d75a913b0a0581e7734d5'
    }
  }
  const taskPea = appId => ({
    ...vectors[appId],
    curve: 'secp256k1',
    derivationScheme: 'pea_v1',
    parent: { addressIndex: 0 },
    appId
  })
  const appIds = ['noir:task:v1:0:0', 'noir:task:v1:0:1']
  const forwarded = []
  let respond = requested => requested.map(taskPea)
  const client = new EvmMultichainSigningClient({
    credentials: { getCredentialBinding: async () => binding },
    now: () => 1_000,
    createCommandId: (() => {
      let index = 0
      return () => `keyring-command:task-pea:${++index}`
    })(),
    forward: async (_method, forwardedPayload) => {
      const command = parseKeyringCommand(decodeChromeRuntimeCommand(forwardedPayload.command))
      forwarded.push([command.operation, command.payload])
      return createKeyringCommandSuccess(command.commandId, respond(command.payload.appIds))
    }
  })

  await expect(client.deriveTaskPeas(keyDomainId, 0, appIds)).resolves.toEqual(appIds.map(taskPea))
  expect(forwarded).toEqual([
    ['account.derive-public', { family: 'task-pea', addressIndex: 0, appIds }]
  ])

  respond = requested => requested.slice(1).map(taskPea)
  await expect(client.deriveTaskPeas(keyDomainId, 0, appIds)).rejects.toMatchObject({
    code: 'INVALID_RESPONSE'
  })
  respond = requested => [...requested].reverse().map(taskPea)
  await expect(client.deriveTaskPeas(keyDomainId, 0, appIds)).rejects.toMatchObject({
    code: 'INVALID_RESPONSE'
  })
  await expect(client.deriveTaskPeas(keyDomainId, 0, ['dapp.example.com'])).rejects.toThrow(
    'task PEA appId is invalid'
  )
  expect(forwarded).toHaveLength(3)
  await client.destroy()
})

test('rejects a worker response whose prepared summary is bound to another chain', async () => {
  const client = new EvmMultichainSigningClient({
    credentials: { getCredentialBinding: async () => binding },
    now: () => 1_000,
    createCommandId: () => 'keyring-command:invalid-chain',
    forward: async (_method, forwardedPayload) => {
      const command = parseKeyringCommand(decodeChromeRuntimeCommand(forwardedPayload.command))
      return createKeyringCommandSuccess(command.commandId, {
        ...preparedValue('signing-command:evm:invalid'),
        chainId: 'eip155:11155111'
      })
    }
  })

  await expect(client.prepare(keyDomainId, payload)).rejects.toMatchObject({
    code: 'INVALID_RESPONSE'
  })
  await client.destroy()
})

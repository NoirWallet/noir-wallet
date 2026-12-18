import { beforeEach, test } from 'node:test'
import { createHash } from 'node:crypto'
import { expect } from '@playwright/test'

import { ChromeTaskPeaStore, TaskPeaService } from '../../../src/background/task-pea.ts'
import { TaskAuthorizationManager } from '../../../src/background/task-authorizations.ts'
import {
  TaskPeaNotAuthorizedError,
  TaskPeaSigningService,
  TaskPeaTransactionRejectedError
} from '../../../src/background/task-pea-signing.ts'
import { relayLaneProofMessage } from '../../../src/core/accounts/task-pea-relay-proof.ts'
import { createTaskPeaAuthorization } from '../../../src/core/accounts/task-pea-authorization.ts'
import { encodeSolanaBase58 } from '../../../src/infrastructure/chains/solana/solana-rpc-codecs.ts'

const ORIGIN = 'https://app.zknoir.com'
const CHAIN_ID = 'solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp'
const SCOPE = Object.freeze({
  network: 'mainnet',
  keyDomainId: 'key-domain:task-signing',
  accountId: 'account:task-signing',
  accountIndex: 0
})

function address(label) {
  return encodeSolanaBase58(createHash('sha256').update(label).digest())
}

const SHIELD = address('shield-deposit')
const legAddress = appId => address(`leg:${appId}`)
const ata = (owner, mint, program) => address(`ata:${owner}:${mint}:${program}`)

function installChromeStorage() {
  const data = new Map()
  globalThis.chrome = {
    storage: {
      local: {
        async get(keys) {
          if (keys === null || keys === undefined) {
            return Object.fromEntries(
              [...data].map(([key, value]) => [key, structuredClone(value)])
            )
          }
          const requested = Array.isArray(keys) ? keys : [keys]
          return Object.fromEntries(
            requested.filter(key => data.has(key)).map(key => [key, structuredClone(data.get(key))])
          )
        },
        async set(items) {
          for (const [key, value] of Object.entries(items)) data.set(key, structuredClone(value))
        },
        async remove(keys) {
          for (const key of Array.isArray(keys) ? keys : [keys]) data.delete(key)
        }
      }
    }
  }
}

function transferSummary(signer, lamports) {
  return {
    schema: 'solana.transaction.v1',
    chainId: CHAIN_ID,
    operation: 'transaction',
    review: { level: 'standard', issues: [] },
    fields: {
      messageVersion: 'legacy',
      feePayer: signer,
      recentBlockhash: address('blockhash'),
      requiredSigners: [signer],
      staticAccountKeys: [signer, SHIELD],
      addressTableLookups: [],
      feeLamports: '5000',
      computeUnitLimit: null,
      computeUnitPriceMicroLamports: null,
      maximumPriorityFeeLamports: null,
      simulationStatus: 'succeeded',
      simulationUnitsConsumed: '150',
      instructions: [
        {
          index: 0,
          programId: '11111111111111111111111111111111',
          accounts: [],
          data: { encoding: 'base64', value: 'AA==', byteLength: 1, sha256: '00'.repeat(32) },
          interpretation: { kind: 'system-transfer', from: signer, to: SHIELD, lamports }
        }
      ]
    }
  }
}

// The transaction payload carries the lamports to transfer so each call can differ.
function createSigner({ failConfirm = false, wrongMessageSigner = false } = {}) {
  const calls = { prepare: [], prepareMessage: [], confirm: [], cancel: [] }
  const messageSigners = new Map()
  let sequence = 0
  return {
    calls,
    signer: {
      async preparePeaMessage(keyDomainId, payload) {
        calls.prepareMessage.push({ keyDomainId, payload })
        const commandId = `signing-command:message:${++sequence}`
        const signer = wrongMessageSigner ? address('someone-else') : legAddress(payload.appId)
        messageSigners.set(commandId, signer)
        return {
          commandId,
          chainId: payload.chainId,
          operation: 'message',
          summary: {
            schema: 'solana.message.v1',
            chainId: payload.chainId,
            operation: 'message',
            review: { level: 'standard', issues: [] },
            fields: { signer, domain: 'message', message: { encoding: 'utf8', value: 'text' } }
          },
          payloadFingerprint: { algorithm: 'sha256', digestHex: '22'.repeat(32) },
          execution: { kind: 'internal' },
          expiresAt: Date.now() + 60_000
        }
      },
      async preparePeaTransaction(keyDomainId, payload) {
        calls.prepare.push({ keyDomainId, payload })
        const commandId = `signing-command:task:${++sequence}`
        return {
          commandId,
          chainId: payload.chainId,
          operation: 'transaction',
          summary: transferSummary(legAddress(payload.appId), payload.transaction),
          payloadFingerprint: { algorithm: 'sha256', digestHex: '11'.repeat(32) },
          execution: { kind: 'internal' },
          expiresAt: Date.now() + 60_000
        }
      },
      async confirm(keyDomainId, commandId) {
        calls.confirm.push(commandId)
        if (failConfirm) throw new Error('Worker crashed')
        if (messageSigners.has(commandId)) {
          const signer = messageSigners.get(commandId)
          return {
            kind: 'signature',
            signature: { encoding: 'utf8', value: `proof:${commandId}` },
            publicKey: signer,
            address: signer
          }
        }
        return {
          kind: 'signed-payload',
          payload: { encoding: 'base64', value: `signed:${commandId}` },
          transactionId: `signature:${commandId}`
        }
      },
      async cancel(keyDomainId, commandId) {
        calls.cancel.push(commandId)
      }
    }
  }
}

async function setup({
  approve = true,
  failConfirm = false,
  wrongMessageSigner = false,
  lamportsCap = '100000'
} = {}) {
  let clock = 1_000
  const now = () => clock++
  const tasks = new TaskPeaService({
    now,
    deriver: {
      async deriveEvmTaskPeas() {
        throw new Error('Unexpected EVM derivation')
      },
      async deriveSolanaTaskPeas(keyDomainId, accountIndex, appIds) {
        return appIds.map(appId => ({ appId, address: legAddress(appId) }))
      }
    }
  })
  const task = await tasks.createTask({
    scope: SCOPE,
    scene: 'meme',
    legFamilies: ['solana', 'solana']
  })
  await tasks.authorizeTask(
    SCOPE,
    task.taskSequence,
    createTaskPeaAuthorization({
      origin: ORIGIN,
      now: now(),
      durationMs: 60 * 60 * 1000,
      solana: {
        chainId: CHAIN_ID,
        destinations: [SHIELD],
        lamportsCap,
        tokenCaps: [],
        maxPriorityFeeLamports: '0'
      }
    })
  )
  const { signer, calls } = createSigner({ failConfirm, wrongMessageSigner })
  const prompts = []
  const signing = new TaskPeaSigningService({
    signer,
    now,
    associatedTokenAccount: ata,
    approveTransaction: async (origin, prepared, denial) => {
      prompts.push({ origin, commandId: prepared.commandId, denial })
      return approve
    }
  })
  const sign = (legIndex, lamports, origin = ORIGIN) =>
    signing.signSolanaTransaction({
      origin,
      scope: SCOPE,
      taskSequence: task.taskSequence,
      legIndex,
      chainId: CHAIN_ID,
      transaction: lamports
    })
  const spent = async () =>
    (await new ChromeTaskPeaStore().listTasks(SCOPE))[0].authorization?.spent.lamports
  return { task, tasks, calls, prompts, sign, spent, now, signing }
}

beforeEach(() => {
  installChromeStorage()
})

test('signs within the authorization without a prompt and records the spend', async () => {
  const { task, calls, prompts, sign, spent } = await setup()

  const signed = await sign(1, '40000')

  expect(signed).toEqual({
    legIndex: 1,
    signedTransaction: 'signed:signing-command:task:1',
    transactionId: 'signature:signing-command:task:1',
    approval: 'task-authorization'
  })
  expect(calls.prepare).toEqual([
    {
      keyDomainId: SCOPE.keyDomainId,
      payload: {
        kind: 'pea-solana-transaction',
        chainId: CHAIN_ID,
        accountIndex: 0,
        appId: task.legs[1].appId,
        transaction: '40000'
      }
    }
  ])
  expect(prompts).toEqual([])
  expect(await spent()).toBe('45000')
})

test('asks the user when the gate cannot vouch for a transaction', async () => {
  const { calls, prompts, sign, spent } = await setup()

  await expect(sign(0, '40000', 'https://noirdevelop.refburrow.top')).resolves.toMatchObject({
    approval: 'prompt'
  })
  expect(prompts).toEqual([
    {
      origin: 'https://noirdevelop.refburrow.top',
      commandId: 'signing-command:task:1',
      denial: 'wrong-origin'
    }
  ])
  expect(calls.confirm).toEqual(['signing-command:task:1'])
  expect(await spent()).toBe('0')

  const rejected = await setup({ approve: false })
  await expect(rejected.sign(0, '96000')).rejects.toBeInstanceOf(TaskPeaTransactionRejectedError)
  expect(rejected.prompts.map(prompt => prompt.denial)).toEqual(['cap-exceeded'])
  expect(rejected.calls.confirm).toEqual([])
  expect(rejected.calls.cancel).toEqual(['signing-command:task:1'])
})

test('never lets concurrent transactions share the same remaining cap', async () => {
  const { prompts, sign, spent } = await setup({ approve: false })

  const results = await Promise.allSettled([sign(0, '60000'), sign(1, '60000')])

  expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
  expect(prompts.map(prompt => prompt.denial)).toEqual(['cap-exceeded'])
  expect(await spent()).toBe('65000')
})

test('keeps a reservation when confirmation fails with an unknown outcome', async () => {
  const { calls, sign, spent } = await setup({ failConfirm: true })

  await expect(sign(0, '10000')).rejects.toThrow('Worker crashed')
  expect(calls.cancel).toEqual([])
  expect(await spent()).toBe('15000')
})

test('a revoke from the wallet sends the next transaction back to a prompt', async () => {
  const { task, prompts, sign, now } = await setup()
  const authorizations = new TaskAuthorizationManager({ loadScope: async () => SCOPE, now })
  const { accountKey, authorizations: listed } = await authorizations.list()
  expect(listed.map(entry => entry.taskSequence)).toEqual([task.taskSequence])

  await expect(authorizations.revoke('mainnet/another/account', task.taskSequence)).rejects.toThrow(
    'active account changed'
  )
  await expect(sign(0, '10000')).resolves.toMatchObject({ approval: 'task-authorization' })

  await authorizations.revoke(accountKey, task.taskSequence)
  expect((await authorizations.list()).authorizations).toEqual([])
  await expect(sign(1, '10000')).resolves.toMatchObject({ approval: 'prompt' })
  expect(prompts.map(prompt => prompt.denial)).toEqual(['no-authorization'])
})

test('disconnecting a site revokes its task authorizations in every account', async () => {
  const { task, tasks, prompts, sign, now } = await setup()
  const otherScope = Object.freeze({
    ...SCOPE,
    keyDomainId: 'key-domain:other',
    accountId: 'account:other',
    accountIndex: 3
  })
  const authorize = (scope, taskSequence, origin) =>
    tasks.authorizeTask(
      scope,
      taskSequence,
      createTaskPeaAuthorization({
        origin,
        now: now(),
        durationMs: 60 * 60 * 1000,
        solana: {
          chainId: CHAIN_ID,
          destinations: [SHIELD],
          lamportsCap: '100000',
          tokenCaps: [],
          maxPriorityFeeLamports: '0'
        }
      })
    )
  const otherAccountTask = await tasks.createTask({
    scope: otherScope,
    scene: 'gacha',
    legFamilies: ['solana']
  })
  await authorize(otherScope, otherAccountTask.taskSequence, ORIGIN)
  const otherSiteTask = await tasks.createTask({
    scope: SCOPE,
    scene: 'meme',
    legFamilies: ['solana']
  })
  await authorize(SCOPE, otherSiteTask.taskSequence, 'https://noirdevelop.refburrow.top')

  await new TaskAuthorizationManager({ loadScope: async () => SCOPE, now }).revokeOrigin(ORIGIN)

  const origins = async scope =>
    (await new ChromeTaskPeaStore().listTasks(scope)).map(entry => [
      entry.taskSequence,
      entry.authorization?.origin ?? null
    ])
  expect(await origins(SCOPE)).toEqual([
    [task.taskSequence, null],
    [otherSiteTask.taskSequence, 'https://noirdevelop.refburrow.top']
  ])
  expect(await origins(otherScope)).toEqual([[otherAccountTask.taskSequence, null]])
  await expect(sign(0, '10000')).resolves.toMatchObject({ approval: 'prompt' })
  expect(prompts.map(prompt => prompt.denial)).toEqual(['no-authorization'])
})

test('refuses legs that cannot sign before preparing anything', async () => {
  const { task, tasks, calls, sign } = await setup()
  await tasks.transitionLeg(SCOPE, task.taskSequence, 0, 'sweeping')
  await tasks.transitionLeg(SCOPE, task.taskSequence, 0, 'retired')

  await expect(sign(0, '1')).rejects.toThrow('cannot sign')
  await expect(sign(5, '1')).rejects.toThrow('cannot sign')
  expect(calls.prepare).toEqual([])
})

const CHALLENGE = `c1.${'A'.repeat(22)}.1999999999.${'B'.repeat(43)}`

test('proves every live Solana leg to the relay with the exact session text', async () => {
  const { task, calls, prompts, signing } = await setup()
  const proof = await signing.signRelayLaneProof({
    origin: ORIGIN,
    scope: SCOPE,
    taskSequence: task.taskSequence,
    chainId: CHAIN_ID,
    challenge: CHALLENGE
  })
  const lanes = task.legs.map(leg => leg.address)
  expect(proof).toEqual({
    lanes,
    signatures: ['proof:signing-command:message:1', 'proof:signing-command:message:2']
  })
  const expected = new TextEncoder().encode(relayLaneProofMessage(CHALLENGE, lanes))
  expect(calls.prepareMessage.map(call => call.payload)).toEqual(
    task.legs.map(leg => ({
      kind: 'pea-solana-message',
      chainId: CHAIN_ID,
      accountIndex: 0,
      appId: leg.appId,
      message: expected
    }))
  )
  expect(new TextDecoder().decode(expected)).toBe(
    `Noir relay session\nChallenge: ${CHALLENGE}\nLanes: ${lanes.join(',')}`
  )
  expect(prompts).toEqual([])
})

test('refuses relay proofs without a current authorization or with a bad challenge', async () => {
  const { task, calls, signing } = await setup()
  const prove = (overrides = {}) =>
    signing.signRelayLaneProof({
      origin: ORIGIN,
      scope: SCOPE,
      taskSequence: task.taskSequence,
      chainId: CHAIN_ID,
      challenge: CHALLENGE,
      ...overrides
    })
  await expect(prove({ origin: 'https://noirdevelop.refburrow.top' })).rejects.toBeInstanceOf(
    TaskPeaNotAuthorizedError
  )
  await expect(
    prove({ chainId: 'solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1' })
  ).rejects.toBeInstanceOf(TaskPeaNotAuthorizedError)
  for (const challenge of [
    `${CHALLENGE}\nLanes: evil`,
    'c1.short.1999999999.sig',
    'sign this transfer'
  ]) {
    await expect(prove({ challenge })).rejects.toThrow('Relay challenge is malformed')
  }
  expect(calls.prepareMessage).toEqual([])

  const expiring = await setup()
  const later = Date.now() + 2 * 60 * 60 * 1000
  const expired = new TaskPeaSigningService({
    signer: createSigner().signer,
    now: () => later,
    associatedTokenAccount: ata,
    approveTransaction: async () => true
  })
  await expect(
    expired.signRelayLaneProof({
      origin: ORIGIN,
      scope: SCOPE,
      taskSequence: expiring.task.taskSequence,
      chainId: CHAIN_ID,
      challenge: CHALLENGE
    })
  ).rejects.toBeInstanceOf(TaskPeaNotAuthorizedError)
})

test('cancels a relay proof the task PEA would not sign', async () => {
  const { task, calls, signing } = await setup({ wrongMessageSigner: true })
  await expect(
    signing.signRelayLaneProof({
      origin: ORIGIN,
      scope: SCOPE,
      taskSequence: task.taskSequence,
      chainId: CHAIN_ID,
      challenge: CHALLENGE
    })
  ).rejects.toThrow('not signed by the task PEA')
  expect(calls.confirm).toEqual([])
  expect(calls.cancel).toEqual(['signing-command:message:1'])
})

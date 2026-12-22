import { test } from 'node:test'
import { expect } from '@playwright/test'
import { hashTypedData, sha256, toBytes, verifyTypedData } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'

import { EvmMessageExecution } from '../../../src/background/evm-message-execution.ts'
import { bindHardwareAdapters } from '../../../src/background/hardware-adapters.ts'
import { requestHardwareEvmMessageSignature } from '../../../src/background/hardware-evm-signing.ts'
import {
  testDevice as device,
  testEvmCredential,
  transferDevice
} from '../hardware/test-device.mjs'
import {
  registerHardwareProfile,
  hardwareOperations
} from '../../../src/core/keyring/domain/hardware-capabilities.ts'
import { createEvmDeviceSigner } from '../../../src/infrastructure/keyring/evm-device-adapter.ts'
import {
  createRheaOrderExecution,
  parsePendingOrder
} from '../../../src/background/rhea-swap-order.ts'
import { ChromeSessionRheaSwapPendingStore } from '../../../src/background/rhea-swap-pending-store.ts'
import { InMemoryTransactionRepository } from '../../../src/infrastructure/persistence/repositories/in-memory-transaction-repository.ts'

const main = privateKeyToAccount(`0x${'11'.repeat(32)}`)
const incognito = privateKeyToAccount(`0x${'22'.repeat(32)}`)
const chainId = 'eip155:1'
const quoteHandle = 'rhea-quote:signature-one'

test('untrusted metadata cannot install a signer or replace a registered device', () => {
  expect(() => registerHardwareProfile(device.vendor, {})).toThrow('duplicate')
  expect(() => bindHardwareAdapters({ unknown: { evm: async () => {} } })).toThrow('Unregistered')
  expect(hardwareOperations({ ...device, capabilities: ['bitcoin'] }, 'evm')).toBeUndefined()
})

function order(signingAddress) {
  return {
    domain: { name: 'RHEA', version: '1', chainId: 1, verifyingContract: signingAddress },
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' }
      ],
      Order: [
        { name: 'maker', type: 'address' },
        { name: 'amount', type: 'uint256' }
      ]
    },
    primaryType: 'Order',
    message: { maker: signingAddress, amount: '1000' }
  }
}

function binding(sender) {
  return {
    schemaVersion: 1,
    provider: 'rhea-cross-chain-dex',
    kind: 'swap',
    quoteHandle,
    executionId: 'execution-one',
    router: 'one-inch',
    sourceTarget: sender,
    sender,
    originAmountRaw: '1000',
    expiresAt: 5_000,
    isCrossChain: true,
    origin: {
      chainId,
      assetId: 'eip155:1/slip44:60',
      protocolChainId: '1',
      protocolAssetId: 'native'
    },
    destination: {
      chainId: 'zcash:mainnet',
      assetId: 'zcash:mainnet/slip44:133',
      protocolChainId: 'zcash',
      protocolAssetId: 'nep141:zec.omft.near',
      recipient: 'u1destination',
      expectedAmountRaw: '900',
      minimumAmountRaw: '850'
    }
  }
}

function createHarness({ external = false, mode = 'main' } = {}) {
  const sender = (mode === 'private' ? incognito : main).address
  const quote = binding(sender)
  const context = {
    generationId: 'generation-one',
    keyDomainSource: external ? { kind: 'hardware', ...device } : { kind: 'software' },
    chainAccount: {
      id: 'chain-account-one',
      createdAt: 1,
      scope: { keyDomainId: 'wallet:one', accountId: 'account:one', chainId },
      derivation: { scheme: 'bip44', path: "m/44'/60'/0'/0/0" },
      identity: { kind: 'account-identifier', value: main.address }
    }
  }
  const state = {
    now: 1_000,
    epoch: 'session-one',
    offline: false,
    signerUnavailable: false,
    alarmUnavailable: false,
    discarded: false,
    capabilities: {
      personalSign: true,
      typedData: hardwareOperations(device, 'evm').typedData === 'released'
    },
    submissions: [],
    plan: {
      quoteHandle,
      executionId: quote.executionId,
      chainId: 1,
      sender,
      signingScheme: 'eip712',
      typedDataJson: JSON.stringify(order(sender)),
      approval: null
    }
  }
  const now = () => state.now
  const commands = new Map()
  const signer = {
    async deriveGlobalPea() {
      return { address: incognito.address }
    },
    async prepare(_domain, payload) {
      if (external) throw new Error('Unexpected software signing')
      const account = payload.kind.startsWith('pea-') ? incognito : main
      const bytes = toBytes(payload.typedDataJson)
      const digestHex = sha256(bytes).slice(2)
      const summary = {
        schema: 'evm.typed-data.v1',
        chainId,
        fields: {
          signer: account.address,
          digestHex: hashTypedData(JSON.parse(payload.typedDataJson))
        }
      }
      const commandId = crypto.randomUUID()
      commands.set(commandId, { account, payload })
      return {
        commandId,
        chainId,
        operation: 'message',
        summary,
        payloadFingerprint: { algorithm: 'sha256', digestHex },
        execution: { kind: 'internal' },
        expiresAt: 10_000
      }
    },
    async confirm(_domain, commandId) {
      if (state.signerUnavailable) throw new Error('Signer unavailable')
      const { account, payload } = commands.get(commandId)
      commands.delete(commandId)
      const value = await account.signTypedData(JSON.parse(payload.typedDataJson))
      return {
        kind: 'signature',
        signature: { encoding: 'hex', value },
        publicKey: account.publicKey,
        address: account.address
      }
    },
    async cancel(_domain, commandId) {
      return commands.delete(commandId)
    }
  }
  const lookup = bindHardwareAdapters({
    [device.vendor]: {
      async evm(signer, payload, approval) {
        if (!external || state.signerUnavailable) throw new Error('Signer unavailable')
        await approval.validate()
        const account =
          state.wrongKey || signer.derivationPath === context.chainAccount.derivation.path
            ? main
            : incognito
        const signatureHex = await account.signTypedData(payload.typedData)
        await state.afterSign?.(approval)
        return { signatureHex }
      }
    }
  })
  const sign = createEvmDeviceSigner(vendor => lookup(vendor)?.evm, now)
  let resolver
  const hardware = {
    getUnlockEpoch: async () => state.epoch,
    async resolve(active, requestedMode) {
      resolver ??= testEvmCredential(context, main, incognito)
      return (await resolver).resolve(active.chainAccount ?? active, requestedMode)
    },
    async sign(request, approval) {
      return requestHardwareEvmMessageSignature(hardware, request, approval, sign, now)
    }
  }
  const records = new Map()
  const pending = {
    get: async handle => records.get(handle) ?? null,
    list: async () => [...records.values()],
    put: async value => records.set(value.quoteHandle, value),
    delete: async handle => records.delete(handle)
  }
  const service = {
    async readEvmSignaturePlan(_handle, allowExpired = false) {
      if (now() >= quote.expiresAt && !allowExpired) throw new Error('Quote expired')
      return state.plan
    },
    async submitSignedOrder(handle, signature, scheme) {
      if (state.offline) throw new Error('Network unavailable')
      state.submissions.push({ handle, signature, scheme })
      return {
        quoteHandle,
        executionId: quote.executionId,
        router: quote.router,
        sourceHash: 'order-one',
        orderId: 'order-one',
        statusChainId: '1',
        reportStatus: 'pending'
      }
    },
    async reportSubmission() {},
    async discard() {
      state.discarded = true
    }
  }
  const options = {
    service,
    loadContext: async () => context,
    pending,
    repository: new InMemoryTransactionRepository(),
    scheduleMonitoring: async () => {
      if (state.alarmUnavailable) throw new Error('Alarm unavailable')
    },
    now,
    createId: () => 'stable-one'
  }
  const execution = () =>
    new EvmMessageExecution({
      signer,
      hardware,
      loadContext: async () => context,
      now,
      capabilities: external ? () => state.capabilities : undefined
    })
  const restart = (store = pending) =>
    createRheaOrderExecution({ ...options, pending: store, execution: execution() })
  const coordinator = restart()
  return {
    state,
    context,
    commands,
    hardware,
    pending,
    quote,
    restart,
    coordinator,
    prepare: () => coordinator.prepare(quoteHandle, quote, mode),
    confirm: review => coordinator.confirm(quoteHandle, review.payloadFingerprint)
  }
}

test('checks the quoted signer and typed-data eligibility before exposing an approval', async () => {
  const harness = createHarness({ mode: 'private' })
  const { coordinator, state, commands } = harness
  await expect(coordinator.readPlan(quoteHandle)).resolves.toEqual(state.plan)
  await expect(coordinator.readPlan(quoteHandle, 'main')).rejects.toThrow('active Account')
  state.plan.sender = main.address
  await expect(coordinator.readPlan(quoteHandle, 'private')).rejects.toThrow('active Account')
  expect(commands.size).toBe(0)
  const unsupported = createHarness({ external: true })
  unsupported.context.keyDomainSource = { kind: 'hardware', ...transferDevice }
  expect(hardwareOperations(unsupported.context.keyDomainSource, 'evm').transaction).toBe(true)
  await expect(unsupported.coordinator.readPlan(quoteHandle)).rejects.toThrow('unsupported')
  const disabled = createHarness({ external: true })
  disabled.state.capabilities.typedData = false
  await expect(disabled.prepare()).rejects.toThrow('unsupported')
})

test('a registered device cannot use its main key to settle a private order', async () => {
  const harness = createHarness({ external: true, mode: 'private' })
  harness.state.wrongKey = true
  const review = await harness.prepare()
  await expect(harness.confirm(review)).rejects.toThrow('does not match the reviewed message')
  expect(harness.state.submissions).toEqual([])
})

test('recovers only a signed legacy order bound to the original generation and quote', async t => {
  const harness = createHarness({ external: true })
  const { state, context } = harness
  const review = await harness.prepare()
  const { generationId, ...saved } = await harness.pending.get(quoteHandle)
  const legacy = {
    ...saved,
    commandId: `ledger:${crypto.randomUUID()}`,
    ledger: {
      generationId,
      chainAccountId: context.chainAccount.id,
      derivationPath: context.chainAccount.derivation.path,
      publicKey: main.publicKey,
      typedDataJson: state.plan.typedDataJson
    }
  }
  const key = `rhea_swap_signature:${encodeURIComponent(quoteHandle)}`
  const previous = globalThis.chrome
  t.after(() => {
    if (previous === undefined) delete globalThis.chrome
    else globalThis.chrome = previous
  })
  const records = { [key]: legacy }
  globalThis.chrome = {
    storage: { session: { get: async () => records, remove: async name => delete records[name] } }
  }
  const store = new ChromeSessionRheaSwapPendingStore('evm', parsePendingOrder)
  const restarted = harness.restart(store)
  await expect(restarted.confirm(quoteHandle, review.payloadFingerprint)).rejects.toThrow(
    'Account changed'
  )
  legacy.signature = await main.signTypedData(order(main.address))
  state.now = review.expiresAt + 1
  state.signerUnavailable = true
  context.generationId = 'replacement'
  expect(await restarted.recoverSigned()).toBe(0)
  context.generationId = generationId
  records[key] = { ...legacy, binding: { ...saved.binding, sourceTarget: incognito.address } }
  expect(await restarted.recoverSigned()).toBe(0)
  expect(state.submissions).toEqual([])
  records[key] = legacy
  expect(await restarted.recoverSigned()).toBe(1)
  expect(state.submissions).toEqual([
    { handle: quoteHandle, signature: legacy.signature, scheme: 'eip712' }
  ])
  expect(await store.get(quoteHandle)).toBeNull()
})

for (const external of [false, true]) {
  const source = external ? 'vendor-neutral adapter' : 'software signer'
  for (const mode of ['main', 'private']) {
    test(`${source} signs a ${mode} order for the approved identity after review reload`, async () => {
      const harness = createHarness({ external, mode })
      const review = await harness.prepare()
      const { quote, pending, state } = harness
      expect(review).toMatchObject({
        quoteHandle,
        chainId,
        sender: quote.sender,
        expiresAt: quote.expiresAt,
        summary: { schema: 'evm.typed-data.v1' }
      })
      expect(await pending.get(quoteHandle)).toMatchObject({
        executionMode: mode,
        generationId: 'generation-one',
        sender: quote.sender
      })
      const restarted = harness.restart()
      state.now = 2_000
      await expect(restarted.prepare(quoteHandle, quote, mode)).rejects.toThrow('already pending')
      expect((await pending.get(quoteHandle)).expiresAt).toBe(review.expiresAt)
      const result = await restarted.confirm(quoteHandle, review.payloadFingerprint)
      expect(result.submission.orderId).toBe('order-one')
      expect(result.graph.root.id).toBe('tx:rhea-order:stable-one')
      expect(result.graph.segments[0]).toMatchObject({
        role: 'origin',
        evidence: { externalReference: 'order-one' }
      })
      expect(state.submissions).toEqual([
        { handle: quoteHandle, signature: expect.any(String), scheme: 'eip712' }
      ])
      expect(
        await verifyTypedData({
          ...order(quote.sender),
          address: quote.sender,
          signature: state.submissions[0].signature
        })
      ).toBe(true)
      expect(await pending.get(quoteHandle)).toBeNull()
    })
  }

  test(`${source} revalidates saved signatures before retrying a failed submission`, async () => {
    const harness = createHarness({ external, mode: 'private' })
    const { pending, state, coordinator } = harness
    const review = await harness.prepare()
    state.offline = true
    await expect(harness.confirm(review)).rejects.toThrow('Network unavailable')
    await coordinator.cancel(quoteHandle)
    const saved = await pending.get(quoteHandle)
    expect(saved.signature).toMatch(/^0x[0-9a-f]{130}$/)
    expect(state.discarded).toBe(false)
    state.now = review.expiresAt + 1
    state.offline = false
    state.signerUnavailable = true
    state.capabilities.typedData = false
    const restarted = harness.restart()
    const wrongSignature = await main.signTypedData(order(incognito.address))
    await pending.put({ ...saved, signature: wrongSignature })
    await expect(restarted.confirm(quoteHandle, review.payloadFingerprint)).rejects.toThrow(
      'signature does not match'
    )
    expect(state.submissions).toEqual([])
    await pending.put(external ? saved : { ...saved, generationId: undefined })
    expect(await restarted.recoverSigned()).toBe(1)
    expect(state.submissions).toEqual([
      { handle: quoteHandle, signature: saved.signature, scheme: 'eip712' }
    ])
    expect(await restarted.recoverSigned()).toBe(0)
  })
}

test('a retry after failed monitor scheduling retains the original graph and signed order', async () => {
  const harness = createHarness()
  const review = await harness.prepare()
  harness.state.alarmUnavailable = true
  await expect(harness.confirm(review)).rejects.toThrow('Alarm unavailable')
  harness.state.now = 2_000
  harness.state.alarmUnavailable = false
  harness.state.signerUnavailable = true
  const recovered = await harness.confirm(review)
  expect(recovered.graph.root.createdAt).toBe(1_000)
  expect(recovered.graph.root.id).toBe('tx:rhea-order:stable-one')
})

test('cancelling an unsigned review releases the command and invalidates the approval', async () => {
  const harness = createHarness()
  const review = await harness.prepare()
  await harness.coordinator.cancel(quoteHandle)
  expect(harness.commands.size).toBe(0)
  expect(harness.state.discarded).toBe(true)
  await expect(harness.confirm(review)).rejects.toThrow('unavailable')
  expect(harness.state.submissions).toEqual([])
})

test('changed payload, account generation or unlock session invalidates an unsigned review', async () => {
  const harness = createHarness({ external: true })
  const review = await harness.prepare()
  const { state, context } = harness
  state.signerUnavailable = true
  state.plan.typedDataJson = JSON.stringify(order(main.address)).replace('1000', '2000')
  await expect(harness.confirm(review)).rejects.toThrow('payload changed')
  state.plan.typedDataJson = JSON.stringify(order(main.address))
  context.generationId = 'generation-two'
  await expect(harness.confirm(review)).rejects.toThrow('Account changed')
  context.generationId = 'generation-one'
  state.epoch = 'session-two'
  await expect(harness.confirm(review)).rejects.toThrow('authorization changed')
  expect(state.submissions).toEqual([])
})

test('rejects the wrong signer and concurrent confirmation of the same order', async () => {
  const harness = createHarness({ external: true })
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  harness.hardware.sign = async request => {
    started.resolve()
    await release.promise
    return { signatureHex: await incognito.signTypedData(JSON.parse(request.typedDataJson)) }
  }
  const review = await harness.prepare()
  const first = harness.confirm(review)
  await started.promise
  await expect(harness.confirm(review)).rejects.toThrow('already in progress')
  release.resolve()
  await expect(first).rejects.toThrow('signature does not match')
  expect(harness.state.submissions).toEqual([])
})

test('cancelling during the signed write cannot leave a recoverable order', async () => {
  const harness = createHarness({ external: true })
  const review = await harness.prepare()
  const put = harness.pending.put
  harness.pending.put = async value => {
    await harness.coordinator.cancel(quoteHandle)
    await put(value)
  }
  await expect(harness.confirm(review)).rejects.toThrow('cancelled')
  expect(await harness.restart().recoverSigned()).toBe(0)
  expect(harness.state.submissions).toEqual([])
})

test('revoking access during order signing prevents both submission and recovery', async () => {
  const harness = createHarness({ external: true, mode: 'private' })
  const review = await harness.prepare()
  let authorized = true
  harness.state.afterSign = () => {
    authorized = false
  }
  await expect(
    harness.coordinator.confirm(quoteHandle, review.payloadFingerprint, {
      async validate() {
        if (!authorized) throw new Error('Origin revoked')
      }
    })
  ).rejects.toThrow('Origin revoked')
  expect(await harness.restart().recoverSigned()).toBe(0)
  expect(harness.state.submissions).toEqual([])
})

test('rechecks the approved order after a delayed signature', async () => {
  const harness = createHarness({ external: true })
  const review = await harness.prepare()
  harness.state.afterSign = () => {
    harness.state.plan.typedDataJson = JSON.stringify(order(main.address)).replace('1000', '2000')
  }
  await expect(harness.confirm(review)).rejects.toThrow('payload changed')
  expect((await harness.pending.get(quoteHandle)).signature).toBeUndefined()
  expect(harness.state.submissions).toEqual([])
})

test('rejects unsupported order schemes and expired or unbound restored reviews', async () => {
  const harness = createHarness({ external: true })
  const { state, pending } = harness
  state.plan.signingScheme = 'personal_sign'
  await expect(harness.prepare()).rejects.toThrow('scheme is unsupported')
  state.plan.signingScheme = 'eip712'
  const review = await harness.prepare()
  const restarted = harness.restart()
  const saved = await pending.get(quoteHandle)
  await pending.put({ ...saved, generationId: undefined })
  await expect(restarted.confirm(quoteHandle, review.payloadFingerprint)).rejects.toThrow(
    'Account changed'
  )
  await pending.put(saved)
  state.now = review.expiresAt
  await expect(restarted.confirm(quoteHandle, review.payloadFingerprint)).rejects.toThrow(
    'unavailable or expired'
  )
  expect(state.submissions).toEqual([])
})

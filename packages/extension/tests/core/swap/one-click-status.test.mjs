import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  OneClickStatusClient,
  oneClickTokenKey
} from '../../../src/services/clients/near-intents/one-click/status-client.ts'
import { nearOneClickSigningAccount } from '../../../src/background/swap/one-click/one-click-status-signing.ts'
import {
  OneClickUnsupportedWalletError,
  parseOneClickChallenge
} from '../../../src/services/clients/near-intents/one-click/status-api.ts'
import { FetchHttpError, FetchTimeoutError } from '../../../src/lib/fetch/index.ts'

const now = Date.parse('2026-11-25T00:00:00Z')
const statement = 'Rhea 1Click Order Status Read Authorization v1'
const message = `${statement}\nNonce: 0123456789abcdef`
const scope = {
  endpoint: 'https://example.test/proxy/1click/v0',
  network: 'mainnet',
  walletId: 'wallet-1',
  accountId: 'account-1',
  viewer: { chainFamily: 'evm', walletAddress: `0x${'a'.repeat(40)}`, signingMode: 'public' }
}
const order = { depositAddress: 'depositAddress', depositMemo: '  memo +&=  ' }
const challenge = {
  challengeId: 'challenge-id',
  signingMethod: 'personal_sign',
  expiresAt: new Date(now + 60_000).toISOString(),
  signingInput: { message }
}

function setupWallet(t, addresses = {}) {
  const previousLocation = globalThis.location
  const previousChrome = globalThis.chrome
  const previousLocks = Object.getOwnPropertyDescriptor(navigator, 'locks')
  t.after(() => {
    globalThis.location = previousLocation
    globalThis.chrome = previousChrome
    if (previousLocks) Object.defineProperty(navigator, 'locks', previousLocks)
    else delete navigator.locks
  })
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: async (_name, operation) => operation() }
  })
  const account = { id: scope.accountId, derivationIndex: 0, addresses }
  const wallets = [{ id: scope.walletId, accounts: [account] }]
  const state = { currentNetwork: scope.network, wallets }
  globalThis.location = new URL('chrome-extension://test/background.html')
  globalThis.chrome = {
    storage: {
      local: { get: async () => ({ wallet_state: { state } }) },
      session: {},
      onChanged: { addListener() {} }
    },
    runtime: {}
  }
}

test('ready Zcash 1Click authorization leaves sync running and rejects a changed transparent signer', async t => {
  const walletAddress = 't1Ku2KLyndDPsR32jwnrTMd3yvi9tfFP8ML'
  const addresses = { transparent: walletAddress, transparentAddressIndex: 0 }
  setupWallet(t, addresses)
  const { resolveOneClickSigner, resolveZcashOneClickViewer } =
    await import('../../../src/background/swap/one-click/one-click-status-signing.ts')
  const { credentialSession } = await import('../../../src/background/wallet/credential-session.ts')
  const { backgroundZcashWalletRuntime } =
    await import('../../../src/background/chains/zcash/zcash-wallet-runtime.ts')
  const { syncScheduler } = await import('../../../src/background/sync/sync-scheduler.ts')
  const core = {
    signMessage: t.mock.fn(async input => {
      assert.equal(input, message)
      return { address: walletAddress, signature: 'synthetic-zcash-signature' }
    })
  }
  t.mock.method(credentialSession, 'getCredentialBinding', async () => ({ kind: 'credential' }))
  t.mock.method(credentialSession, 'getZcashPublicKey', async () => ({ address: walletAddress }))
  t.mock.method(backgroundZcashWalletRuntime, 'getReadyAccountCore', (walletId, accountId) => {
    assert.equal(walletId, scope.walletId)
    assert.equal(accountId, scope.accountId)
    return core
  })
  t.mock.method(syncScheduler, 'pauseForTx', () => assert.fail('ready 1Click must not pause sync'))

  const viewer = await resolveZcashOneClickViewer(scope, walletAddress, 'shielded')
  assert.deepEqual(viewer, { chainFamily: 'zcash', walletAddress, signingMode: 'derived' })
  const sign = await resolveOneClickSigner({ ...scope, viewer })
  const proofInput = { message, expiresAt: Date.now() + 60_000 }
  assert.deepEqual(await sign(proofInput), { signature: 'synthetic-zcash-signature' })

  const signTransparent = await resolveOneClickSigner({
    ...scope,
    viewer: { ...viewer, signingMode: 'transparent' }
  })
  addresses.transparent = 't1XVXWCvpMgBvUaed4XDqWtgQgJSu1Ghz7F'
  await assert.rejects(signTransparent(proofInput), /1Click order wallet is unavailable/)
  assert.equal(core.signMessage.mock.callCount(), 1)
})

test('automatic 1Click signing keeps the original Public or Private owner and unlock session', async t => {
  setupWallet(t)
  const { privateKeyToAccount } = await import('viem/accounts')
  const { sha256, verifyMessage } = await import('viem')
  const { resolveOneClickSigner } =
    await import('../../../src/background/swap/one-click/one-click-status-signing.ts')
  const { credentialSession } = await import('../../../src/background/wallet/credential-session.ts')
  const { ChromeTaskPeaStore } = await import('../../../src/background/task/task-pea.ts')
  const { IndexedDbStorageV2Repository } =
    await import('../../../src/infrastructure/persistence/repositories/index.ts')
  const { EvmMultichainSigningClient } =
    await import('../../../src/infrastructure/keyring/multichain/evm-signing-client.ts')
  const { createEvmPersonalMessageSummary } =
    await import('../../../src/core/keyring/domain/evm-personal-message-summary.ts')
  const main = privateKeyToAccount(`0x${'11'.repeat(32)}`)
  const incognito = privateKeyToAccount(`0x${'22'.repeat(32)}`)
  const chainId = 'eip155:1'
  const owner = { keyDomainId: scope.walletId, accountId: scope.accountId }
  const pointer = { generationId: 'generation', sourceFingerprint: 'fingerprint' }
  const chainAccount = {
    scope: { ...owner, chainId },
    derivation: { scheme: 'bip44', path: "m/44'/60'/0'/0/0" },
    identity: { kind: 'account-identifier', value: main.address }
  }
  t.mock.method(IndexedDbStorageV2Repository.prototype, 'getActivePointer', async () => pointer)
  t.mock.method(IndexedDbStorageV2Repository.prototype, 'getSnapshot', async () => ({
    manifest: { ...pointer, status: 'verified', activeAccount: null },
    keyDomains: [{ id: scope.walletId, source: { kind: 'software' } }],
    accounts: [{ id: scope.accountId, keyDomainId: scope.walletId, accountIndex: 0 }],
    chainAccounts: [chainAccount]
  }))
  let epoch = 'session'
  t.mock.method(credentialSession, 'getCredentialBinding', async () => ({}))
  t.mock.method(credentialSession, 'getUnlockEpoch', async () => epoch)
  t.mock.method(ChromeTaskPeaStore.prototype, 'listTasks', async () => [])
  const signer = EvmMultichainSigningClient.prototype
  t.mock.method(signer, 'deriveGlobalPea', async () => ({ address: incognito.address }))
  const expiresAt = Date.now() + 60_000
  const prepare = t.mock.method(signer, 'prepare', async (_, payload) => {
    const account = payload.kind === 'pea-evm-personal-message' ? incognito : main
    const digestHex = sha256(payload.message).slice(2)
    return {
      commandId: account.address,
      chainId,
      operation: 'message',
      summary: createEvmPersonalMessageSummary(
        chainId,
        account.address,
        payload.message,
        digestHex
      ),
      payloadFingerprint: { algorithm: 'sha256', digestHex },
      execution: { kind: 'internal' },
      expiresAt
    }
  })
  t.mock.method(signer, 'confirm', async (_, address) => {
    const account = address === main.address ? main : incognito
    return {
      kind: 'signature',
      address,
      signature: { encoding: 'hex', value: await account.signMessage({ message }) }
    }
  })
  for (const [signingMode, account] of [
    ['public', main],
    ['private', incognito]
  ]) {
    const viewer = { chainFamily: 'evm', signingMode, walletAddress: account.address }
    const sign = await resolveOneClickSigner({ ...scope, viewer })
    const { signature } = await sign({ message, expiresAt })
    assert.ok(await verifyMessage({ address: account.address, message, signature }))
  }
  const sign = await resolveOneClickSigner({
    ...scope,
    viewer: { ...scope.viewer, walletAddress: main.address }
  })
  epoch = 'relocked'
  await assert.rejects(sign({ message, expiresAt }), /session changed/)
  assert.equal(prepare.mock.callCount(), 2)
})

test('only an explicit 1Click review can authorize the bound sender or Shield refund owner', async t => {
  setupWallet(t)
  const { rheaOrderStatusAuthorization, ChromeRheaSwapQuoteStore } =
    await import('../../../src/background/swap/rhea/rhea-swap.ts')
  const { resolveOneClickSigner } =
    await import('../../../src/background/swap/one-click/one-click-status-signing.ts')
  const { credentialSession } = await import('../../../src/background/wallet/credential-session.ts')
  const { EvmMessageExecution } =
    await import('../../../src/infrastructure/keyring/evm-message-signing.ts')
  const { oneClickStatusTokens } =
    await import('../../../src/background/swap/one-click/one-click-status-tokens.ts')
  const { OneClickStatusApi } = await import('../../../src/services/clients/near-intents/one-click/status-api.ts')
  const { IndexedDbStorageV2Repository, IndexedDbTransactionRepository } =
    await import('../../../src/infrastructure/persistence/repositories/index.ts')
  const active = { keyDomainId: scope.walletId, accountId: scope.accountId }
  const pointer = { generationId: 'generation', sourceFingerprint: 'fingerprint' }
  const chainId = 'eip155:1'
  const source = { kind: 'hardware', vendor: 'ledger', capabilities: ['evm'] }
  t.mock.method(IndexedDbStorageV2Repository.prototype, 'getActivePointer', async () => pointer)
  t.mock.method(IndexedDbStorageV2Repository.prototype, 'getSnapshot', async () => ({
    manifest: { ...pointer, status: 'verified', activeAccount: active },
    keyDomains: [{ id: scope.walletId, source }],
    chainAccounts: [{ scope: { ...active, chainId } }]
  }))
  t.mock.method(credentialSession, 'getCredentialBinding', async () => ({}))
  t.mock.method(credentialSession, 'getUnlockEpoch', async () => 'unlocked')
  const sender = `0x${'b'.repeat(40)}`
  const recipient = `0x${'c'.repeat(40)}`
  const depositAddress = `0x${'d'.repeat(40)}`
  const viewer = { chainFamily: 'evm', walletAddress: sender, signingMode: 'private' }
  const id = 'tx:status'
  const hash = `0x${'ef'.repeat(32)}`
  const protocol = {
    provider: 'rhea-cross-chain-dex',
    router: 'nearintents',
    quoteHandle: 'rhea-quote:test',
    executionId: 'execution',
    sender,
    originAmountRaw: '1000',
    sourceTarget: depositAddress,
    origin: { chainId, protocolChainId: '1' },
    destination: { chainId, protocolChainId: '1', recipient }
  }
  const root = {
    id,
    scope: active,
    status: 'confirming',
    intent: { protocol, sender: { address: sender } }
  }
  t.mock.method(IndexedDbTransactionRepository.prototype, 'get', async () => ({
    root,
    segments: [
      {
        role: 'origin',
        target: { kind: 'onchain', chainId },
        status: 'final',
        evidence: { transactionHash: hash }
      }
    ]
  }))
  const token = { address: 'native', symbol: 'ETH', decimals: 18 }
  const request = {
    fromChain: '1',
    toChain: '1',
    sender,
    recipient,
    amountIn: '1000',
    confidentiality: 'basic',
    referral: 'noir_privately'
  }
  const privateSwapScope = {
    walletId: scope.walletId,
    accountId: scope.accountId,
    purpose: 'private-cross-chain-send'
  }
  const deposit = { depositAddress, viewer }
  const submission = { orderId: depositAddress, sourceHash: hash }
  t.mock.method(ChromeRheaSwapQuoteStore.prototype, 'get', async () => ({
    quoteHandle: protocol.quoteHandle,
    request: { ...request, extensions: { referral: request.referral } },
    quoteRaw: { bestQuote: {} },
    privateSwapScope,
    submission,
    build: {
      executionId: protocol.executionId,
      request,
      raw: {
        ...request,
        deposit,
        router: protocol.router,
        isCrossChain: false,
        chainType: 'evm',
        tokenIn: token,
        tokenOut: token,
        estimatedOut: '990',
        minAmountOut: '980',
        tx: { chainId: 1, from: sender, to: depositAddress, data: '0x', value: '1000' }
      }
    }
  }))
  const nearViewer = { chainFamily: 'near', walletAddress: 'shield.near' }
  let refundViewer = scope.viewer
  const resolveRefund = async () => refundViewer
  const authorize = (interactive = true) =>
    rheaOrderStatusAuthorization(id, interactive, resolveRefund)
  const expiresAt = Date.now() + 60_000
  const prompt = t.mock.method(OneClickStatusApi.prototype, 'challenge', async () => ({
    data: { ...challenge, expiresAt: new Date(expiresAt).toISOString() }
  }))
  const verify = t.mock.method(OneClickStatusApi.prototype, 'verify', async () => 'token')
  let cached = null
  t.mock.method(oneClickStatusTokens, 'read', async () => cached)
  const write = t.mock.method(oneClickStatusTokens, 'write', async () => {})
  const execution = EvmMessageExecution.prototype
  t.mock.method(execution, 'resolveAddress', async (_, mode) =>
    mode === 'private' ? sender : scope.viewer.walletAddress
  )
  t.mock.method(execution, 'prepare', async () => ({
    scope: active,
    generationId: pointer.generationId,
    summary: { schema: 'evm.personal-message.v1', review: { level: 'standard' } }
  }))
  t.mock.method(execution, 'cancel', async () => {})
  t.mock.method(execution, 'confirm', async (input, _, validate) => {
    assert.equal(input.mode, deposit.viewer.signingMode === 'private' ? 'private' : 'main')
    assert.equal(input.address, deposit.viewer.walletAddress)
    assert.equal(input.purpose, 'confidential-order-status')
    assert.equal(input.expiresAt, expiresAt)
    assert.equal(new TextDecoder().decode(input.message), message)
    if (input.mode === 'private') root.status = 'failed'
    await validate()
    return 'signature'
  })
  assert.equal(await resolveOneClickSigner({ ...scope, viewer }), null)
  const channel = globalThis.__BUILD_CHANNEL__
  t.after(() => {
    if (channel === undefined) delete globalThis.__BUILD_CHANNEL__
    else globalThis.__BUILD_CHANNEL__ = channel
  })
  globalThis.__BUILD_CHANNEL__ = 'production'
  assert.equal(await authorize(false), true)
  globalThis.__BUILD_CHANNEL__ = 'development'
  assert.equal(await authorize(false), true)
  cached = 'cached-token'
  assert.equal(await authorize(false), false)
  cached = null
  submission.sourceHash = '0x' + '00'.repeat(32)
  assert.equal(await authorize(false), false)
  submission.sourceHash = hash
  deposit.viewer = scope.viewer
  await assert.rejects(authorize(), /unavailable/)
  assert.equal(prompt.mock.callCount(), 0)
  deposit.viewer = viewer
  await assert.rejects(authorize(), /order changed/)
  assert.equal(verify.mock.callCount(), 0)
  root.status = 'confirming'
  privateSwapScope.purpose = 'private-transfer'
  protocol.balanceTransfer = 'withdraw'
  protocol.refundDomain = 'shield'
  deposit.viewer = nearViewer
  refundViewer = nearViewer
  assert.equal(await authorize(false), false)
  await assert.rejects(authorize(), /unavailable/)
  deposit.viewer = scope.viewer
  await assert.rejects(authorize(), /unavailable/)
  refundViewer = { ...scope.viewer, signingMode: 'private' }
  await assert.rejects(authorize(), /unavailable/)
  assert.equal(prompt.mock.callCount(), 1)
  refundViewer = scope.viewer
  assert.equal(await authorize(), false)
  assert.equal(write.mock.callCount(), 1)
  assert.deepEqual(write.mock.calls[0].arguments[0].viewer, scope.viewer)
})

test('Ledger NEAR Incognito orders need an explicit 1Click status authorization', async t => {
  setupWallet(t)
  const { rheaOrderStatusAuthorization, ChromeRheaSwapQuoteStore } =
    await import('../../../src/background/swap/rhea/rhea-swap.ts')
  const { resolveOneClickSigner } =
    await import('../../../src/background/swap/one-click/one-click-status-signing.ts')
  const { credentialSession } = await import('../../../src/background/wallet/credential-session.ts')
  const { oneClickStatusTokens } =
    await import('../../../src/background/swap/one-click/one-click-status-tokens.ts')
  const { IndexedDbStorageV2Repository, IndexedDbTransactionRepository } =
    await import('../../../src/infrastructure/persistence/repositories/index.ts')
  const { NearMultichainSigningClient } =
    await import('../../../src/infrastructure/keyring/multichain/near-signing-client.ts')
  const active = { keyDomainId: scope.walletId, accountId: scope.accountId }
  const pointer = { generationId: 'generation', sourceFingerprint: 'fingerprint' }
  const chainId = 'near:mainnet'
  const source = { kind: 'hardware', vendor: 'ledger', capabilities: ['evm', 'near'] }
  const publicAccount = 'a'.repeat(64)
  const peaAccount = 'b'.repeat(64)
  const depositAddress = 'c'.repeat(64)
  const hash = 'A'.repeat(44)
  t.mock.method(IndexedDbStorageV2Repository.prototype, 'getActivePointer', async () => pointer)
  t.mock.method(IndexedDbStorageV2Repository.prototype, 'getSnapshot', async () => ({
    manifest: { ...pointer, status: 'verified', activeAccount: active },
    keyDomains: [{ id: scope.walletId, source }],
    accounts: [{ id: scope.accountId, keyDomainId: scope.walletId, accountIndex: 0 }],
    chainAccounts: [
      {
        scope: { ...active, chainId },
        identity: { kind: 'account-identifier', value: publicAccount }
      }
    ]
  }))
  t.mock.method(credentialSession, 'getCredentialBinding', async () => ({}))
  t.mock.method(credentialSession, 'getUnlockEpoch', async () => 'unlocked')
  t.mock.method(NearMultichainSigningClient.prototype, 'deriveNearPea', async () => ({
    address: peaAccount
  }))
  const token = { address: 'native', symbol: 'NEAR', decimals: 24 }
  const protocol = {
    provider: 'rhea-cross-chain-dex',
    router: 'nearintents',
    quoteHandle: 'rhea-quote:near-status',
    executionId: 'near-execution',
    sender: publicAccount,
    originAmountRaw: '1000',
    origin: { chainId, protocolChainId: 'near' },
    destination: { chainId, protocolChainId: 'near', recipient: peaAccount }
  }
  const request = {
    fromChain: 'near',
    toChain: 'near',
    sender: publicAccount,
    recipient: peaAccount,
    amountIn: '1000',
    confidentiality: 'basic',
    referral: 'noir_move',
    router: 'nearintents',
    tokenIn: token.address,
    tokenOut: token.address,
    expectedOut: '990',
    minAmountOut: '980',
    bridge: { provider: 'noir-1click-confidential' }
  }
  const deposit = {
    depositAddress,
    viewer: { chainFamily: 'near', walletAddress: publicAccount }
  }
  const submission = { orderId: depositAddress, sourceHash: hash }
  const privateSwapScope = {
    walletId: scope.walletId,
    accountId: scope.accountId,
    purpose: 'public-private-move'
  }
  const id = 'tx:near-status'
  const root = {
    id,
    scope: active,
    status: 'confirming',
    intent: { protocol, sender: { address: publicAccount } }
  }
  t.mock.method(IndexedDbTransactionRepository.prototype, 'get', async () => ({
    root,
    segments: [
      {
        role: 'origin',
        target: { kind: 'onchain', chainId },
        status: 'final',
        evidence: { transactionHash: hash }
      }
    ]
  }))
  t.mock.method(ChromeRheaSwapQuoteStore.prototype, 'get', async () => ({
    quoteHandle: protocol.quoteHandle,
    request: { ...request, extensions: { referral: request.referral } },
    quoteRaw: {
      bestQuote: { bridge: { provider: 'noir-1click-confidential' } }
    },
    privateSwapScope,
    submission,
    build: {
      executionId: protocol.executionId,
      request,
      raw: {
        ...request,
        deposit,
        router: protocol.router,
        isCrossChain: false,
        chainType: 'near',
        tokenIn: token,
        tokenOut: token,
        estimatedOut: '990',
        minAmountOut: '980',
        tx: {
          receiverId: depositAddress,
          signerId: request.sender,
          actions: [{ type: 'Transfer', params: { deposit: '1000' } }]
        }
      }
    }
  }))
  let refundViewer = { chainFamily: 'near', walletAddress: publicAccount }
  const authorize = (interactive = true) =>
    rheaOrderStatusAuthorization(id, interactive, async () => refundViewer)
  let cached = null
  t.mock.method(oneClickStatusTokens, 'read', async () => cached)
  assert.equal(
    await resolveOneClickSigner({
      ...scope,
      viewer: { chainFamily: 'near', walletAddress: publicAccount }
    }),
    null
  )
  assert.equal(await authorize(false), true)
  cached = 'cached-token'
  assert.equal(await authorize(false), false)
  cached = null
  privateSwapScope.purpose = 'private-transfer'
  protocol.balanceTransfer = 'withdraw'
  protocol.refundDomain = 'shield'
  protocol.sender = peaAccount
  protocol.destination.recipient = publicAccount
  request.sender = peaAccount
  request.recipient = publicAccount
  request.referral = 'noir_swap'
  root.intent.sender.address = peaAccount
  deposit.viewer = { chainFamily: 'near', walletAddress: publicAccount }
  refundViewer = deposit.viewer
  assert.equal(await authorize(false), true)
  deposit.viewer = { chainFamily: 'near', walletAddress: peaAccount }
  assert.equal(await authorize(false), false)
  deposit.viewer = { chainFamily: 'near', walletAddress: publicAccount }
  refundViewer = { chainFamily: 'near', walletAddress: peaAccount }
  assert.equal(await authorize(false), false)
})

test('unready Zcash 1Click authorization restores the credential session before signing', async t => {
  const walletAddress = 't1Ku2KLyndDPsR32jwnrTMd3yvi9tfFP8ML'
  setupWallet(t, { transparent: walletAddress, transparentAddressIndex: 0 })
  const { resolveOneClickSigner } =
    await import('../../../src/background/swap/one-click/one-click-status-signing.ts')
  const { credentialSession } = await import('../../../src/background/wallet/credential-session.ts')
  const { backgroundZcashWalletRuntime } =
    await import('../../../src/background/chains/zcash/zcash-wallet-runtime.ts')
  const { syncScheduler } = await import('../../../src/background/sync/sync-scheduler.ts')
  const core = {
    isReady: () => true,
    signMessage: t.mock.fn(async () => ({
      address: walletAddress,
      signature: 'synthetic-zcash-signature'
    }))
  }
  let ready = false
  t.mock.method(credentialSession, 'getCredentialBinding', async () => ({ kind: 'credential' }))
  t.mock.method(credentialSession, 'getZcashPublicKey', async () => ({ address: walletAddress }))
  t.mock.method(credentialSession, 'bindZcashCredential', async walletId => {
    assert.equal(walletId, scope.walletId)
    return true
  })
  t.mock.method(backgroundZcashWalletRuntime, 'getReadyAccountCore', () => (ready ? core : null))
  t.mock.method(backgroundZcashWalletRuntime, 'restoreFromCredentialSession', async () => {
    ready = true
    return true
  })
  t.mock.method(backgroundZcashWalletRuntime, 'getWalletCore', async () => {
    throw new Error('Wallet not unlocked')
  })
  t.mock.method(syncScheduler, 'waitForWalletSyncIdle', async () => true)

  const sign = await resolveOneClickSigner({
    ...scope,
    viewer: { chainFamily: 'zcash', walletAddress, signingMode: 'transparent' }
  })
  assert.deepEqual(await sign({ message, expiresAt: Date.now() + 60_000 }), {
    signature: 'synthetic-zcash-signature'
  })
  assert.equal(core.signMessage.mock.callCount(), 1)
})

test('unavailable Zcash 1Click signer does not surface Wallet not unlocked', async t => {
  const walletAddress = 't1Ku2KLyndDPsR32jwnrTMd3yvi9tfFP8ML'
  setupWallet(t, { transparent: walletAddress, transparentAddressIndex: 0 })
  const { resolveOneClickSigner } =
    await import('../../../src/background/swap/one-click/one-click-status-signing.ts')
  const { credentialSession } = await import('../../../src/background/wallet/credential-session.ts')
  const { backgroundZcashWalletRuntime } =
    await import('../../../src/background/chains/zcash/zcash-wallet-runtime.ts')
  const { syncScheduler } = await import('../../../src/background/sync/sync-scheduler.ts')
  t.mock.method(credentialSession, 'getCredentialBinding', async () => ({ kind: 'credential' }))
  t.mock.method(credentialSession, 'bindZcashCredential', async () => false)
  t.mock.method(backgroundZcashWalletRuntime, 'getReadyAccountCore', () => null)
  t.mock.method(backgroundZcashWalletRuntime, 'restoreFromCredentialSession', async () => false)
  t.mock.method(backgroundZcashWalletRuntime, 'getWalletCore', async () => ({
    isReady: () => false,
    signMessage: async () => {
      throw new Error('Wallet not unlocked')
    }
  }))
  t.mock.method(syncScheduler, 'waitForWalletSyncIdle', async () => true)

  const sign = await resolveOneClickSigner({
    ...scope,
    viewer: { chainFamily: 'zcash', walletAddress, signingMode: 'transparent' }
  })
  assert.equal(await sign({ message, expiresAt: Date.now() + 60_000 }), null)
})

function fixture() {
  const saved = new Map()
  const tokens = {
    read: async account => saved.get(oneClickTokenKey(account)) ?? null,
    write: async (account, token) => saved.set(oneClickTokenKey(account), token),
    invalidate: async (account, rejected) => {
      const key = oneClickTokenKey(account)
      if (saved.get(key) === rejected) saved.delete(key)
    }
  }
  let signatures = 0
  let requests = 0
  let rejectToken = null
  let failStatus = null
  let currentTime = now
  const request = async (url, init) => {
    if (url.pathname.endsWith('/challenge')) {
      assert.deepEqual(init.json, {
        chainFamily: scope.viewer.chainFamily,
        walletAddress: scope.viewer.walletAddress
      })
      return { data: challenge }
    }
    if (url.pathname.endsWith('/verify')) {
      assert.deepEqual(init.json, {
        challengeId: challenge.challengeId,
        proof: { signature: 'test-signature' }
      })
      return { data: { token: `token-${signatures}` } }
    }
    requests += 1
    assert.equal(url.pathname, '/proxy/1click/v0/status/owner')
    assert.equal(url.searchParams.get('depositAddress'), order.depositAddress)
    assert.equal(url.searchParams.get('depositMemo'), order.depositMemo)
    if (init.headers.Authorization === `Bearer ${rejectToken}`) throw new FetchHttpError(401, '')
    if (failStatus === 'timeout') throw new FetchTimeoutError(15_000)
    if (failStatus !== null) throw new FetchHttpError(failStatus, '')
    return { status: 'SUCCESS' }
  }

  const client = (locked = false) =>
    new OneClickStatusClient({
      tokens,
      now: () => currentTime,
      request,
      resolveSigner: async () =>
        locked
          ? null
          : async input => {
              assert.equal(input.message, message)
              signatures += 1
              return { signature: 'test-signature' }
            }
    })
  return {
    client,
    signatures: () => signatures,
    requests: () => requests,
    reject: token => {
      rejectToken = token
    },
    fail: status => {
      failStatus = status
    },
    advance: delay => {
      currentTime += delay
    }
  }
}

test('1Click order status reuses one proof across concurrent orders and starts locked with a stored token', async () => {
  const harness = fixture()
  const client = harness.client()
  const outcomes = await Promise.all(Array.from({ length: 4 }, () => client.query(scope, order)))
  assert.deepEqual(
    outcomes,
    Array.from({ length: 4 }, () => ({ status: 'SUCCESS' }))
  )
  assert.equal(harness.signatures(), 1)
  const locked = harness.client(true)
  assert.deepEqual(await locked.query(scope, order), { status: 'SUCCESS' })
  for (const other of [
    { ...scope, network: 'testnet' },
    { ...scope, walletId: 'wallet-2' },
    { ...scope, accountId: 'account-2' },
    { ...scope, endpoint: 'https://another.test/proxy/1click/v0' },
    { ...scope, viewer: { ...scope.viewer, walletAddress: `0x${'b'.repeat(40)}` } }
  ])
    assert.equal(await locked.query(other, order), null)
  assert.equal(harness.signatures(), 1)
})

test('1Click replaces a rejected token once without re-signing for missing orders or service downtime', async () => {
  const harness = fixture()
  const client = harness.client()
  await client.query(scope, order)
  harness.reject('token-1')
  assert.deepEqual(await client.query(scope, order), { status: 'SUCCESS' })
  assert.equal(harness.signatures(), 2)
  harness.fail(404)
  assert.equal(await client.query(scope, order, { requireAuthorization: true }), null)
  for (const failure of [503, 'timeout']) {
    harness.fail(failure)
    assert.equal(await client.query(scope, order, { requireAuthorization: true }), null)
    const requests = harness.requests()
    assert.equal(await client.query(scope, order), null)
    assert.equal(harness.requests(), requests)
    harness.advance(31_000)
    harness.fail(null)
    assert.deepEqual(await client.query(scope, order), { status: 'SUCCESS' })
  }
  assert.equal(harness.signatures(), 2)
})

test('1Click polls with explicit device authorization without invoking the device again', async () => {
  const harness = fixture()
  const client = harness.client(true)
  const signedChallenges = []
  assert.equal(await client.query(scope, order), null)
  assert.equal(
    await client.authorizeOwner(scope, async input => {
      signedChallenges.push(input.message)
      return { signature: 'test-signature' }
    }),
    true
  )
  assert.deepEqual(await harness.client(true).query(scope, order), { status: 'SUCCESS' })
  harness.reject('token-0')
  await assert.rejects(client.query(scope, order, { requireAuthorization: true }), /authorization/)
  assert.equal(await client.query(scope, order), null)
  assert.deepEqual(signedChallenges, [message])
})

test('1Click signs only the documented challenge and decodes a NEAR nonce without rewriting the message', () => {
  const withMessage = value => ({ data: { ...challenge, signingInput: { message: value } } })
  assert.throws(() => parseOneClickChallenge(withMessage(`${message}\nTransfer funds`), 'evm', now))
  assert.throws(() => parseOneClickChallenge({ data: challenge }, 'evm', now + 60_000))
  const nonce = new Uint8Array(32).fill(7)
  const near = parseOneClickChallenge(
    {
      data: {
        ...challenge,
        signingMethod: 'NEP-413',
        signingInput: {
          message: statement,
          recipient: 'rhea.near',
          nonce: Buffer.from(nonce).toString('base64')
        }
      }
    },
    'near',
    now
  )
  assert.equal(near.message, statement)
  assert.equal(near.near.recipient, 'rhea.near')
  assert.deepEqual(near.near.nonce, nonce)
})

test('nearOneClickSigningAccount resolves NEAR main and incognito 1Click viewers', () => {
  const mainNear = '90b10ce55cb9e2661d50ffcaf6345473401155f9fb5bda4394dd00f712084f9b'
  const peaNear = '332366d9139684925fc844cf81a4af07bdf770c4d0f83b5b3ae7e407cdd65ff5'
  assert.equal(
    nearOneClickSigningAccount({
      mainAccountId: mainNear,
      peaAddress: peaNear,
      walletAddress: peaNear
    }),
    'incognito'
  )
  assert.equal(
    nearOneClickSigningAccount({
      mainAccountId: mainNear,
      peaAddress: peaNear,
      walletAddress: mainNear
    }),
    'main'
  )
  assert.equal(
    nearOneClickSigningAccount({
      mainAccountId: mainNear,
      peaAddress: peaNear,
      walletAddress: 'aa'.repeat(32)
    }),
    null
  )
  assert.equal(
    nearOneClickSigningAccount({
      mainAccountId: mainNear,
      peaAddress: mainNear,
      walletAddress: 'bb'.repeat(32)
    }),
    null
  )
})

test('1Click unsupported_wallet_type ends the order instead of leaving it pending', async context => {
  const tokens = {
    read: async () => 'token',
    write: async () => {},
    invalidate: async () => {}
  }
  context.mock.method(globalThis, 'fetch', async url => {
    assert.equal(url.pathname, '/proxy/1click/v0/status/owner')
    return Response.json({ code: 'unsupported_wallet_type' }, { status: 400 })
  })
  const rejected = new OneClickStatusClient({
    tokens,
    now: () => now,
    resolveSigner: async () => async () => ({ signature: 'sig' })
  })
  assert.deepEqual(await rejected.query(scope, order), {
    status: 'FAILED',
    code: 'unsupported_wallet_type'
  })

  const unsigned = new OneClickStatusClient({
    tokens: { read: async () => null, write: async () => {}, invalidate: async () => {} },
    now: () => now,
    request: async () => {
      throw new Error('should not request')
    },
    resolveSigner: async () => {
      throw new OneClickUnsupportedWalletError()
    }
  })
  assert.deepEqual(await unsigned.query(scope, order), {
    status: 'FAILED',
    code: 'unsupported_wallet_type'
  })

  const other = new OneClickStatusClient({
    tokens,
    now: () => now,
    request: async () => {
      throw new FetchHttpError(400, 'Bad Request', 'quote expired')
    },
    resolveSigner: async () => async () => ({ signature: 'sig' })
  })
  await assert.rejects(() => other.query(scope, order), FetchHttpError)
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { validateVerifiedPublishedProvenance } from '../../../scripts/sdk-package-check.mjs'
import {
  ZcashAPI,
  detectProvider,
  getNoirWallet,
  getZcashProvider,
  isNoirWalletInstalled,
  verifyMessageSignature
} from '../dist/index.mjs'

test('provider discovery handles server and uninstalled environments', async () => {
  const previousWindow = globalThis.window
  try {
    delete globalThis.window
    assert.equal(getNoirWallet(), null)
    assert.equal(getZcashProvider(), null)
    assert.equal(isNoirWalletInstalled(), false)
    await assert.rejects(detectProvider(), /window is undefined/)

    globalThis.window = { addEventListener() {} }
    assert.equal(getNoirWallet(), null)
    assert.equal(getZcashProvider(), null)
    await assert.rejects(detectProvider(0), /Noir Wallet is not installed/)
  } finally {
    if (previousWindow === undefined) delete globalThis.window
    else globalThis.window = previousWindow
  }
})

test('V1 single-account responses retain the multi-account SDK contract', async () => {
  const legacyAddress = { transparent: 't-legacy', shielded: 'zs-legacy' }
  const legacyBalance = { transparent: '1.0', shielded: '2.0', total: '3.0' }
  const requested = []
  const provider = {
    async request(args) {
      requested.push(args)
      if (args.method === 'zcash_requestAccounts') return legacyAddress
      if (args.method === 'zcash_getBalance') return legacyBalance
      throw new Error(`Unexpected method: ${args.method}`)
    },
    on() {},
    async disconnect() {}
  }
  const api = new ZcashAPI(provider)

  assert.deepEqual(await api.connect(), {
    ...legacyAddress,
    accounts: [
      {
        id: 'current',
        label: 'Current Account',
        walletId: '',
        accountId: '',
        addresses: legacyAddress
      }
    ]
  })
  assert.deepEqual(await api.getBalance(), {
    ...legacyBalance,
    accounts: [
      {
        id: 'current',
        walletId: '',
        accountId: '',
        balance: legacyBalance,
        synced: true
      }
    ]
  })
  assert.deepEqual(requested, [
    { method: 'zcash_requestAccounts' },
    { method: 'zcash_getBalance', params: [] }
  ])
})

test('Zcash address reads keep each default Bonsai address without exposing keys', async () => {
  const primary = { transparent: 't-first', shielded: 'zs-first', bonsai: 'tu1' + 'q'.repeat(88) }
  const other = { transparent: 't-second', shielded: 'zs-second', bonsai: 'tu1' + 'p'.repeat(88) }
  const account = { id: 'wallet:1', label: 'Second', walletId: 'wallet', accountId: '1' }
  const response = { ...primary, pubkey: 'not-for-address-reads' }
  const api = new ZcashAPI({
    async request({ method }) {
      if (method === 'zcash_requestAccounts' || method === 'zcash_getAddresses') return response
      if (method === 'zcash_getAccounts') {
        return {
          ...response,
          accounts: [
            { ...account, id: 'wallet:0', accountId: '0', label: 'First', addresses: response },
            { ...account, addresses: { ...other, pubkey: 'also-private' } }
          ]
        }
      }
      throw new Error(`Unexpected method: ${method}`)
    },
    on() {},
    async disconnect() {}
  })

  const { accounts, ...connected } = await api.connect()
  assert.deepEqual(connected, primary)
  assert.deepEqual(accounts[0].addresses, primary)
  const { accounts: restored, ...active } = await api.getAccounts()
  assert.deepEqual(active, primary)
  assert.deepEqual(restored[0].addresses, primary)
  assert.deepEqual(restored[1], { ...account, addresses: other })
  assert.deepEqual(await api.getAddresses(), primary)
})

test('disconnection and request rejection reach callers unchanged', async () => {
  const rejected = new Error('User rejected the request')
  const api = new ZcashAPI({
    async request({ method }) {
      if (method === 'zcash_getAccounts') return null
      throw rejected
    },
    on() {},
    async disconnect() {}
  })

  assert.equal(await api.getAccounts(), null)
  await assert.rejects(api.connect(), error => error === rejected)
  await assert.rejects(api.getBalance(), error => error === rejected)
})

test('Bonsai shielding cannot fall back to an older wallet shielding transparent funds', async () => {
  const unsupported = Object.assign(new Error('Unsupported method'), { code: 4200 })
  const requests = []
  const api = new ZcashAPI({
    async request(request) {
      requests.push(request)
      if (request.method === 'zcash_shieldFunds') return 'transparent-txid'
      throw unsupported
    }
  })
  assert.equal(await api.shieldFunds(), 'transparent-txid')
  assert.equal(await api.shieldFunds({ fundingSource: 'transparent' }), 'transparent-txid')
  await assert.rejects(api.shieldFunds({ fundingSource: 'bonsai' }), error => error === unsupported)
  await assert.rejects(api.shieldFunds({ fundingSource: 'shielded' }), /Unsupported/)
  await assert.rejects(api.shieldFunds({ fundingSource: 'bonsai', amount: '1' }), /fundingSource/)
  assert.deepEqual(requests, [
    { method: 'zcash_shieldFunds' },
    { method: 'zcash_shieldFunds' },
    { method: 'zcash_shieldBonsaiFunds' }
  ])
})

test('Max and send preserve the chosen source and exclude unsupported Bonsai requests', async () => {
  const requests = []
  const api = new ZcashAPI({
    async request(request) {
      requests.push(request)
      return request.method === 'zcash_getMaxTransfer' ? { maxAmount: '1', fee: '0.001' } : 'txid'
    }
  })
  const fromBonsai = { to: 'u1-recipient', fundingSource: 'bonsai' }
  const toBonsai = { to: 'tu1' + 'q'.repeat(88), fundingSource: 'shielded' }
  const toTestnetBonsai = { to: 'tutest1' + 'q'.repeat(88), fundingSource: 'transparent' }
  for (const transfer of [fromBonsai, toBonsai, toTestnetBonsai]) {
    const { maxAmount } = await api.getMaxTransfer(transfer)
    await api.sendTransaction({ ...transfer, amount: maxAmount })
    assert.deepEqual(requests.splice(0), [
      { method: 'zcash_getMaxTransfer', params: [transfer] },
      { method: 'zcash_sendTransaction', params: [{ ...transfer, amount: '1' }] }
    ])
    await assert.rejects(api.getMaxTransfer({ ...transfer, memo: 'private' }), /memo/)
    await assert.rejects(api.sendTransaction({ ...transfer, amount: '1', memo: 'private' }), /memo/)
  }
  await assert.rejects(api.getMaxTransfer({ ...fromBonsai, feeTier: 'fast' }), /fixed/)
  await assert.rejects(api.getMaxTransfer({ ...fromBonsai, to: 'textest1-recipient' }), /TEX/)
  await assert.rejects(
    api.sendTransaction({ ...fromBonsai, to: 'tex1-recipient', amount: '1' }),
    /TEX/
  )
  assert.deepEqual(requests, [])
})

test('Bonsai signing never falls back to a transparent request or a silent key read', async () => {
  const unsupported = Object.assign(new Error('Unsupported method'), { code: 4200 })
  const requests = []
  const api = new ZcashAPI({
    async request(request) {
      requests.push(request)
      if (request.method === 'zcash_signBonsaiMessage') throw unsupported
      return { signingMode: 'current' }
    }
  })
  const message = 'Café\nSignature test'
  await assert.rejects(
    api.signMessage(message, { signingMode: 'bonsai' }),
    error => error === unsupported
  )
  await assert.rejects(api.getPublicKey({ signingMode: 'bonsai' }), /Unsupported/)
  await assert.rejects(api.signMessage(message, { signingMode: 'unknown' }), /Unsupported/)
  assert.deepEqual(requests, [{ method: 'zcash_signBonsaiMessage', params: [message] }])

  for (const signingMode of ['current', 'derived', 'legacy_index0']) {
    const options = signingMode === 'current' ? undefined : { signingMode }
    await api.signMessage(message, options)
    await api.getPublicKey(options)
    assert.deepEqual(requests.slice(-2), [
      { method: 'zcash_signMessage', params: [message, { signingMode }] },
      { method: 'zcash_getPublicKey', params: [{ signingMode }] }
    ])
  }
})

test('Bonsai signing requires an unambiguous network, identity and wire encoding', async () => {
  const response = {
    signingMode: 'bonsai',
    algorithm: 'bonsai',
    signatureEncoding: 'base64',
    network: 'mainnet',
    address: 'tu1' + 'q'.repeat(88),
    pubkey: 'af'.repeat(40),
    signature: Buffer.alloc(7812, 251).toString('base64')
  }
  const sign = result =>
    new ZcashAPI({ request: async () => result }).signMessage('test', {
      signingMode: 'bonsai'
    })
  assert.deepEqual(await sign(response), response)
  const testnet = { ...response, network: 'testnet', address: 'tutest1' + 'q'.repeat(88) }
  assert.deepEqual(await sign(testnet), testnet)
  for (const invalid of [
    { signingMode: 'current' },
    { algorithm: 'ecdsa-secp256k1' },
    { signatureEncoding: 'hex' },
    { network: 'testnet' },
    { network: undefined },
    { address: 't1-transparent' },
    { originAddress: 't1-transparent' },
    { pubkey: 'gg'.repeat(40) },
    { signature: response.signature.slice(4) },
    { signature: response.signature.replaceAll('+', '-') }
  ]) {
    await assert.rejects(sign({ ...response, ...invalid }), /Invalid Bonsai/)
  }
})

test('verifies a signed UTF-8 Zcash message', () => {
  // Fixed vector signed with private key 0x01 repeated 32 times using the Rust signer format.
  const signature =
    '1b879a522ea3afb78470ddbe3d20e921626bf7787d3591b9d891adb59d1f0824ec7ac4a3de3498476ec310aeb275fbfc86e22f48af0f9f76e4205efc35020869f8'
  const pubkey =
    '041b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f70beaf8f588b541507fed6a642c5ab42dfdf8120a7f639de5122d47a69a8e8d1'

  assert.equal(verifyMessageSignature({ message: 'Café', signature, pubkey }).valid, true)
  assert.equal(verifyMessageSignature({ message: 'Cafe', signature, pubkey }).valid, false)
})

test('npm-verified provenance must bind the signer and accepted build', async () => {
  const metadata = {
    version: '0.1.9',
    sourceSha: 'a'.repeat(40),
    workflowSha: 'b'.repeat(40),
    runId: 123,
    runAttempt: 2,
    integrity: `sha512-${Buffer.alloc(64, 7).toString('base64')}`
  }
  const statement = {
    predicateType: 'https://slsa.dev/provenance/v1',
    subject: [
      {
        name: 'pkg:npm/%40noir-wallet/sdk@0.1.9',
        digest: { sha512: Buffer.alloc(64, 7).toString('hex') }
      }
    ],
    predicate: {
      buildDefinition: {
        externalParameters: {
          workflow: {
            repository: 'https://github.com/NoirWallet/noir-wallet',
            path: '.github/workflows/publish-sdk.yml',
            ref: 'refs/heads/main'
          }
        },
        resolvedDependencies: [
          {
            uri: 'git+https://github.com/NoirWallet/noir-wallet@refs/heads/main',
            digest: { gitCommit: metadata.workflowSha }
          }
        ]
      },
      runDetails: {
        metadata: {
          invocationId: 'https://github.com/NoirWallet/noir-wallet/actions/runs/123/attempts/3'
        }
      }
    }
  }
  const auditFor = value => ({
    verified: [
      {
        name: '@noir-wallet/sdk',
        version: metadata.version,
        registry: 'https://registry.npmjs.org/',
        attestations: { url: 'https://registry.npmjs.org/-/npm/v1/attestations/example' },
        attestationBundles: [
          {
            predicateType: 'https://slsa.dev/provenance/v1',
            bundle: {
              dsseEnvelope: { payload: Buffer.from(JSON.stringify(value)).toString('base64') }
            }
          }
        ]
      }
    ]
  })

  const tufCachePath = '/isolated/sigstore-tuf'
  const verifyBundle = async (bundle, options) => {
    assert.equal(
      bundle.dsseEnvelope.payload,
      auditFor(statement).verified[0].attestationBundles[0].bundle.dsseEnvelope.payload
    )
    assert.deepEqual(options, {
      certificateIdentityURI:
        'https://github.com/NoirWallet/noir-wallet/.github/workflows/publish-sdk.yml@refs/heads/main',
      certificateIssuer: 'https://token.actions.githubusercontent.com',
      tufCachePath
    })
  }
  await assert.doesNotReject(
    validateVerifiedPublishedProvenance(auditFor(statement), metadata, verifyBundle, tufCachePath)
  )
  await assert.rejects(
    validateVerifiedPublishedProvenance(
      auditFor(statement),
      metadata,
      async () => {
        throw new Error('certificate identity mismatch')
      },
      tufCachePath
    ),
    /certificate identity mismatch/
  )
  const wrongSource = structuredClone(statement)
  wrongSource.predicate.buildDefinition.resolvedDependencies[0].digest.gitCommit =
    metadata.sourceSha
  await assert.rejects(
    validateVerifiedPublishedProvenance(
      auditFor(wrongSource),
      metadata,
      async () => {},
      tufCachePath
    ),
    /workflow commit/
  )

  const wrongRun = structuredClone(statement)
  wrongRun.predicate.runDetails.metadata.invocationId =
    'https://github.com/NoirWallet/noir-wallet/actions/runs/124/attempts/3'
  await assert.rejects(
    validateVerifiedPublishedProvenance(auditFor(wrongRun), metadata, async () => {}, tufCachePath),
    /run identity/
  )

  const wrongSubject = structuredClone(statement)
  wrongSubject.subject[0].digest.sha512 = 'f'.repeat(128)
  await assert.rejects(
    validateVerifiedPublishedProvenance(
      auditFor(wrongSubject),
      metadata,
      async () => {},
      tufCachePath
    ),
    /subject/
  )

  await assert.rejects(
    validateVerifiedPublishedProvenance({ verified: [] }, metadata, async () => {}, tufCachePath),
    /npm-verified/
  )
})

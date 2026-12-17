import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import test from 'node:test'
import { verifyMessage } from '@noir-wallet/zcash-verify'

const mainnet = JSON.parse(readFileSync(new URL('fixtures/mainnet.json', import.meta.url)))
const testnet = JSON.parse(readFileSync(new URL('fixtures/testnet.json', import.meta.url)))
const ecdsa = {
  algorithm: 'ecdsa-secp256k1',
  network: 'mainnet',
  message: 'Café',
  address: 't1Uy2cPMA3p5WDggEA1b32PwaaB2nfDssvp',
  signature:
    '1b879a522ea3afb78470ddbe3d20e921626bf7787d3591b9d891adb59d1f0824ec7ac4a3de3498476ec310aeb275fbfc86e22f48af0f9f76e4205efc35020869f8'
}

test('ECDSA requires a matching network and address even without an expected public key', async () => {
  const pubkey =
    '041b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f70beaf8f588b541507fed6a642c5ab42dfdf8120a7f639de5122d47a69a8e8d1'
  assert.deepEqual(await verifyMessage(ecdsa), { valid: true })
  assert.deepEqual(await verifyMessage({ ...ecdsa, pubkey }), { valid: true })
  for (const change of [
    { network: undefined },
    { network: 'testnet' },
    { address: '' },
    { address: undefined, pubkey },
    { address: mainnet.address, pubkey },
    { pubkey: '' },
    { pubkey: pubkey.slice(0, -1) + '2' },
    { algorithm: 'bonsai', pubkey },
    { algorithm: undefined }
  ]) {
    assert.deepEqual(await verifyMessage({ ...ecdsa, ...change }), { valid: false })
  }
})

test('Bonsai initialization errors reject, then concurrent mainnet and testnet checks recover', async context => {
  const compile = context.mock.method(WebAssembly, 'compile')
  compile.mock.mockImplementationOnce(async () => {
    throw new Error('WASM unavailable')
  })
  await assert.rejects(verifyMessage(mainnet), /WASM unavailable/)
  assert.deepEqual(await Promise.all([verifyMessage(mainnet), verifyMessage(testnet)]), [
    { valid: true },
    { valid: true }
  ])
  const commonjs = createRequire(import.meta.url)('@noir-wallet/zcash-verify')
  assert.deepEqual(await commonjs.verifyMessage(mainnet), { valid: true })
  assert.equal(compile.mock.callCount(), 2)
})

test('Bonsai binds the exact UTF-8 message, algorithm, public key, network and address', async () => {
  const first = testnet.signature[0] === 'A' ? 'B' : 'A'
  for (const change of [
    { message: testnet.message.normalize('NFC') },
    { algorithm: 'ecdsa-secp256k1' },
    { algorithm: 'unknown' },
    { network: 'mainnet' },
    { network: 'test' },
    { address: mainnet.address },
    { pubkey: mainnet.pubkey },
    { pubkey: undefined },
    { signature: first + testnet.signature.slice(1) },
    { signature: '!' + testnet.signature.slice(1) }
  ]) {
    assert.deepEqual(await verifyMessage({ ...testnet, ...change }), { valid: false })
  }
})

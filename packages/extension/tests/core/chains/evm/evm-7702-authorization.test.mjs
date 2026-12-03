import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { expect } from '@playwright/test'
import { hashAuthorization, recoverAuthorizationAddress } from 'viem/utils'

import { EVM_GAS_PAYMENT_PROTOCOL } from '../../../../src/config/evm-gas-payment.ts'
import { parseSigningCommandId } from '../../../../src/core/keyring/ports/signing.ts'
import { signEvm7702Authorization } from '../../../../src/infrastructure/keyring/multichain/evm-7702-authorization.ts'
import {
  adaptPreparedSigning,
  adaptSignedResult
} from '../../../../src/infrastructure/keyring/multichain/signing-adapter.ts'

const DELEGATE = EVM_GAS_PAYMENT_PROTOCOL.delegate
const ADDRESS = '0x9858EfFD232B4033E47d90003D41EC34EcaEda94'
const CHAIN_ID = 'eip155:84532'
const SIGNING_HASH = `0x${'ab'.repeat(32)}`
const MNEMONIC =
  'abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon abandon about'

const account = Object.freeze({
  accountId: `${CHAIN_ID}:${ADDRESS}`,
  address: ADDRESS,
  derivationPath: "m/44'/60'/0'/0/0",
  publicKey: `0x02${'11'.repeat(32)}`,
  curve: 'secp256k1',
  addressScheme: 'evm',
  derivationScheme: 'bip44'
})

function preparedRaw(delegate = DELEGATE) {
  return {
    requestId: 1,
    account,
    signingHash: SIGNING_HASH,
    summary: {
      chainId: CHAIN_ID,
      numericChainId: '84532',
      from: ADDRESS,
      delegate,
      nonce: '0',
      description: 'EIP-7702 authorization.'
    }
  }
}

function payload(delegate = DELEGATE) {
  return {
    kind: 'evm-7702-authorization',
    chainId: CHAIN_ID,
    addressIndex: 0,
    delegate,
    nonce: '0'
  }
}

function signedRaw(yParity, v = yParity) {
  return {
    summary: {
      chainId: CHAIN_ID,
      numericChainId: '84532',
      from: ADDRESS,
      delegate: DELEGATE,
      nonce: '7',
      description: 'EIP-7702 authorization.'
    },
    signingHash: SIGNING_HASH,
    yParity,
    v,
    r: `0x${'11'.repeat(32)}`,
    s: `0x${'22'.repeat(32)}`
  }
}

function request(delegateAddress) {
  return {
    chainRef: CHAIN_ID,
    delegateAddress,
    nonce: 0n,
    walletId: 'key-domain:7702-test',
    accountId: 'account:7702-test',
    address: ADDRESS,
    addressIndex: 0
  }
}

test('maps EIP-7702 yParity 0/1 and rejects a substituted delegate', async () => {
  const commandId = parseSigningCommandId('signing-command:7702')
  const prepared = await adaptPreparedSigning(preparedRaw(), payload(), commandId, 1_800_000_000_000)
  expect(prepared.prepared.summary).toMatchObject({
    schema: 'evm.7702-authorization.v1',
    fields: { delegate: DELEGATE, from: ADDRESS, nonce: '0' }
  })
  await expect(
    adaptPreparedSigning(
      preparedRaw('0x0000000000000000000000000000000000000000'),
      payload(),
      commandId,
      1_800_000_000_000
    )
  ).rejects.toThrow(/does not match/)

  for (const yParity of [0, 1]) {
    const signed = adaptSignedResult('evm-7702-authorization', signedRaw(yParity), account)
    expect(signed.kind).toBe('signature')
    const mapped = JSON.parse(signed.signature.value)
    expect(mapped.yParity).toBe(yParity)
    expect(mapped.v).toBe(yParity)
    expect(mapped.yParity === 0 || mapped.yParity === 1).toBe(true)
    expect(mapped.r).toMatch(/^0x[0-9a-f]{64}$/)
    expect(mapped.s).toMatch(/^0x[0-9a-f]{64}$/)
  }
  expect(() => adaptSignedResult('evm-7702-authorization', signedRaw(27), account)).toThrow(/yParity/)
  expect(() => adaptSignedResult('evm-7702-authorization', signedRaw(0, 1), account)).toThrow(
    /parity/
  )

  await expect(
    signEvm7702Authorization(request('0x0000000000000000000000000000000000000000'))
  ).rejects.toThrow(/rejected/)
  await expect(
    signEvm7702Authorization(request('0x1111111111111111111111111111111111111111'))
  ).rejects.toThrow(/rejected/)
  await expect(signEvm7702Authorization({ ...request(DELEGATE), chainRef: 'eip155:0' })).rejects.toThrow(
    /rejected/
  )
  await expect(
    signEvm7702Authorization({ ...request(DELEGATE), nonce: (1n << 64n) - 1n })
  ).rejects.toThrow(/rejected/)
})

test('prepares and confirms an EIP-7702 authorization in the generated package', async () => {
  const wasmBytes = await readFile(
    fileURLToPath(
      new URL(
        '../../../../src/infrastructure/generated/wasm/multichain/wallet_wasm_bg.wasm',
        import.meta.url
      )
    )
  )
  const { default: init, WalletEngine } = await import(
    '../../../../src/infrastructure/generated/wasm/multichain/wallet_wasm.js'
  )
  await init({ module_or_path: wasmBytes })
  const engine = new WalletEngine()
  let sessionId = 0
  try {
    const info = engine.coreInfo()
    expect(info.apiVersion).toBe(5)
    expect(info.capabilities).toContain('evm.7702.authorization.sign')
    const vault = engine.importWallet(MNEMONIC, 'multichain-e2e-password', '')
    sessionId = engine.unlock(vault, 'multichain-e2e-password').sessionId
    const prepared = engine.prepareEvm7702Authorization(sessionId, CHAIN_ID, 0, {
      chainId: '84532',
      delegate: DELEGATE,
      nonce: '0'
    })
    expect(prepared.summary.from).toBe(ADDRESS)
    expect(prepared.summary.delegate.toLowerCase()).toBe(DELEGATE.toLowerCase())
    expect(prepared.summary.numericChainId).toBe('84532')
    expect(prepared.signingHash).toMatch(/^0x[0-9a-f]{64}$/)
    const signed = engine.confirmEvm7702Authorization(sessionId, prepared.requestId)
    expect(signed.yParity === 0 || signed.yParity === 1).toBe(true)
    expect(signed.v).toBe(signed.yParity)
    expect(signed.r).toMatch(/^0x[0-9a-f]{64}$/)
    expect(signed.s).toMatch(/^0x[0-9a-f]{64}$/)
    expect(signed.signingHash).toBe(prepared.signingHash)
    const authorization = {
      chainId: 84532,
      address: DELEGATE,
      nonce: 0
    }
    expect(signed.signingHash.toLowerCase()).toBe(hashAuthorization(authorization).toLowerCase())
    const recovered = await recoverAuthorizationAddress({
      authorization: {
        ...authorization,
        yParity: signed.yParity,
        r: signed.r,
        s: signed.s
      }
    })
    expect(recovered).toBe(ADDRESS)
  } finally {
    if (sessionId !== 0) engine.lock(sessionId)
    engine.free()
  }
})

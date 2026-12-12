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
const MNEMONIC = 'test test test test test test test test test test test junk'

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
      from: ADDRESS,
      delegateAddress: delegate,
      nonce: '0'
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

function signedRaw(yParity) {
  return {
    signingHash: SIGNING_HASH,
    eip7702Auth: {
      chainId: '0x14a34',
      address: DELEGATE,
      nonce: '0x7',
      yParity,
      r: `0x${'11'.repeat(32)}`,
      s: `0x${'22'.repeat(32)}`
    }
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
  const prepared = await adaptPreparedSigning(
    preparedRaw(),
    payload(),
    commandId,
    1_800_000_000_000
  )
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
    const signed = adaptSignedResult(
      'evm-7702-authorization',
      signedRaw(yParity === 1 ? '0x01' : '0x00'),
      account
    )
    expect(signed.kind).toBe('signature')
    const mapped = JSON.parse(signed.signature.value)
    expect(mapped.chainId).toBe(84532)
    expect(mapped.nonce).toBe(7)
    expect(mapped.yParity).toBe(yParity)
    expect(mapped.v).toBe(yParity)
    expect(mapped.yParity === 0 || mapped.yParity === 1).toBe(true)
    expect(mapped.r).toMatch(/^0x[0-9a-f]{64}$/)
    expect(mapped.s).toMatch(/^0x[0-9a-f]{64}$/)
  }
  expect(() => adaptSignedResult('evm-7702-authorization', signedRaw(27), account)).toThrow(
    /yParity/
  )
  expect(() => adaptSignedResult('evm-7702-authorization', signedRaw(28), account)).toThrow(
    /yParity/
  )
  expect(() => adaptSignedResult('evm-7702-authorization', signedRaw('0x0'), account)).toThrow(
    /yParity/
  )

  await expect(
    signEvm7702Authorization(request('0x0000000000000000000000000000000000000000'))
  ).rejects.toThrow(/rejected/)
  await expect(
    signEvm7702Authorization(request('0x1111111111111111111111111111111111111111'))
  ).rejects.toThrow(/rejected/)
  await expect(
    signEvm7702Authorization({ ...request(DELEGATE), chainRef: 'eip155:0' })
  ).rejects.toThrow(/rejected/)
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
  const { default: init, WalletEngine } =
    await import('../../../../src/infrastructure/generated/wasm/multichain/wallet_wasm.js')
  await init({ module_or_path: wasmBytes })
  const engine = new WalletEngine()
  let sessionId = 0
  try {
    const info = engine.coreInfo()
    expect(info.apiVersion).toBe(8)
    expect(info.capabilities).toContain('evm_eip7702_authorization')
    const vault = engine.importWallet(MNEMONIC, 'multichain-e2e-password', '')
    sessionId = engine.unlock(vault, 'multichain-e2e-password').sessionId
    const delegateAddress = '0x9EBfd79Af53A4BC71EF5387DF4b075c60E2D9A8A'
    const signingHash = '0x677325cc3192235d5feffba4ef73db3a0f9835458b6a121621e5ba9d6a483443'
    const prepared = engine.prepareEvmAuthorization(sessionId, 'eip155:1', 1, {
      chainId: '1',
      delegateAddress: '0x9ebfd79af53a4bc71ef5387df4b075c60e2d9a8a',
      nonce: '0'
    })
    expect(prepared.account.address).toBe('0x70997970C51812dc3A010C7d01b50e0d17dc79C8')
    expect(prepared.summary).toEqual({
      chainId: 'eip155:1',
      from: '0x70997970C51812dc3A010C7d01b50e0d17dc79C8',
      delegateAddress,
      nonce: '0'
    })
    expect(prepared.signingHash).toBe(signingHash)
    expect(() =>
      engine.prepareEvmAuthorization(sessionId, 'eip155:0', 1, {
        chainId: '0',
        delegateAddress,
        nonce: '0'
      })
    ).toThrow()
    const signed = engine.confirmEvmAuthorization(sessionId, prepared.requestId)
    expect(signed).toEqual({
      signingHash,
      eip7702Auth: {
        chainId: '0x1',
        address: delegateAddress,
        nonce: '0x0',
        yParity: '0x01',
        r: '0x4f65f5d35103a79aee1d2841ccf8eccb18ee2c6d2696e6204cfdd1c95c334187',
        s: '0x248fdf7e2c921445e1ca26e880027a75544882d4aae6adb92f5b6c9d355bba34'
      }
    })
    const authorization = {
      chainId: 1,
      address: delegateAddress,
      nonce: 0
    }
    expect(signed.signingHash).toBe(hashAuthorization(authorization))
    const recovered = await recoverAuthorizationAddress({
      authorization: {
        ...authorization,
        yParity: 1,
        r: signed.eip7702Auth.r,
        s: signed.eip7702Auth.s
      }
    })
    expect(recovered).toBe('0x70997970C51812dc3A010C7d01b50e0d17dc79C8')
  } finally {
    if (sessionId !== 0) engine.lock(sessionId)
    engine.free()
  }
})

import assert from 'node:assert/strict'
import test from 'node:test'
import { concat, hashTypedData, keccak256, verifyMessage, verifyTypedData } from 'viem'
import { privateKeyToAccount } from 'viem/accounts'
import { mapEvmMessageSigningError } from '../../../src/background/dapp/evm/evm-dapp-handler.ts'
import { Eip1193ProviderError, toEip1193ErrorShape } from '../../../src/core/dapp/eip1193.ts'
import {
  formatLedgerEvmSignature,
  ledgerEip712HashApdu,
  ledgerEip712SigningHashes,
  LedgerBlindSigningDisabledError,
  LedgerEthereumDataRejectedError,
  recoverLedgerTypedDataSignature,
  remapLedgerEthereumAppSignFailure,
  resolveLedgerTypedDataSignature
} from '../../../src/lib/ledger/evm-signature.ts'
import {
  evmPersonalSignatureRecovers,
  evmTypedDataSignatureRecovers
} from '../../../src/infrastructure/chains/evm/evm-message-signature.ts'

const SECP256K1_N = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n
const SECP256K1_HALF_N = SECP256K1_N >> 1n
const COW_DIGEST = '0xd779e8727d55052717cdc9c646b34e1559fd2eb0c454de525b95ea7524e0cdbb'
const COW_DOMAIN_HASH = '0x0cbb18dfca28d2ceac8c72a17289168e03c1ad121338f5573e3b0c3255207fc7'
const COW_STRUCT_HASH = '0xffc292c49a6b3077f85f26879c21a3df6b39842e616cafb93099fb881e2fe11f'

const cowOrder = {
  domain: {
    name: 'Gnosis Protocol',
    version: 'v2',
    chainId: 56,
    verifyingContract: '0x9008D19f58AAbD9eD0D60971565AA8510560ab41'
  },
  primaryType: 'Order',
  types: {
    EIP712Domain: [
      { name: 'name', type: 'string' },
      { name: 'version', type: 'string' },
      { name: 'chainId', type: 'uint256' },
      { name: 'verifyingContract', type: 'address' }
    ],
    Order: [
      { name: 'sellToken', type: 'address' },
      { name: 'buyToken', type: 'address' },
      { name: 'receiver', type: 'address' },
      { name: 'sellAmount', type: 'uint256' },
      { name: 'buyAmount', type: 'uint256' },
      { name: 'validTo', type: 'uint32' },
      { name: 'appData', type: 'bytes32' },
      { name: 'feeAmount', type: 'uint256' },
      { name: 'kind', type: 'string' },
      { name: 'partiallyFillable', type: 'bool' },
      { name: 'sellTokenBalance', type: 'string' },
      { name: 'buyTokenBalance', type: 'string' }
    ]
  },
  message: {
    sellToken: '0xa9251ca9de909cb71783723713b21e4233fbf1b1',
    buyToken: '0x8ac76a51cc950d9822d68b83fe1ad97b32cd580d',
    receiver: '0x2a2d3fbf3e63cb94e6ae70ce0863cdd556a4bdfc',
    sellAmount: 500000000000000000n,
    buyAmount: 483019288039226543n,
    validTo: 1797089593,
    appData: '0x8f30f2cac9dc342ac928228d8c437915e4e5515d3745397776fba719f7a1c93d',
    feeAmount: 0n,
    kind: 'sell',
    partiallyFillable: false,
    sellTokenBalance: 'erc20',
    buyTokenBalance: 'erc20'
  }
}

const account = privateKeyToAccount(
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80'
)

function cowSignsAgain(error) {
  return (
    error.code === -32603 ||
    error.code === -32601 ||
    /method not found/i.test(error.message) ||
    /rpc request failed/i.test(error.message)
  )
}

function signatureParts(signature, v = Number.parseInt(signature.slice(130), 16)) {
  return {
    r: signature.slice(0, 66),
    s: `0x${signature.slice(66, 130)}`,
    v
  }
}

function highS(signature) {
  const parts = signatureParts(signature)
  const parity = parts.v >= 27 ? parts.v - 27 : parts.v
  return {
    r: parts.r,
    s: `0x${(SECP256K1_N - BigInt(parts.s)).toString(16).padStart(64, '0')}`,
    v: parity === 0 ? 1 : 0
  }
}

function assertLowRecoverableSignature(signature) {
  const s = BigInt(`0x${signature.slice(66, 130)}`)
  assert.ok(s > 0n && s <= SECP256K1_HALF_N)
  assert.match(signature, /^0x[0-9a-f]{130}$/)
}

test('the Aave CoW order digest is the signed withdraw-and-swap hash', () => {
  assert.equal(hashTypedData(cowOrder), COW_DIGEST)
  const hashes = ledgerEip712SigningHashes(cowOrder)
  assert.equal(hashes.domainHash, COW_DOMAIN_HASH)
  assert.equal(hashes.structHash, COW_STRUCT_HASH)
  assert.equal(keccak256(concat(['0x1901', hashes.domainHash, hashes.structHash])), COW_DIGEST)
})

test('Ledger message signatures canonicalize v and fold s', async () => {
  const typed = await account.signTypedData(cowOrder)
  const personal = await account.signMessage({ message: { raw: COW_DIGEST } })
  for (const signature of [typed, personal]) {
    const parts = signatureParts(signature)
    const parity = parts.v >= 27 ? parts.v - 27 : parts.v
    const kind = signature === typed ? 'typed-data' : 'personal-sign'
    const fromParity = formatLedgerEvmSignature({ ...parts, v: parity }, kind)
    const fromRecovery = formatLedgerEvmSignature({ ...parts, v: parity + 27 }, kind)
    const fromHighS = formatLedgerEvmSignature(highS(signature), kind)
    assert.equal(fromParity, fromRecovery)
    assert.equal(fromHighS, fromParity)
    assertLowRecoverableSignature(fromHighS)
    assert.match(fromHighS, /1[bc]$/)
  }
  const typedSignature = formatLedgerEvmSignature(highS(typed), 'typed-data')
  const personalSignature = formatLedgerEvmSignature(highS(personal), 'personal-sign')
  assert.equal(
    await verifyTypedData({ ...cowOrder, address: account.address, signature: typedSignature }),
    true
  )
  assert.equal(evmTypedDataSignatureRecovers(cowOrder, account.address, typedSignature), true)
  assert.equal(
    await verifyMessage({
      address: account.address,
      message: { raw: COW_DIGEST },
      signature: personalSignature
    }),
    true
  )
  assert.equal(evmPersonalSignatureRecovers(account.address, COW_DIGEST, personalSignature), true)
  const transaction = formatLedgerEvmSignature(highS(typed), 'transaction')
  assertLowRecoverableSignature(transaction)
  assert.match(transaction, /0[01]$/)
})

test('a recovering typed-data signature does not ask the device to sign again', async () => {
  const signed = await account.signTypedData(cowOrder)
  const parts = signatureParts(signed)
  const parity = parts.v >= 27 ? parts.v - 27 : parts.v
  let calls = 0
  const signature = await recoverLedgerTypedDataSignature({
    signature: { ...parts, v: parity },
    typedData: cowOrder,
    address: account.address,
    signHashes: async () => {
      calls += 1
      throw new Error('should not sign hashes')
    }
  })
  assert.equal(calls, 0)
  assert.equal(await verifyTypedData({ ...cowOrder, address: account.address, signature }), true)
})

test('a typed-data signature that does not recover is replaced by one hash signature', async () => {
  const signed = await account.signTypedData(cowOrder)
  const parts = signatureParts(signed)
  const parity = parts.v >= 27 ? parts.v - 27 : parts.v
  let calls = 0
  const signature = await recoverLedgerTypedDataSignature({
    signature: {
      r: `0x${'11'.repeat(32)}`,
      s: `0x${'01'.padStart(64, '0')}`,
      v: 0
    },
    typedData: cowOrder,
    address: account.address,
    signHashes: async () => {
      calls += 1
      return { ...parts, v: parity }
    }
  })
  assert.equal(calls, 1)
  assert.equal(await verifyTypedData({ ...cowOrder, address: account.address, signature }), true)
})

test('a refused hash signature is returned once', async () => {
  const refused = new Error(
    'Security status not satisfied (Canceled by user) (EthAppCommandError/6982)'
  )
  let calls = 0
  await assert.rejects(
    () =>
      recoverLedgerTypedDataSignature({
        signature: {
          r: `0x${'11'.repeat(32)}`,
          s: `0x${'01'.padStart(64, '0')}`,
          v: 0
        },
        typedData: cowOrder,
        address: account.address,
        signHashes: async () => {
          calls += 1
          throw refused
        }
      }),
    error => {
      assert.equal(error, refused)
      return true
    }
  )
  assert.equal(calls, 1)
})

function ethAppStatus(code) {
  const error = new Error(`Condition not satisfied (EthAppCommandError/${code})`)
  Object.defineProperty(error, 'cause', {
    value: { _tag: 'EthAppCommandError', errorCode: code }
  })
  return error
}

test('an Ethereum app 6985 is replaced by one hash signature', async () => {
  const signed = await account.signTypedData(cowOrder)
  const parts = signatureParts(signed)
  const parity = parts.v >= 27 ? parts.v - 27 : parts.v
  const failures = [
    ethAppStatus('6985'),
    new Error('The action was cancelled on your Ledger. Try again and approve it on the device.', {
      cause: { _tag: 'EthAppCommandError', errorCode: '6985' }
    })
  ]
  for (const failure of failures) {
    let calls = 0
    const signature = await resolveLedgerTypedDataSignature({
      typedData: cowOrder,
      address: account.address,
      signClear: async () => {
        throw failure
      },
      signHashes: async () => {
        calls += 1
        return { ...parts, v: parity }
      }
    })
    assert.equal(calls, 1)
    assert.equal(await verifyTypedData({ ...cowOrder, address: account.address, signature }), true)
  }
})

test('a reviewed 6a80 still checks whether blind signing is off', async () => {
  let calls = 0
  let guarded = 0
  await assert.rejects(
    () =>
      resolveLedgerTypedDataSignature({
        typedData: cowOrder,
        address: account.address,
        reviewedPayload: true,
        guardBlindSigning: async () => {
          guarded += 1
          throw new LedgerBlindSigningDisabledError()
        },
        signClear: async () => {
          throw ethAppStatus('6a80')
        },
        signHashes: async () => {
          calls += 1
          throw new Error('hash should not be sent')
        }
      }),
    LedgerBlindSigningDisabledError
  )
  assert.equal(guarded, 1)
  assert.equal(calls, 0)
})

test('a reviewed 6a80 with blind signing on is rejected as invalid data', async () => {
  let calls = 0
  await assert.rejects(
    () =>
      resolveLedgerTypedDataSignature({
        typedData: cowOrder,
        address: account.address,
        reviewedPayload: true,
        guardBlindSigning: async () => {},
        signClear: async () => {
          throw ethAppStatus('6a80')
        },
        signHashes: async () => {
          calls += 1
          throw new Error('hash should not be sent')
        }
      }),
    LedgerEthereumDataRejectedError
  )
  assert.equal(calls, 0)
})

test('a reviewed 6985 stays a device rejection', async () => {
  let guarded = 0
  const failure = ethAppStatus('6985')
  await assert.rejects(
    () =>
      resolveLedgerTypedDataSignature({
        typedData: cowOrder,
        address: account.address,
        reviewedPayload: true,
        guardBlindSigning: async () => {
          guarded += 1
        },
        signClear: async () => {
          throw failure
        },
        signHashes: async () => {
          throw new Error('hash should not be sent')
        }
      }),
    error => {
      assert.equal(error, failure)
      return true
    }
  )
  assert.equal(guarded, 0)
})

test('a transaction 6a80 after sign-transaction still checks blind signing', async () => {
  const failure = new Error('Invalid data (EthAppCommandError/6a80)')
  Object.defineProperty(failure, 'cause', {
    value: { _tag: 'EthAppCommandError', errorCode: '6a80', message: 'Invalid data' }
  })
  let guarded = 0
  await assert.rejects(
    () =>
      remapLedgerEthereumAppSignFailure({
        error: failure,
        reviewedPayload: true,
        guardBlindSigning: async () => {
          guarded += 1
          throw new LedgerBlindSigningDisabledError()
        }
      }),
    LedgerBlindSigningDisabledError
  )
  assert.equal(guarded, 1)
})

test('an unreviewed 6985 does not ask for the hash when blind signing is off', async () => {
  let calls = 0
  await assert.rejects(
    () =>
      resolveLedgerTypedDataSignature({
        typedData: cowOrder,
        address: account.address,
        reviewedPayload: false,
        guardBlindSigning: async () => {
          throw new LedgerBlindSigningDisabledError()
        },
        signClear: async () => {
          throw ethAppStatus('6985')
        },
        signHashes: async () => {
          calls += 1
          throw new Error('hash should not be sent')
        }
      }),
    LedgerBlindSigningDisabledError
  )
  assert.equal(calls, 0)
})

test('a clear-sign cancel does not ask for the hash signature', async () => {
  for (const failure of [
    ethAppStatus('6982'),
    new DOMException('Ledger operation was cancelled', 'AbortError')
  ]) {
    let calls = 0
    await assert.rejects(
      () =>
        resolveLedgerTypedDataSignature({
          typedData: cowOrder,
          address: account.address,
          signClear: async () => {
            throw failure
          },
          signHashes: async () => {
            calls += 1
            throw new Error('should not sign hashes')
          }
        }),
      error => {
        assert.equal(error, failure)
        return true
      }
    )
    assert.equal(calls, 0)
  }
})

test('a hash signature refused with 6985 is not requested again', async () => {
  const blocked = ethAppStatus('6985')
  let calls = 0
  await assert.rejects(
    () =>
      resolveLedgerTypedDataSignature({
        typedData: cowOrder,
        address: account.address,
        signClear: async () => {
          throw blocked
        },
        signHashes: async () => {
          calls += 1
          throw blocked
        }
      }),
    error => {
      assert.equal(error, blocked)
      return true
    }
  )
  assert.equal(calls, 1)
})

test('a hash signature that does not recover after 6985 fails once', async () => {
  let calls = 0
  await assert.rejects(
    () =>
      resolveLedgerTypedDataSignature({
        typedData: cowOrder,
        address: account.address,
        signClear: async () => {
          throw ethAppStatus('6985')
        },
        signHashes: async () => {
          calls += 1
          return {
            r: `0x${'22'.repeat(32)}`,
            s: `0x${'01'.padStart(64, '0')}`,
            v: 1
          }
        }
      }),
    { message: 'Ledger EVM signature does not match the approved request' }
  )
  assert.equal(calls, 1)
})

test('a returned clear signature still asks for one hash when that hash returns 6985', async () => {
  const blocked = ethAppStatus('6985')
  let calls = 0
  await assert.rejects(
    () =>
      resolveLedgerTypedDataSignature({
        typedData: cowOrder,
        address: account.address,
        signClear: async () => ({
          r: `0x${'11'.repeat(32)}`,
          s: `0x${'01'.padStart(64, '0')}`,
          v: 0
        }),
        signHashes: async () => {
          calls += 1
          throw blocked
        }
      }),
    error => {
      assert.equal(error, blocked)
      return true
    }
  )
  assert.equal(calls, 1)
})

test('a second hash signature that still does not recover fails once', async () => {
  let calls = 0
  await assert.rejects(
    () =>
      recoverLedgerTypedDataSignature({
        signature: {
          r: `0x${'11'.repeat(32)}`,
          s: `0x${'01'.padStart(64, '0')}`,
          v: 0
        },
        typedData: cowOrder,
        address: account.address,
        signHashes: async () => {
          calls += 1
          return {
            r: `0x${'22'.repeat(32)}`,
            s: `0x${'01'.padStart(64, '0')}`,
            v: 1
          }
        }
      }),
    { message: 'Ledger EVM signature does not match the approved request' }
  )
  assert.equal(calls, 1)
})

test('Ledger message failures are not the CoW retry code', () => {
  for (const failure of [
    new Error('Ledger EVM signature does not match the approved request'),
    new Error('Condition not satisfied (EthAppCommandError/6985)'),
    new Error('The action was cancelled on your Ledger. Try again and approve it on the device.', {
      cause: { _tag: 'EthAppCommandError', errorCode: '6985' }
    })
  ]) {
    const shape = toEip1193ErrorShape(mapEvmMessageSigningError(failure))
    assert.equal(shape.code, -32000)
    assert.equal(shape.message, 'Unable to sign the reviewed message.')
    assert.equal(cowSignsAgain(shape), false)
  }
})

test('an explicit Ledger rejection stays a user rejection', () => {
  const unavailable = new Eip1193ProviderError(4200, 'Ledger EVM signing is unavailable')
  assert.equal(mapEvmMessageSigningError(unavailable), unavailable)
  const rejectedInWallet = new Eip1193ProviderError(4001, 'User rejected the signature request.')
  assert.equal(mapEvmMessageSigningError(rejectedInWallet), rejectedInWallet)
  for (const failure of [
    new Error('Ledger operation was cancelled'),
    new Error('Ledger request was cancelled'),
    new Error('Ledger signing tab was closed'),
    new DOMException('Ledger operation was cancelled', 'AbortError'),
    new Error('Security status not satisfied (Canceled by user) (EthAppCommandError/6982)')
  ]) {
    const shape = toEip1193ErrorShape(mapEvmMessageSigningError(failure))
    assert.equal(shape.code, 4001)
    assert.equal(shape.message, 'User rejected the signature request.')
    assert.equal(cowSignsAgain(shape), false)
  }
})

test('Ledger EIP-712 hash signing uses the legacy hash APDU', () => {
  const hashes = {
    domainHash: COW_DOMAIN_HASH,
    structHash: COW_STRUCT_HASH
  }
  const apdu = ledgerEip712HashApdu("44'/60'/0'/0/0", hashes.domainHash, hashes.structHash)
  assert.equal(apdu[0], 0xe0)
  assert.equal(apdu[1], 0x0c)
  assert.equal(apdu[2], 0x00)
  assert.equal(apdu[3], 0x00)
  const data = apdu.subarray(5)
  assert.equal(data[0], 5)
  const components = [0x8000002c, 0x8000003c, 0x80000000, 0, 0]
  components.forEach((component, index) => {
    const offset = 1 + index * 4
    assert.equal(data[offset], (component >>> 24) & 0xff)
    assert.equal(data[offset + 1], (component >>> 16) & 0xff)
    assert.equal(data[offset + 2], (component >>> 8) & 0xff)
    assert.equal(data[offset + 3], component & 0xff)
  })
  const hashesAt = 1 + components.length * 4
  const hashBytes = Uint8Array.from(
    Buffer.from(`${hashes.domainHash.slice(2)}${hashes.structHash.slice(2)}`, 'hex')
  )
  assert.deepEqual(data.subarray(hashesAt), hashBytes)
})

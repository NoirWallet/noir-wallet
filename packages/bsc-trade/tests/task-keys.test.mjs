import { test } from 'node:test'
import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from 'node:crypto'
import { expect } from '@playwright/test'
import { privateKeyToAddress } from 'viem/accounts'

import {
  createTaskKeysFile,
  openTaskKeysFile,
  parseTaskKeysAccounts,
  TaskKeysError
} from '@noir-wallet/bsc-trade'

const TASK_SEQUENCE = 9
const LEGS = [0, 2, 5]
const PASSWORD = 'correct horse battery'

function keyHex(key) {
  return `0x${Buffer.from(key).toString('hex')}`
}

function task() {
  const privateKeys = LEGS.map(() => new Uint8Array(randomBytes(32)))
  const accounts = LEGS.map((leg, index) => ({
    appId: `noir:task:v1:${TASK_SEQUENCE}:${leg}`,
    address: privateKeyToAddress(keyHex(privateKeys[index]))
  }))
  return { network: 'mainnet', taskSequence: TASK_SEQUENCE, accounts, privateKeys }
}

function failure(run) {
  try {
    run()
  } catch (error) {
    expect(error).toBeInstanceOf(TaskKeysError)
    return { reason: error.reason, message: error.message }
  }
  throw new Error('Expected a TaskKeysError')
}

// The documented format, from node:crypto alone.
const SCRYPT = { N: 131_072, r: 8, p: 1, maxmem: 256 * 1024 * 1024 }

function fromHex(value) {
  return Buffer.from(value.slice(2), 'hex')
}

function additionalData(file) {
  const { version, type, network, chain, taskSequence, accounts, encryption } = file
  const { kdf, n, r, p, salt, cipher, nonce } = encryption
  return Buffer.from(
    JSON.stringify({
      version,
      type,
      network,
      chain,
      taskSequence,
      accounts: accounts.map(({ appId, address }) => ({ appId, address })),
      encryption: { kdf, n, r, p, salt, cipher, nonce }
    })
  )
}

function nodeDecrypt(file, password) {
  const { salt, nonce, ciphertext } = file.encryption
  const encrypted = fromHex(ciphertext)
  const key = scryptSync(password, fromHex(salt), 32, SCRYPT)
  const decipher = createDecipheriv('aes-256-gcm', key, fromHex(nonce))
  decipher.setAAD(additionalData(file))
  decipher.setAuthTag(encrypted.subarray(-16))
  return Buffer.concat([decipher.update(encrypted.subarray(0, -16)), decipher.final()])
}

function nodeEncrypt({ accounts, privateKeys }, password) {
  const salt = randomBytes(16)
  const nonce = randomBytes(12)
  const file = {
    version: 1,
    type: 'noir-task-keys',
    network: 'mainnet',
    chain: 'eip155:56',
    taskSequence: TASK_SEQUENCE,
    accounts,
    encryption: {
      kdf: 'scrypt',
      n: 131_072,
      r: 8,
      p: 1,
      salt: keyHex(salt),
      cipher: 'aes-256-gcm',
      nonce: keyHex(nonce)
    }
  }
  const cipher = createCipheriv('aes-256-gcm', scryptSync(password, salt, 32, SCRYPT), nonce)
  cipher.setAAD(additionalData(file))
  const ciphertext = Buffer.concat([
    cipher.update(Buffer.concat(privateKeys)),
    cipher.final(),
    cipher.getAuthTag()
  ])
  return { ...file, encryption: { ...file.encryption, ciphertext: keyHex(ciphertext) } }
}

test('a plain key file lists the task and its keys, and opens to the same keys', () => {
  const { privateKeys, ...info } = task()
  const file = JSON.parse(createTaskKeysFile({ ...info, privateKeys, password: null }))

  expect(file).toEqual({
    version: 1,
    type: 'noir-task-keys',
    network: 'mainnet',
    chain: 'eip155:56',
    taskSequence: TASK_SEQUENCE,
    accounts: info.accounts.map((account, index) => ({
      ...account,
      privateKey: keyHex(privateKeys[index])
    }))
  })
  const opened = openTaskKeysFile(file)
  expect(opened).toMatchObject(info)
  expect(opened.privateKeys.map(keyHex)).toEqual(privateKeys.map(keyHex))
})

test('an encrypted key file shows no key, and opens only with its password', () => {
  const { privateKeys, ...info } = task()
  const text = createTaskKeysFile({ ...info, privateKeys, password: PASSWORD })
  const file = JSON.parse(text)

  expect(file.accounts).toEqual(info.accounts)
  for (const key of privateKeys) expect(text.toLowerCase()).not.toContain(keyHex(key).slice(2))
  const opened = openTaskKeysFile(file, PASSWORD)
  expect(opened).toMatchObject(info)
  expect(opened.privateKeys.map(keyHex)).toEqual(privateKeys.map(keyHex))
  expect(failure(() => openTaskKeysFile(file)).reason).toBe('password-needed')
  // Anyone can open it from the documented format, without this code.
  expect(nodeDecrypt(file, PASSWORD).toString('hex')).toBe(
    Buffer.concat(privateKeys).toString('hex')
  )
})

test('a wrong password and a changed file fail the same way', () => {
  const { privateKeys, ...info } = task()
  const file = JSON.parse(createTaskKeysFile({ ...info, privateKeys, password: PASSWORD }))
  const other = task().accounts
  const flip = value => `${value.slice(0, -1)}${value.endsWith('0') ? '1' : '0'}`
  const encryption = field => ({
    ...file,
    encryption: { ...file.encryption, [field]: flip(file.encryption[field]) }
  })

  const wrong = failure(() => openTaskKeysFile(file, `${PASSWORD}!`))
  expect(wrong.reason).toBe('wrong-password')
  for (const changed of [
    encryption('ciphertext'),
    encryption('nonce'),
    encryption('salt'),
    { ...file, network: 'testnet' },
    { ...file, accounts: [file.accounts[0], other[1], file.accounts[2]] }
  ]) {
    expect(failure(() => openTaskKeysFile(changed, PASSWORD))).toEqual(wrong)
  }
})

test('a key that is not the key of its address is neither written nor opened', () => {
  const { privateKeys, ...info } = task()
  const swapped = [privateKeys[1], privateKeys[0], privateKeys[2]]

  for (const keys of [swapped, privateKeys.slice(1), [new Uint8Array(32), ...swapped.slice(1)]]) {
    expect(
      failure(() => createTaskKeysFile({ ...info, privateKeys: keys, password: null })).reason
    ).toBe('mismatch')
  }
  const plain = JSON.parse(createTaskKeysFile({ ...info, privateKeys, password: null }))
  const listed = plain.accounts.map((account, index) => ({
    ...account,
    privateKey: keyHex(swapped[index])
  }))
  expect(failure(() => openTaskKeysFile({ ...plain, accounts: listed })).reason).toBe('mismatch')
  // Encrypted by someone else, with the password and the addresses of the task.
  const forged = nodeEncrypt({ accounts: info.accounts, privateKeys: swapped }, PASSWORD)
  expect(failure(() => openTaskKeysFile(forged, PASSWORD)).reason).toBe('mismatch')
})

test('only a whole key file of this version opens', () => {
  const { privateKeys, ...info } = task()
  const plain = JSON.parse(createTaskKeysFile({ ...info, privateKeys, password: null }))
  const encrypted = nodeEncrypt({ accounts: info.accounts, privateKeys }, PASSWORD)
  const { chain: _chain, ...unnamed } = plain

  for (const value of [
    null,
    'noir-task-keys',
    [],
    {},
    { ...plain, type: 'noir-vault' },
    { ...plain, version: 2 },
    { ...plain, chain: 'eip155:1' },
    { ...plain, network: 'devnet' },
    { ...plain, taskSequence: TASK_SEQUENCE + 1 },
    { ...plain, note: 'extra' },
    unnamed,
    { ...plain, accounts: info.accounts },
    { ...plain, accounts: plain.accounts.map(account => ({ ...account, privateKey: '0x01' })) },
    // Weaker scrypt settings, and keys both encrypted and readable.
    { ...encrypted, encryption: { ...encrypted.encryption, n: 2 } },
    { ...encrypted, accounts: plain.accounts },
    { ...encrypted, encryption: { ...encrypted.encryption, ciphertext: '0x00' } }
  ]) {
    expect(failure(() => openTaskKeysFile(value, PASSWORD)).reason).toBe('malformed')
  }
})

test('a key file names 1 to 20 legs of one task, each once and in leg order', () => {
  const address = leg => privateKeyToAddress(`0x${(leg + 1).toString(16).padStart(64, '0')}`)
  const account = (sequence, leg) => ({
    appId: `noir:task:v1:${sequence}:${leg}`,
    address: address(leg)
  })

  const accepted = parseTaskKeysAccounts(
    Array.from({ length: 20 }, (_, leg) => ({
      ...account(9, leg),
      address: address(leg).toLowerCase()
    })),
    9
  )
  expect(accepted).toHaveLength(20)
  expect(accepted[3].address).toBe(address(3))

  for (const accounts of [
    [],
    [account(9, 0), account(8, 1)],
    [account(9, 1), account(9, 0)],
    [account(9, 1), account(9, 1)],
    [account(9, 20)],
    [account(9, 0), { ...account(9, 1), address: address(0) }],
    [{ ...account(9, 0), appId: 'noir:task:v1:09:0' }],
    [{ ...account(9, 0), extra: true }]
  ]) {
    expect(failure(() => parseTaskKeysAccounts(accounts, 9)).reason).toBe('malformed')
  }
})

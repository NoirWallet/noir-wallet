// A task's BSC keys as a file. The wallet writes it when the user exports them, and the trader SDK
// opens it. Version 1 is one JSON object:
//
//   version       1
//   type          "noir-task-keys"
//   network       "mainnet" or "testnet"
//   chain         "eip155:56"
//   taskSequence  the task's number
//   accounts      [{appId, address}] in leg order. In a plain file each also has its privateKey.
//   encryption    in an encrypted file only: {kdf: "scrypt", n: 131072, r: 8, p: 1, salt,
//                 cipher: "aes-256-gcm", nonce, ciphertext}
//
// Bytes are 0x and lowercase hex. An encrypted file's ciphertext is the 32-byte private keys in
// account order under AES-256-GCM, then the 16-byte tag. Its key is scrypt of the password, in
// Unicode NFKC, and the salt. Its additional data is the rest of the file: the JSON without the
// ciphertext and without spaces, fields in the order above.

import { gcm } from '@noble/ciphers/aes'
import { secp256k1 } from '@noble/curves/secp256k1'
import { scrypt } from '@noble/hashes/scrypt'
import { bytesToHex, concatBytes, hexToBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils'
import { getAddress, isAddress, keccak256 } from 'viem'

export const TASK_KEYS_NETWORKS = Object.freeze(['mainnet', 'testnet'] as const)
export type TaskKeysNetwork = (typeof TASK_KEYS_NETWORKS)[number]
/** The shortest password that may encrypt a key file. */
export const MIN_TASK_KEYS_PASSWORD_LENGTH = 8

const FILE_VERSION = 1
const FILE_TYPE = 'noir-task-keys'
const CHAIN = 'eip155:56'
const MAX_TASK_SEQUENCE = 0x7fffffff
// A task has at most this many legs.
const MAX_ACCOUNTS = 20
const PRIVATE_KEY_BYTES = 32
const SALT_BYTES = 16
const NONCE_BYTES = 12
const TAG_BYTES = 16
// scrypt at these settings takes 128 MiB and under a second.
const KDF = Object.freeze({ kdf: 'scrypt', n: 131_072, r: 8, p: 1 })
const CIPHER = 'aes-256-gcm'

const FILE_KEYS = ['version', 'type', 'network', 'chain', 'taskSequence', 'accounts']
const ENCRYPTION_KEYS = [...Object.keys(KDF), 'salt', 'cipher', 'nonce', 'ciphertext']
// The wallet's task appId: noir:task:v1:<taskSequence>:<legIndex>.
const APP_ID_PATTERN = /^noir:task:v1:(0|[1-9][0-9]{0,9}):(0|[1-9][0-9]?)$/

export interface TaskKeysAccount {
  readonly appId: string
  // EIP-55 checksummed.
  readonly address: string
}

/** The part of a key file that is no secret: the task and its addresses. */
export interface TaskKeysInfo {
  readonly network: TaskKeysNetwork
  readonly taskSequence: number
  readonly accounts: readonly TaskKeysAccount[]
}

export interface OpenedTaskKeys extends TaskKeysInfo {
  // Each account's 32-byte key, in account order. The caller clears them when it is done.
  readonly privateKeys: readonly Uint8Array[]
}

export type TaskKeysFailure =
  // Not a key file of this version.
  | 'malformed'
  // An encrypted file, and no password.
  | 'password-needed'
  // The password is wrong, or the file was changed.
  | 'wrong-password'
  // A key that is not the key of the address it is listed with.
  | 'mismatch'

export class TaskKeysError extends Error {
  readonly reason: TaskKeysFailure

  constructor(reason: TaskKeysFailure, message: string) {
    super(message)
    this.name = 'TaskKeysError'
    this.reason = reason
  }
}

type Fields = Readonly<Record<string, unknown>>

interface EncryptedKeys {
  readonly salt: string
  readonly nonce: string
  readonly ciphertext: string
}

type KeyFile = TaskKeysInfo &
  Readonly<{ privateKeys: readonly string[] } | { encryption: EncryptedKeys }>

function fail(reason: TaskKeysFailure, message: string): never {
  throw new TaskKeysError(reason, message)
}

function readFields(value: unknown, keys: readonly string[], label: string): Fields {
  if (
    typeof value !== 'object' ||
    value === null ||
    Array.isArray(value) ||
    Object.keys(value).length !== keys.length ||
    !keys.every(key => Object.prototype.hasOwnProperty.call(value, key))
  ) {
    fail('malformed', `${label} must have exactly ${keys.join(', ')}`)
  }
  return value as Fields
}

function readHex(value: unknown, byteLength: number, label: string): string {
  if (typeof value !== 'string' || !new RegExp(`^0x[0-9a-f]{${byteLength * 2}}$`).test(value)) {
    fail('malformed', `${label} is not ${byteLength} bytes of lowercase hex`)
  }
  return value
}

function hex(bytes: Uint8Array): string {
  return `0x${bytesToHex(bytes)}`
}

function bytes(value: string): Uint8Array {
  return hexToBytes(value.slice(2))
}

/** The EIP-55 address of a 32-byte secp256k1 private key. */
export function taskKeyAddress(privateKey: Uint8Array): string {
  const publicKey = secp256k1.getPublicKey(privateKey, false)
  return getAddress(`0x${keccak256(publicKey.subarray(1)).slice(-40)}`)
}

/**
 * The accounts of one task: 1 to 20 legs, each once and in leg order, with addresses returned
 * EIP-55 checksummed.
 */
export function parseTaskKeysAccounts(
  value: unknown,
  taskSequence: number
): readonly TaskKeysAccount[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ACCOUNTS) {
    fail('malformed', `A task has 1 to ${MAX_ACCOUNTS} addresses`)
  }
  let previousLeg = -1
  const addresses = new Set<string>()
  return Object.freeze(
    value.map((item, index) => {
      const { appId, address } = readFields(item, ['appId', 'address'], `accounts[${index}]`)
      const match = typeof appId === 'string' ? APP_ID_PATTERN.exec(appId) : null
      if (!match || Number(match[1]) !== taskSequence) {
        fail('malformed', `accounts[${index}] is not a leg of task ${taskSequence}`)
      }
      const leg = Number(match[2])
      if (leg >= MAX_ACCOUNTS || leg <= previousLeg) {
        fail('malformed', 'A task lists each leg once, in leg order')
      }
      previousLeg = leg
      if (typeof address !== 'string' || !isAddress(address)) {
        fail('malformed', `accounts[${index}].address is not an EVM address`)
      }
      const checksummed = getAddress(address)
      if (addresses.has(checksummed)) fail('malformed', 'A task lists each address once')
      addresses.add(checksummed)
      return Object.freeze({ appId: match[0], address: checksummed })
    })
  )
}

function parseInfo(value: Fields | TaskKeysInfo): TaskKeysInfo {
  const { network, taskSequence, accounts } = value
  if (
    !TASK_KEYS_NETWORKS.includes(network as TaskKeysNetwork) ||
    !Number.isSafeInteger(taskSequence) ||
    (taskSequence as number) < 0 ||
    (taskSequence as number) > MAX_TASK_SEQUENCE
  ) {
    fail('malformed', 'The network or the task number is invalid')
  }
  return Object.freeze({
    network: network as TaskKeysNetwork,
    taskSequence: taskSequence as number,
    accounts: parseTaskKeysAccounts(accounts, taskSequence as number)
  })
}

function parseEncryption(value: unknown, accounts: number): EncryptedKeys {
  const record = readFields(value, ENCRYPTION_KEYS, 'The encryption of the key file')
  if (
    record.cipher !== CIPHER ||
    Object.entries(KDF).some(([key, expected]) => record[key] !== expected)
  ) {
    fail('malformed', 'The key file is encrypted in a way this version does not open')
  }
  return Object.freeze({
    salt: readHex(record.salt, SALT_BYTES, 'The salt'),
    nonce: readHex(record.nonce, NONCE_BYTES, 'The nonce'),
    ciphertext: readHex(
      record.ciphertext,
      accounts * PRIVATE_KEY_BYTES + TAG_BYTES,
      'The encrypted keys'
    )
  })
}

function parseFile(value: unknown): KeyFile {
  const { type, version } = (value ?? {}) as Fields
  if (type !== FILE_TYPE) fail('malformed', 'This is not a key file from Noir Wallet')
  if (version !== FILE_VERSION) fail('malformed', "This key file's version is unknown")
  const encrypted = 'encryption' in (value as Fields)
  const record = readFields(
    value,
    encrypted ? [...FILE_KEYS, 'encryption'] : FILE_KEYS,
    'The key file'
  )
  if (record.chain !== CHAIN || !Array.isArray(record.accounts)) {
    fail('malformed', 'The key file does not list BSC addresses')
  }
  if (encrypted) {
    const info = parseInfo(record)
    return { ...info, encryption: parseEncryption(record.encryption, info.accounts.length) }
  }
  const listed = record.accounts.map((item: unknown, index) =>
    readFields(item, ['appId', 'address', 'privateKey'], `accounts[${index}]`)
  )
  const accounts = listed.map(({ appId, address }) => ({ appId, address }))
  return {
    ...parseInfo({ ...record, accounts }),
    privateKeys: listed.map(({ privateKey }, index) =>
      readHex(privateKey, PRIVATE_KEY_BYTES, `accounts[${index}].privateKey`)
    )
  }
}

function fileHead({ network, taskSequence, accounts }: TaskKeysInfo) {
  return { version: FILE_VERSION, type: FILE_TYPE, network, chain: CHAIN, taskSequence, accounts }
}

function additionalData(info: TaskKeysInfo, { salt, nonce }: Omit<EncryptedKeys, 'ciphertext'>) {
  const encryption = { ...KDF, salt, cipher: CIPHER, nonce }
  return utf8ToBytes(JSON.stringify({ ...fileHead(info), encryption }))
}

function fileKey(password: string, salt: Uint8Array): Uint8Array {
  const { n, r, p } = KDF
  return scrypt(password.normalize('NFKC'), salt, { N: n, r, p, dkLen: 32 })
}

function encryptKeys(info: TaskKeysInfo, privateKeys: readonly Uint8Array[], password: string) {
  const salt = randomBytes(SALT_BYTES)
  const nonce = randomBytes(NONCE_BYTES)
  const settings = { salt: hex(salt), nonce: hex(nonce) }
  const plaintext = concatBytes(...privateKeys)
  const key = fileKey(password, salt)
  try {
    const ciphertext = gcm(key, nonce, additionalData(info, settings)).encrypt(plaintext)
    return {
      ...KDF,
      salt: settings.salt,
      cipher: CIPHER,
      nonce: settings.nonce,
      ciphertext: hex(ciphertext)
    }
  } finally {
    key.fill(0)
    plaintext.fill(0)
  }
}

function decryptKeys(
  info: TaskKeysInfo,
  encryption: EncryptedKeys,
  password: string
): Uint8Array[] {
  const key = fileKey(password, bytes(encryption.salt))
  let plaintext: Uint8Array
  try {
    plaintext = gcm(key, bytes(encryption.nonce), additionalData(info, encryption)).decrypt(
      bytes(encryption.ciphertext)
    )
  } catch {
    fail('wrong-password', 'The password is wrong, or the key file was changed')
  } finally {
    key.fill(0)
  }
  try {
    return info.accounts.map((_, index) =>
      plaintext.slice(index * PRIVATE_KEY_BYTES, (index + 1) * PRIVATE_KEY_BYTES)
    )
  } finally {
    plaintext.fill(0)
  }
}

// Whether each key is the key of its address; a value that is no secp256k1 key never is.
function matchesAddresses(
  accounts: readonly TaskKeysAccount[],
  privateKeys: readonly Uint8Array[]
): boolean {
  try {
    return (
      accounts.length === privateKeys.length &&
      accounts.every(({ address }, index) => taskKeyAddress(privateKeys[index]) === address)
    )
  } catch {
    return false
  }
}

/**
 * The text of a key file. Every key must be the key of the address it is listed with. The caller
 * keeps and clears its own key buffers.
 */
export function createTaskKeysFile(
  input: TaskKeysInfo &
    Readonly<{
      privateKeys: readonly Uint8Array[]
      // Encrypts the file; null writes the keys readable.
      password: string | null
    }>
): string {
  const info = parseInfo(input)
  if (!matchesAddresses(info.accounts, input.privateKeys)) {
    fail('mismatch', 'A key to export is not the key of the address it is listed with')
  }
  const file =
    input.password === null
      ? {
          ...fileHead(info),
          accounts: info.accounts.map((account, index) => ({
            ...account,
            privateKey: hex(input.privateKeys[index])
          }))
        }
      : { ...fileHead(info), encryption: encryptKeys(info, input.privateKeys, input.password) }
  return `${JSON.stringify(file, null, 2)}\n`
}

/**
 * Opens the parsed JSON of a key file and checks that each key is the key of its address. Only an
 * encrypted file needs the password.
 */
export function openTaskKeysFile(value: unknown, password?: string): OpenedTaskKeys {
  const file = parseFile(value)
  const { network, taskSequence, accounts } = file
  let privateKeys: Uint8Array[]
  if ('encryption' in file) {
    if (password === undefined) fail('password-needed', 'This key file needs its password')
    privateKeys = decryptKeys(file, file.encryption, password)
  } else {
    privateKeys = file.privateKeys.map(bytes)
  }
  if (!matchesAddresses(accounts, privateKeys)) {
    privateKeys.forEach(privateKey => privateKey.fill(0))
    fail('mismatch', 'A key in this file is not the key of its address')
  }
  return Object.freeze({
    network,
    taskSequence,
    accounts,
    privateKeys: Object.freeze(privateKeys)
  })
}

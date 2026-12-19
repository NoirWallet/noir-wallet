import { HDKey } from '@scure/bip32'
import { privateKeyToAccount } from 'viem/accounts'
import type { Hex, TransactionSerializable, TransactionSerializableLegacy } from 'viem'

function readTxQuantity(value: unknown, label: string): bigint {
  if (typeof value === 'bigint' && value >= 0n) return value
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return BigInt(value)
  if (typeof value === 'string' && /^(?:0x[0-9a-fA-F]+|[0-9]+)$/.test(value)) return BigInt(value)
  throw new Error(`Four.meme transaction ${label} is invalid`)
}

function readTxSafeInteger(value: unknown, label: string): number {
  const quantity = readTxQuantity(value, label)
  if (quantity > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`Four.meme transaction ${label} is invalid`)
  }
  return Number(quantity)
}

/** Keyring commands reject bigint, so gas and value travel as decimal strings. */
export function fourMemeKeyringTransaction(input: {
  readonly nonce: string
  readonly gas: string
  readonly gasPrice: string
  readonly to: string
  readonly data: string
  readonly value: string
}): Record<string, unknown> {
  return {
    type: 'legacy',
    chainId: 56,
    nonce: Number(BigInt(input.nonce)),
    gas: BigInt(input.gas).toString(),
    gasPrice: BigInt(input.gasPrice).toString(),
    to: input.to,
    data: input.data,
    value: BigInt(input.value || '0').toString()
  }
}

/** Keyring payloads cannot carry bigint, so signing restores quantities here. */
export function toFourMemeSerializableTransaction(
  transaction: Record<string, unknown>
): TransactionSerializableLegacy {
  if (transaction.type !== 'legacy') throw new Error('Four.meme transaction type is invalid')
  if (typeof transaction.to !== 'string' || typeof transaction.data !== 'string') {
    throw new Error('Four.meme transaction is invalid')
  }
  return {
    type: 'legacy',
    chainId: readTxSafeInteger(transaction.chainId, 'chainId'),
    nonce: readTxSafeInteger(transaction.nonce, 'nonce'),
    gas: readTxQuantity(transaction.gas, 'gas'),
    gasPrice: readTxQuantity(transaction.gasPrice, 'gasPrice'),
    to: transaction.to as Hex,
    data: transaction.data as Hex,
    value: readTxQuantity(transaction.value, 'value')
  }
}

export function fourMemeDerivationPath(accountIndex: number, addressIndex: number): string {
  return `m/44'/60'/${accountIndex}'/1/${addressIndex}`
}

function deriveFourMemePrivateKey(
  seed: Uint8Array,
  accountIndex: number,
  addressIndex: number
): Uint8Array {
  const root = HDKey.fromMasterSeed(seed)
  try {
    const node = root.derive(fourMemeDerivationPath(accountIndex, addressIndex))
    try {
      if (!node.privateKey) throw new Error('Four.meme key derivation failed')
      return node.privateKey.slice()
    } finally {
      node.wipePrivateData()
    }
  } finally {
    root.wipePrivateData()
  }
}

function accountFromSeed(seed: Uint8Array, accountIndex: number, addressIndex: number) {
  const privateKey = deriveFourMemePrivateKey(seed, accountIndex, addressIndex)
  try {
    const hex =
      `0x${[...privateKey].map(byte => byte.toString(16).padStart(2, '0')).join('')}` as Hex
    return privateKeyToAccount(hex)
  } finally {
    privateKey.fill(0)
  }
}

export function deriveFourMemeAddress(
  seed: Uint8Array,
  accountIndex: number,
  addressIndex: number
): string {
  return accountFromSeed(seed, accountIndex, addressIndex).address
}

export async function signFourMemeTransaction(
  seed: Uint8Array,
  accountIndex: number,
  addressIndex: number,
  transaction: TransactionSerializable | Record<string, unknown>
): Promise<Hex> {
  const account = accountFromSeed(seed, accountIndex, addressIndex)
  return account.signTransaction(
    toFourMemeSerializableTransaction(transaction as Record<string, unknown>)
  )
}

export async function signFourMemeMessage(
  seed: Uint8Array,
  accountIndex: number,
  addressIndex: number,
  message: string
): Promise<Hex> {
  const account = accountFromSeed(seed, accountIndex, addressIndex)
  return account.signMessage({ message })
}

export async function signFourMemeTypedData(
  seed: Uint8Array,
  accountIndex: number,
  addressIndex: number,
  typedData: Parameters<ReturnType<typeof privateKeyToAccount>['signTypedData']>[0]
): Promise<Hex> {
  const account = accountFromSeed(seed, accountIndex, addressIndex)
  return account.signTypedData(typedData)
}

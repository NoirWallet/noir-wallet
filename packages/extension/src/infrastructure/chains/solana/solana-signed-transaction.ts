import { encodeSolanaBase58, parseCanonicalBase64 } from './solana-rpc-codecs'

export interface SignedSolanaTransaction {
  readonly transactionBase64: string
  readonly transactionHash: string
  readonly messageBase64: string
}

export function readSolanaTransactionSignature(transaction: Uint8Array): string {
  const signatureCount = transaction[0]
  if (!signatureCount || transaction.byteLength <= 1 + signatureCount * 64) {
    throw new Error('Invalid Solana signed transaction')
  }
  const signature = transaction.subarray(1, 65)
  if (signature.every(byte => byte === 0)) throw new Error('Signed Solana signature is empty')
  return encodeSolanaBase58(signature)
}

function encodeBase64(bytes: Uint8Array): string {
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function parseSignedSolanaTransaction(
  transactionBase64Value: unknown,
  transactionHashValue: unknown
): SignedSolanaTransaction {
  const transaction = parseCanonicalBase64(
    transactionBase64Value,
    1_232,
    'Solana signed transaction'
  )
  if (transaction.byteLength < 66 || transaction[0] !== 1) {
    throw new Error('Signed Solana transaction must contain exactly one signature')
  }
  const transactionHash = readSolanaTransactionSignature(transaction)
  if (transactionHashValue !== transactionHash) {
    throw new Error('Signed Solana transaction hash does not match its signature')
  }
  return Object.freeze({
    transactionBase64: encodeBase64(transaction),
    transactionHash,
    messageBase64: encodeBase64(transaction.subarray(65))
  })
}

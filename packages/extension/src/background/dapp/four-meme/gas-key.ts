import { sha256 } from '@noble/hashes/sha256'
import { bytesToHex } from '@/lib/bytes'
import type { FourMemeDirection } from '@/core/dapp/four-meme/params'

/** Gas Station idempotency keys must stay within 64 characters. */
export async function fourMemeGasIdempotencyKey(
  direction: FourMemeDirection,
  referenceId: string,
  stage: 'mca' | 'execute' = 'execute',
  requestId?: string,
  amount?: string
): Promise<string> {
  const requestMaterial =
    stage === 'execute' && requestId
      ? `${stage}:${referenceId}:${requestId}`
      : `${stage}:${referenceId}`
  // Include the funded amount so a later top-up is not stuck on a smaller settled request.
  const material = amount ? `${requestMaterial}:${amount}` : requestMaterial
  const digest = bytesToHex(sha256(new TextEncoder().encode(material))).slice(0, 32)
  return `${direction === 'unshield' ? 'fu' : 'fm'}:${digest}`
}

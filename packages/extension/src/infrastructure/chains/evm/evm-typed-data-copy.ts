import { hashTypedData } from 'viem'
import type { SigningSummary } from '@/core/keyring/domain'

/** Original typed-data JSON, kept only when hashing that string reproduces the reviewed digest. */
export function evmTypedDataJsonForDigest(
  summary: SigningSummary,
  typedDataJson: string | null | undefined
): string | null {
  if (
    summary.schema !== 'evm.typed-data.v1' ||
    typeof typedDataJson !== 'string' ||
    typedDataJson.length === 0
  ) {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(typedDataJson)
    const digest = hashTypedData(parsed as Parameters<typeof hashTypedData>[0]).toLowerCase()
    return digest === summary.fields.digestHex.toLowerCase() ? typedDataJson : null
  } catch {
    return null
  }
}

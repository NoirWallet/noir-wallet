import { getResponseErrorMessage } from '@/lib/errors'
import {
  parsePrivateKeyPreview,
  type PrivateKeyAddressPreview
} from '@/services/wallet/private-key-preview'
import type { PrivateKeyImportChainFamily } from '@/core/keyring/application/private-key-import-detection'

export function isSuccessfulRuntimeResponse(
  response: unknown
): response is { readonly success: true; readonly result?: unknown } {
  return (
    typeof response === 'object' &&
    response !== null &&
    !Array.isArray(response) &&
    (response as { success?: unknown }).success === true
  )
}

export function readPrivateKeyPreview(
  response: unknown,
  chainFamily: PrivateKeyImportChainFamily,
  messages: { readonly failed: string; readonly mismatch: string }
): PrivateKeyAddressPreview {
  if (!isSuccessfulRuntimeResponse(response)) {
    throw new Error(getResponseErrorMessage(response) ?? messages.failed)
  }
  const nextPreview = parsePrivateKeyPreview(response.result)
  if (nextPreview.chainFamily !== chainFamily) {
    throw new Error(messages.mismatch)
  }
  return nextPreview
}

export function preferredPreviewAddress(preview: PrivateKeyAddressPreview): string {
  return (preview.addresses.find(address => address.preferredForReceive) ?? preview.addresses[0])
    .address
}

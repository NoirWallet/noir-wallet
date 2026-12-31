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

export class PreviewMismatchError extends Error {}

export function readPrivateKeyPreview(
  response: unknown,
  chainFamily: PrivateKeyImportChainFamily,
  failed: string
): PrivateKeyAddressPreview {
  if (!isSuccessfulRuntimeResponse(response)) {
    throw new Error(getResponseErrorMessage(response) ?? failed)
  }
  const nextPreview = parsePrivateKeyPreview(response.result)
  if (nextPreview.chainFamily !== chainFamily) {
    throw new PreviewMismatchError()
  }
  return nextPreview
}

export function preferredPreviewAddress(preview: PrivateKeyAddressPreview): string {
  return (preview.addresses.find(address => address.preferredForReceive) ?? preview.addresses[0])
    .address
}

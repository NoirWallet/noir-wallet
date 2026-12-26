import { getResponseErrorMessage } from '@/lib/errors'
import {
  parsePrivateKeyPreview,
  type PrivateKeyAddressPreview
} from '@/services/wallet/private-key-preview'
import type { PrivateKeyImportChainFamily } from '@/core/keyring/application/private-key-import-detection'
import { isSuccessfulRuntimeResponse } from './import'

export function buildPrivateKeyPreviewMessage(input: {
  readonly privateKey: string
  readonly chainFamily: PrivateKeyImportChainFamily
}) {
  return {
    type: 'PREVIEW_PRIVATE_KEY_WALLET' as const,
    privateKey: input.privateKey,
    chainFamily: input.chainFamily
  }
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

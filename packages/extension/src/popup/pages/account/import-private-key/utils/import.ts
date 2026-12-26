import type { PrivateKeyImportChainFamily } from '@/core/keyring/application/private-key-import-detection'
import type { PrivateKeyAddressPreview } from '@/services/wallet/private-key-preview'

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

export function buildPrivateKeyImportMessage(input: {
  readonly privateKey: string
  readonly chainFamily: PrivateKeyImportChainFamily
  readonly displayName: string
}) {
  return {
    type: 'IMPORT_PRIVATE_KEY_WALLET' as const,
    privateKey: input.privateKey,
    chainFamily: input.chainFamily,
    displayName: input.displayName
  }
}

export function importFooterDisabled(input: {
  readonly privateKey: string
  readonly chainFamily: PrivateKeyImportChainFamily | null
  readonly previewing: boolean
  readonly submitting: boolean
  readonly preview: PrivateKeyAddressPreview | null
  readonly displayName: string
  readonly selectedAccountIds: readonly string[]
}): boolean {
  return (
    !input.privateKey.trim() ||
    !input.chainFamily ||
    input.previewing ||
    input.submitting ||
    (input.preview !== null && !input.preview.nearDiscovery && !input.displayName.trim()) ||
    (input.preview?.nearDiscovery !== undefined && input.selectedAccountIds.length === 0)
  )
}

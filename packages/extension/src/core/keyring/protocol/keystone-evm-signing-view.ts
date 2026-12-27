export type EvmDevicePayload =
  | { readonly kind: 'transaction'; readonly unsignedTransactionHex: string }
  | { readonly kind: 'personal-sign'; readonly messageHex: string }
  | { readonly kind: 'typed-data'; readonly typedData: Readonly<Record<string, unknown>> }

export type KeystoneEvmSigningRequest = EvmDevicePayload & {
  readonly derivationPath: string
  readonly address: string
  readonly masterFingerprintHex: string
}

export interface KeystoneEvmSigningView {
  readonly kind: KeystoneEvmSigningRequest['kind']
  readonly chainId: string
  readonly expiresAt: number
  readonly payloadFingerprint: string
  readonly request: { readonly encoding: 'base64'; readonly value: string }
}

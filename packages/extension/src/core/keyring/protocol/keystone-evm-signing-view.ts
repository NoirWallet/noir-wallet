import type { KeystoneEvmSigningRequest } from '@/infrastructure/keyring/evm-device-adapter'

export interface KeystoneEvmSigningView {
  readonly kind: KeystoneEvmSigningRequest['kind']
  readonly chainId: string
  readonly expiresAt: number
  readonly payloadFingerprint: string
  readonly request: { readonly encoding: 'base64'; readonly value: string }
}

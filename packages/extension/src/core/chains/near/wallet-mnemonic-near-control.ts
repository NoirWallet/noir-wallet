import { sameNearChainPublicKey } from './access-keys/chain-public-key'
import type { NearChainAccessKey } from './access-keys/model'

export type WalletRemovalNearAck =
  | { readonly status: 'not-required' }
  | { readonly status: 'required' }
  | { readonly status: 'unavailable' }

/**
 * A 12-word phrase has no ML-DSA key from this mnemonic.
 * A 24-word check cannot be represented without that public key.
 */
export type WalletMnemonicNearKeys =
  | { readonly wordCount: 12; readonly ed25519PublicKey: string }
  | {
      readonly wordCount: 24
      readonly ed25519PublicKey: string
      readonly mlDsaPublicKey: string
    }

export function walletMnemonicHasNearFullAccess(
  keys: WalletMnemonicNearKeys,
  chainKeys: readonly Pick<NearChainAccessKey, 'publicKey' | 'permission'>[]
): boolean {
  const expected =
    keys.wordCount === 24 ? [keys.ed25519PublicKey, keys.mlDsaPublicKey] : [keys.ed25519PublicKey]
  return chainKeys.some(
    chainKey =>
      chainKey.permission === 'full-access' &&
      expected.some(publicKey => sameNearChainPublicKey(chainKey.publicKey, publicKey))
  )
}

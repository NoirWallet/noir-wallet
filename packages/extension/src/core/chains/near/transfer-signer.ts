import type { NearAccessKeyChainId, NearResolvedSigner, NearWalletKey } from './access-keys/model'
import { nearPublicKeyFromImplicitAccountId } from './identifiers'

const IMPLICIT_NEAR_ACCOUNT_ID = /^[0-9a-f]{64}$/

export function readStoredNearImplicitAddress(
  addresses: readonly {
    readonly chainAccountId: string
    readonly scheme: string
    readonly value: string
  }[],
  chainAccountId: string
): string | undefined {
  return addresses.find(
    address =>
      address.chainAccountId === chainAccountId &&
      address.scheme === 'near' &&
      IMPLICIT_NEAR_ACCOUNT_ID.test(address.value)
  )?.value
}

/**
 * A stored 64-hex address supplies the ed25519 account key.
 * A private-key wallet without that address still resolves through its
 * access-key primary. Software and hardware wallets have no signer without
 * the derived address.
 */
export function nearTransferSigningWallet(input: {
  readonly walletKind: 'software' | 'hardware' | 'private-key'
  readonly nearKeyType?: 'ed25519' | 'ml-dsa-65'
  readonly implicitAddress?: string
}): NearWalletKey | null {
  if (input.implicitAddress !== undefined) {
    const ed25519PublicKey = nearPublicKeyFromImplicitAccountId(input.implicitAddress)
    if (input.walletKind === 'private-key') {
      return Object.freeze({ kind: 'private-key', ed25519PublicKey })
    }
    return Object.freeze({ kind: input.walletKind, ed25519PublicKey })
  }
  if (input.walletKind !== 'private-key') return null
  return Object.freeze({
    kind: 'private-key',
    ...(input.nearKeyType === undefined ? {} : { nearKeyType: input.nearKeyType })
  })
}

export async function resolveNearTransferSigner(input: {
  readonly chainId: string
  readonly walletAccountId: string
  readonly identityKind: string
  readonly walletKind: 'software' | 'hardware' | 'private-key'
  readonly nearKeyType?: 'ed25519' | 'ml-dsa-65'
  readonly implicitAddress?: string
  readonly resolveSigner: (
    walletAccountId: string,
    chainId: NearAccessKeyChainId,
    wallet: NearWalletKey
  ) => Promise<NearResolvedSigner>
}): Promise<{ readonly publicKey: string; readonly resolved: NearResolvedSigner | null }> {
  const wallet = nearTransferSigningWallet(input)
  if (!wallet) throw new Error('Active NEAR Account has no derived implicit address')
  if (
    input.identityKind === 'account-identifier' &&
    (input.chainId === 'near:mainnet' || input.chainId === 'near:testnet')
  ) {
    const resolved = await input.resolveSigner(input.walletAccountId, input.chainId, wallet)
    return Object.freeze({ publicKey: resolved.publicKey, resolved })
  }
  if (wallet.ed25519PublicKey === undefined) {
    throw new Error('Active NEAR Account has no derived implicit address')
  }
  return Object.freeze({ publicKey: wallet.ed25519PublicKey, resolved: null })
}

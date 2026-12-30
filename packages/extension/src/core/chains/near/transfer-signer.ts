import type { NearAccessKeyChainId, NearResolvedSigner, NearWalletKey } from './access-keys/model'
import {
  isNearImplicitAccountId,
  nearImplicitAccountIdFromPublicKey,
  nearPublicKeyFromImplicitAccountId,
  parseNearPublicKey
} from './identifiers'

export function readStoredNearImplicitAddress(
  addresses: readonly {
    readonly chainAccountId: string
    readonly scheme: string
    readonly value: string
  }[],
  chainAccountId: string,
  identity: string,
  signingPublicKey?: string
): string | undefined {
  const stored = addresses
    .filter(
      address =>
        address.chainAccountId === chainAccountId &&
        address.scheme === 'near' &&
        isNearImplicitAccountId(address.value)
    )
    .map(address => address.value)
  const derivedFromKey = derivedImplicitFromSigningKey(signingPublicKey)
  if (derivedFromKey !== undefined) {
    const match = stored.find(value => value === derivedFromKey)
    if (match !== undefined) return match
    if (isNearImplicitAccountId(identity) && identity !== derivedFromKey) {
      throw new Error('NEAR bound implicit account is missing its derived implicit address')
    }
    return undefined
  }
  if (isNearImplicitAccountId(identity)) {
    const others = stored.filter(value => value !== identity)
    if (others.length === 1) return others[0]
    if (others.length > 1) {
      throw new Error('NEAR account has ambiguous derived implicit addresses')
    }
    if (stored.includes(identity)) return identity
    return undefined
  }
  if (stored.length === 1) return stored[0]
  if (stored.length === 0) return undefined
  throw new Error('NEAR account has ambiguous derived implicit addresses')
}

function derivedImplicitFromSigningKey(signingPublicKey: string | undefined): string | undefined {
  if (signingPublicKey === undefined) return undefined
  try {
    return nearImplicitAccountIdFromPublicKey(parseNearPublicKey(signingPublicKey))
  } catch {
    return undefined
  }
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

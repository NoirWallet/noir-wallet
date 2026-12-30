export type GasStationSigningSource =
  | Readonly<{ readonly kind: 'software' }>
  | Readonly<{ readonly kind: 'private-key'; readonly chainFamily: string }>
  | Readonly<{ readonly kind: 'hardware' }>
  | null
  | undefined

export function supportsGasStationSigning(source: GasStationSigningSource): boolean {
  return (
    source?.kind === 'software' ||
    (source?.kind === 'private-key' &&
      (source.chainFamily === 'eip155' ||
        source.chainFamily === 'near' ||
        source.chainFamily === 'solana'))
  )
}

export function compareGasStationWalletOrder(
  left: { readonly createdAt: number; readonly walletId: string },
  right: { readonly createdAt: number; readonly walletId: string }
): number {
  return left.createdAt - right.createdAt || left.walletId.localeCompare(right.walletId)
}

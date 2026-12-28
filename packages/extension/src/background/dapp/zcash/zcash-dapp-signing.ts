import type { SigningCapability, ZcashMessageSignature } from '@/core/chains/contracts/signing'

interface ZcashSigningContext {
  readonly core: {
    signMessage(
      message: string,
      accountIndex: number,
      addressIndex?: number
    ): Promise<ZcashMessageSignature>
  }
  readonly approvedAccountIndex: number
  readonly derivedAccountIndex: number
}

export const zcashDAppSigning = {
  async signMessage({ core, approvedAccountIndex, derivedAccountIndex }, { message, mode }) {
    if (mode === 'legacy_index0') {
      const signed = await core.signMessage(message, approvedAccountIndex, 0)
      return { ...signed, signingMode: 'legacy_index0' as const }
    }
    if (mode === 'derived') {
      const [derived, primary] = await Promise.all([
        core.signMessage(message, derivedAccountIndex),
        core.signMessage(message, approvedAccountIndex)
      ])
      return { ...derived, signingMode: 'derived' as const, originAddress: primary.address }
    }
    const signed = await core.signMessage(message, approvedAccountIndex)
    return { ...signed, signingMode: 'current' as const }
  }
} satisfies SigningCapability<'zcash', ZcashSigningContext>

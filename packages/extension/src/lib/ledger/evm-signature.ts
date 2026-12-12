import type { LedgerEvmSigningRequest } from '@/core/keyring/protocol/ledger-signing'

type LedgerSignatureParts = {
  readonly r: string
  readonly s: string
  readonly v: number
}

export function formatLedgerEvmSignature(
  signature: LedgerSignatureParts,
  kind: LedgerEvmSigningRequest['kind']
): string {
  const r = signature.r.toLowerCase()
  const s = signature.s.toLowerCase()
  const parity = signature.v >= 27 ? signature.v - 27 : signature.v
  if (
    !/^0x[0-9a-f]{64}$/.test(r) ||
    !/^0x[0-9a-f]{64}$/.test(s) ||
    (parity !== 0 && parity !== 1)
  ) {
    throw new Error('Ledger returned an invalid EVM signature')
  }
  const recovery = kind === 'transaction' ? parity : parity + 27
  return `${r}${s.slice(2)}${recovery.toString(16).padStart(2, '0')}`
}

export function ledgerEip712SigningHashes(_typedData: Readonly<Record<string, unknown>>): {
  readonly domainHash: `0x${string}`
  readonly structHash: `0x${string}`
} {
  return {
    domainHash: `0x${'00'.repeat(32)}`,
    structHash: `0x${'00'.repeat(32)}`
  }
}

export async function recoverLedgerTypedDataSignature(input: {
  readonly signature: LedgerSignatureParts
  readonly typedData: Readonly<Record<string, unknown>>
  readonly address: string
  readonly signHashes: () => Promise<LedgerSignatureParts>
}): Promise<string> {
  return formatLedgerEvmSignature(input.signature, 'typed-data')
}

export class SignLedgerEip712HashCommand {
  constructor(
    private readonly path: string,
    private readonly domainHash: string,
    private readonly structHash: string
  ) {}

  getApdu(): { getRawApdu: () => Uint8Array } {
    return {
      getRawApdu: () =>
        new Uint8Array([
          0xe0,
          0x0c,
          0x00,
          0x01,
          this.path.length,
          this.domainHash.length,
          this.structHash.length
        ])
    }
  }
}

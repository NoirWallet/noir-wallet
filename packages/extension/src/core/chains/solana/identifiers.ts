import { parseBase58 } from '@/lib/base58'

export function parseSolanaPublicKey(value: unknown): string {
  return parseBase58(value, 32, 'Solana public key')
}

// Circle's USDC mint on Solana mainnet.
export const SOLANA_USDC_MINT = 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v'

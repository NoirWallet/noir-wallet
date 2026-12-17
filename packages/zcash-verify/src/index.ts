import { verifyMessageSignature } from '../../sdk/src/chains/zcash/utils'

export type VerifyMessageParams = {
  network: 'mainnet' | 'testnet'
  address: string
  message: string
  signature: string
} & ({ algorithm: 'ecdsa-secp256k1'; pubkey?: string } | { algorithm: 'bonsai'; pubkey: string })

export type VerifyMessageResult = { valid: boolean }

export async function verifyMessage(params: VerifyMessageParams): Promise<VerifyMessageResult> {
  if (!params || typeof params !== 'object') return { valid: false }
  const { algorithm, network, address, message, pubkey, signature } = params
  if (
    (network !== 'mainnet' && network !== 'testnet') ||
    typeof address !== 'string' ||
    !address ||
    typeof message !== 'string' ||
    !message ||
    /[\ud800-\udfff]/u.test(message) ||
    typeof signature !== 'string'
  ) {
    return { valid: false }
  }

  if (algorithm === 'ecdsa-secp256k1') {
    if (pubkey !== undefined && (typeof pubkey !== 'string' || !pubkey)) return { valid: false }
    const { valid } = verifyMessageSignature({ network, address, message, pubkey, signature })
    return { valid }
  }

  if (
    algorithm !== 'bonsai' ||
    typeof pubkey !== 'string' ||
    !/^[0-9a-f]{80}$/i.test(pubkey) ||
    signature.length !== 10416 ||
    !/^[A-Za-z0-9+/]+$/.test(signature)
  ) {
    return { valid: false }
  }
  const { loadBonsai } = await import('./bonsai.js')
  const verify = await loadBonsai()
  return {
    valid: verify(network === 'mainnet' ? 'main' : 'test', address, message, pubkey, signature)
  }
}

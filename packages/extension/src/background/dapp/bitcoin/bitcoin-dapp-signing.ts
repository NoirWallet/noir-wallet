import type { MessageSigning } from '@/core/chains/contracts/signing'
import type {
  ParsedBitcoinMessageRequest,
  ParsedBitcoinPsbtRequest
} from '@/core/dapp/bitcoin-provider'
import type { SigningResult } from '@/core/keyring/ports'
import type {
  BitcoinAccountSigner,
  BitcoinSigningAccount
} from '../../chains/bitcoin/bitcoin-signing'

interface BitcoinSigningContext {
  readonly active: BitcoinSigningAccount
  readonly signer: BitcoinAccountSigner
  readonly confirm: (
    prepared: Awaited<ReturnType<BitcoinAccountSigner['prepare']>>,
    action: 'bitcoinMessage' | 'bitcoinTransaction'
  ) => Promise<SigningResult>
}

export const bitcoinDAppSigning = {
  async signMessage({ active, signer, confirm }, request) {
    const prepared = await signer.prepare(request)
    const result = await confirm(prepared, 'bitcoinMessage')
    if (
      result.kind !== 'signature' ||
      result.signature.encoding !== 'utf8' ||
      result.address !== active.address ||
      result.publicKey !== active.publicKey
    ) {
      throw new Error('Bitcoin message signature does not match the approved account')
    }
    return result.signature.value
  },
  async signPsbt({ signer, confirm }, request) {
    const prepared = await signer.prepare(request)
    const result = await confirm(prepared, 'bitcoinTransaction')
    if (result.kind !== 'signed-payload' || result.payload.encoding !== 'base64') {
      throw new Error('Bitcoin PSBT signature result is invalid')
    }
    return result.payload.value
  }
} satisfies MessageSigning<BitcoinSigningContext, ParsedBitcoinMessageRequest, string> & {
  readonly signPsbt: (
    context: BitcoinSigningContext,
    request: ParsedBitcoinPsbtRequest
  ) => Promise<string>
}

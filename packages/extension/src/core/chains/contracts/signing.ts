import type { AdapterFamily } from '@/config/multichain-feature-flags'
import type {
  ParsedBitcoinMessageRequest,
  ParsedBitcoinPsbtRequest
} from '@/core/dapp/bitcoin-provider'
import type { ParsedPersonalSignRequest, ParsedTypedDataRequest } from '@/core/dapp/eip1193'
import type { IdentitySigningMode } from '@/core/wallet/identity-cache'
import type { NearMessageRequest, NearTransactionRequest } from '../near/near-dapp-codecs'

type SigningAdapter<Context, Message, Signature, Transaction = never> = {
  readonly signMessage: (context: Context, message: Message) => Promise<Signature>
} & ([Transaction] extends [never]
  ? object
  : { readonly signTransaction: (context: Context, transaction: Transaction) => Promise<string> })

export interface ZcashMessageSignature {
  readonly signature: string
  readonly address: string
  readonly pubkey: string
}

interface NearSigningTransaction {
  readonly request: NearTransactionRequest
  readonly nonce: string
  readonly blockHash: string
}

export type SigningCapability<Family extends AdapterFamily, Context> = {
  readonly zcash: SigningAdapter<
    Context,
    { readonly message: string; readonly mode?: IdentitySigningMode },
    ZcashMessageSignature & {
      readonly signingMode: IdentitySigningMode
      readonly originAddress?: string
    }
  >
  readonly evm: SigningAdapter<Context, ParsedPersonalSignRequest, string> & {
    readonly signTypedData: (context: Context, request: ParsedTypedDataRequest) => Promise<string>
  }
  readonly bitcoin: SigningAdapter<Context, ParsedBitcoinMessageRequest, string> & {
    readonly signPsbt: (context: Context, request: ParsedBitcoinPsbtRequest) => Promise<string>
  }
  readonly near: SigningAdapter<
    Context,
    NearMessageRequest,
    {
      readonly accountId: string
      readonly publicKey: string
      readonly signature: string
      readonly state?: string
    },
    NearSigningTransaction
  >
  readonly solana: SigningAdapter<
    Context,
    Uint8Array,
    { readonly address: string; readonly publicKey: string; readonly signature: string },
    string
  >
}[Family]

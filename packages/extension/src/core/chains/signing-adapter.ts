import type {
  ParsedBitcoinMessageRequest,
  ParsedBitcoinPsbtRequest
} from '@/core/dapp/bitcoin-provider'
import type { ParsedPersonalSignRequest, ParsedTypedDataRequest } from '@/core/dapp/eip1193'
import type { IdentitySigningMode } from '@/core/wallet/identity-cache'
import type { AdapterFamily } from './chain-adapter'
import {
  encodeNearDAppFunctionArgs,
  type NearMessageRequest,
  type NearTransactionRequest
} from './near/near-dapp-codecs'

export type SigningAdapter<Context, Message, Signature, Transaction = never> = {
  readonly signMessage: (context: Context, message: Message) => Promise<Signature>
} & ([Transaction] extends [never]
  ? object
  : { readonly signTransaction: (context: Context, transaction: Transaction) => Promise<string> })

export interface ZcashMessageSignature {
  readonly signature: string
  readonly address: string
  readonly pubkey: string
}

export interface NearSigningTransaction {
  readonly request: NearTransactionRequest
  readonly nonce: string
  readonly blockHash: string
}

export function encodeNearSigningActions(actions: NearTransactionRequest['actions']) {
  return Object.freeze(
    actions.map(action =>
      action.type === 'transfer'
        ? Object.freeze({ type: 'transfer' as const, depositYocto: action.deposit })
        : Object.freeze({
            type: 'functionCall' as const,
            methodName: action.methodName,
            args: encodeNearDAppFunctionArgs(action.args),
            gas: action.gas,
            depositYocto: action.deposit
          })
    )
  )
}

export interface SigningCapabilities<Contexts extends Record<AdapterFamily, object>> {
  readonly zcash: SigningAdapter<
    Contexts['zcash'],
    { readonly message: string; readonly mode?: IdentitySigningMode },
    ZcashMessageSignature & {
      readonly signingMode: IdentitySigningMode
      readonly originAddress?: string
    }
  >
  readonly evm: SigningAdapter<Contexts['evm'], ParsedPersonalSignRequest, string> & {
    readonly signTypedData: (
      context: Contexts['evm'],
      request: ParsedTypedDataRequest
    ) => Promise<string>
  }
  readonly bitcoin: SigningAdapter<Contexts['bitcoin'], ParsedBitcoinMessageRequest, string> & {
    readonly signPsbt: (
      context: Contexts['bitcoin'],
      request: ParsedBitcoinPsbtRequest
    ) => Promise<string>
  }
  readonly near: SigningAdapter<
    Contexts['near'],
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
    Contexts['solana'],
    Uint8Array,
    { readonly address: string; readonly publicKey: string; readonly signature: string },
    string
  >
}

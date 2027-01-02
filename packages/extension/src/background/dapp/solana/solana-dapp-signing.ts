import type { MessageSigning, TransactionSigning } from '@/core/chains/contracts/signing'
import {
  confirmNativeDAppSigning,
  type AuthorizedNativeAccount,
  type NativeTransferDAppTabInfo
} from '../native-transfer-dapp-handler'
import type { BackgroundSolanaDAppHandlerOptions } from './solana-dapp-handler'

interface SolanaSigningContext {
  readonly active: AuthorizedNativeAccount
  readonly options: BackgroundSolanaDAppHandlerOptions
  readonly origin: string
  readonly tabInfo: NativeTransferDAppTabInfo
}

export const solanaDAppSigning = {
  async signMessage({ active, options, origin, tabInfo }, message) {
    const prepared = await options.signer.prepare(active.reference.walletId, {
      kind: 'solana-message',
      chainId: active.context.chainAccount.scope.chainId,
      accountIndex: active.context.accountIndex,
      message
    })
    const signed = await confirmNativeDAppSigning(options, active, prepared, {
      origin,
      tabInfo,
      action: 'solanaMessage',
      matchesSigner:
        prepared.summary.schema === 'solana.message.v1' &&
        prepared.summary.fields.signer === active.address
    })
    if (
      signed.kind !== 'signature' ||
      signed.signature.encoding !== 'utf8' ||
      signed.address !== active.address
    ) {
      throw new Error('Solana signer returned an invalid message result')
    }
    return Object.freeze({
      signature: signed.signature.value,
      publicKey: signed.publicKey,
      address: active.address
    })
  },
  async signTransaction({ active, options, origin, tabInfo }, transaction) {
    const prepared = await options.signer.prepare(active.reference.walletId, {
      kind: 'solana-transaction',
      chainId: active.context.chainAccount.scope.chainId,
      accountIndex: active.context.accountIndex,
      transaction
    })
    const signed = await confirmNativeDAppSigning(options, active, prepared, {
      origin,
      tabInfo,
      action: 'solanaTransaction',
      matchesSigner:
        prepared.summary.schema === 'solana.transaction.v1' &&
        prepared.summary.fields.requiredSigners.includes(active.address)
    })
    if (signed.kind !== 'signed-payload' || signed.payload.encoding !== 'base64') {
      throw new Error('Solana signer returned an invalid transaction result')
    }
    return signed.payload.value
  }
} satisfies MessageSigning<
  SolanaSigningContext,
  Uint8Array,
  {
    readonly address: string
    readonly publicKey: string
    readonly signature: string
  }
> &
  TransactionSigning<SolanaSigningContext, string>

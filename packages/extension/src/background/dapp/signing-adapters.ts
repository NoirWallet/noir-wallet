import {
  nearDAppMessageSigningKind,
  nearDAppTransactionSigningKind,
  type NearDAppExecutionIdentity
} from '@/core/accounts/execution-identity'
import { defineChainCapabilities } from '@/core/chains/chain-adapter'
import { encodeNearSigningActions, type SigningCapabilities } from '@/core/chains/signing-adapter'
import { Eip1193ProviderError } from '@/core/dapp/eip1193'
import type { SigningResult } from '@/core/keyring/ports'
import type { EvmMessageRequest } from '@/infrastructure/keyring/evm-message-signing'
import type { BitcoinAccountSigner, BitcoinSigningAccount } from '../chains/bitcoin/bitcoin-signing'
import { signApprovedDAppMessage, type ZcashSigningContext } from './dapp-message-signing'
import type { DAppHandler } from './dapp-handler'
import type { BackgroundEvmDAppHandlerOptions } from './evm/evm-dapp-handler'
import type { BackgroundNearDAppHandlerOptions } from './near/near-dapp-handler'
import {
  confirmNativeDAppSigning,
  type AuthorizedNativeAccount,
  type NativeTransferDAppTabInfo
} from './native-transfer-dapp-handler'
import type { BackgroundSolanaDAppHandlerOptions } from './solana/solana-dapp-handler'

type EvmExecution = BackgroundEvmDAppHandlerOptions['messageExecution']
type EvmReview = Awaited<ReturnType<EvmExecution['prepare']>>

interface EvmSigningContext {
  readonly execution: EvmExecution
  readonly scope: Pick<EvmMessageRequest, 'chainId' | 'mode' | 'address' | 'origin' | 'signal'>
  readonly validate: () => Promise<void>
  readonly approve: (
    review: EvmReview,
    payload: EvmMessageRequest,
    validate: () => Promise<void>
  ) => Promise<{
    decision: Awaited<ReturnType<DAppHandler['requestExternalApproval']>>
    displayTokenMetadata: EvmMessageRequest['displayTokenMetadata']
  }>
}

interface BitcoinSigningContext {
  readonly active: BitcoinSigningAccount
  readonly signer: BitcoinAccountSigner
  readonly confirm: (
    prepared: Awaited<ReturnType<BitcoinAccountSigner['prepare']>>,
    action: 'bitcoinMessage' | 'bitcoinTransaction'
  ) => Promise<SigningResult>
}

interface NativeSigningContext<Options, Account = AuthorizedNativeAccount> {
  readonly active: Account
  readonly options: Options
  readonly origin: string
  readonly tabInfo: NativeTransferDAppTabInfo
}

type DAppSigningCapabilities = SigningCapabilities<{
  zcash: ZcashSigningContext
  evm: EvmSigningContext
  bitcoin: BitcoinSigningContext
  near: NativeSigningContext<
    BackgroundNearDAppHandlerOptions,
    AuthorizedNativeAccount & { readonly executionIdentity: NearDAppExecutionIdentity }
  >
  solana: NativeSigningContext<BackgroundSolanaDAppHandlerOptions>
}>

async function signEvm(
  { execution, scope, approve, validate }: EvmSigningContext,
  request: { message: Uint8Array } | { typedDataJson: string }
) {
  const payload: EvmMessageRequest = { ...scope, ...request }
  const prepared = await execution.prepare(payload)
  let confirmed = false
  let finishInlinePrompt: (() => void) | undefined
  try {
    const validateReview = async () => {
      await validate()
      if (Date.now() >= prepared.expiresAt) {
        throw new Eip1193ProviderError(-32000, 'The signing review has expired.')
      }
    }
    const { decision, displayTokenMetadata } = await approve(prepared, payload, validateReview)
    if (!decision.approved) {
      throw new Eip1193ProviderError(4001, 'User rejected the signature request.')
    }
    finishInlinePrompt = decision.finishInlinePrompt
    try {
      await validateReview()
    } catch (error) {
      await decision.reportSigningFailure?.(error)
      throw error
    }
    const signature = await execution.confirm(
      { ...payload, displayTokenMetadata, ...decision.signingHost },
      prepared,
      validateReview
    )
    await validateReview()
    confirmed = true
    return signature
  } finally {
    if (!confirmed) await execution.cancel(prepared).catch(() => {})
    finishInlinePrompt?.()
  }
}

function signingScope(active: AuthorizedNativeAccount) {
  return {
    chainId: active.context.chainAccount.scope.chainId,
    accountIndex: active.context.accountIndex
  }
}

function signedTransaction(result: SigningResult, family: 'NEAR' | 'Solana') {
  if (result.kind !== 'signed-payload' || result.payload.encoding !== 'base64') {
    throw new Error(`${family} signer returned an invalid transaction result`)
  }
  return result.payload.value
}

export const dappSigningAdapters = defineChainCapabilities({
  zcash: { signMessage: signApprovedDAppMessage },
  evm: {
    signMessage: (context, { message }) => signEvm(context, { message }),
    signTypedData: (context, { typedDataJson }) => signEvm(context, { typedDataJson })
  },
  bitcoin: {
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
  },
  near: {
    async signMessage({ active, options, origin, tabInfo }, request) {
      const { mode } = active.executionIdentity
      const scope = signingScope(active)
      const prepared = await options.signer.prepare(active.reference.walletId, {
        kind: nearDAppMessageSigningKind(mode),
        ...scope,
        request: Object.freeze({ ...scope, accountId: active.address, ...request })
      })
      const result = await confirmNativeDAppSigning(options, active, prepared, {
        origin,
        tabInfo,
        action: 'nearMessage',
        executionMode: mode,
        matchesSigner:
          prepared.summary.schema === 'near.nep413-message.v1' &&
          prepared.summary.fields.signerId === active.address
      })
      if (
        result.kind !== 'signature' ||
        result.signature.encoding !== 'base64' ||
        result.address !== active.address
      ) {
        throw new Error('NEAR signer returned an invalid message result')
      }
      return Object.freeze({
        accountId: active.address,
        publicKey: result.publicKey,
        signature: result.signature.value,
        ...(request.state === null ? {} : { state: request.state })
      })
    },
    async signTransaction({ active, options, origin, tabInfo }, { request, nonce, blockHash }) {
      const { mode } = active.executionIdentity
      const scope = signingScope(active)
      const transaction = Object.freeze({
        ...scope,
        signerId: active.address,
        receiverId: request.receiverId,
        nonce,
        blockHash,
        actions: encodeNearSigningActions(request.actions)
      })
      const prepared = await options.signer.prepare(active.reference.walletId, {
        kind: nearDAppTransactionSigningKind(mode),
        ...scope,
        transaction
      })
      const result = await confirmNativeDAppSigning(options, active, prepared, {
        origin,
        tabInfo,
        action: 'nearTransaction',
        inActiveOperation: true,
        executionMode: mode,
        matchesSigner:
          prepared.summary.schema === 'near.transaction.v1' &&
          prepared.summary.fields.signerId === active.address
      })
      return signedTransaction(result, 'NEAR')
    }
  },
  solana: {
    async signMessage({ active, options, origin, tabInfo }, message) {
      const prepared = await options.signer.prepare(active.reference.walletId, {
        kind: 'solana-message',
        ...signingScope(active),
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
        ...signingScope(active),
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
      return signedTransaction(signed, 'Solana')
    }
  }
} satisfies DAppSigningCapabilities)

import type { MessageSigning } from '@/core/chains/contracts/signing'
import {
  Eip1193ProviderError,
  type ParsedPersonalSignRequest,
  type ParsedTypedDataRequest
} from '@/core/dapp/eip1193'
import type { EvmMessageRequest } from '@/infrastructure/keyring/evm-message-signing'
import type { DAppHandler } from '../dapp-handler'
import type { BackgroundEvmDAppHandlerOptions } from './evm-dapp-handler'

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

export const evmDAppSigning = {
  signMessage: (context, { message }) => signEvm(context, { message }),
  signTypedData: (context, { typedDataJson }) => signEvm(context, { typedDataJson })
} satisfies MessageSigning<EvmSigningContext, ParsedPersonalSignRequest, string> & {
  readonly signTypedData: (
    context: EvmSigningContext,
    request: ParsedTypedDataRequest
  ) => Promise<string>
}

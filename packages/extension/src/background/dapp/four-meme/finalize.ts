import { FOUR_MEME_BSC_ZEC } from '@/core/dapp/four-meme/origin'
import { RHEA_API_URL } from '@/config/intents'
import { FourMemeRheaError, postFourMemeRheaJson } from '@/services/dapp/four-meme/rhea'
import {
  readFinalizedFourMemeExecution,
  summarizeFinalizedFourMemePayload,
  type FourMemeFinalizedExecution
} from '@/services/dapp/four-meme/finalize-parse'
import { writeFourMemeExecutionDiagnostic } from './store'

const OMNI_TRADE_FINALIZE_URL = `${RHEA_API_URL}/crosschain/swap/omnitrade/finalize`

export type { FourMemeFinalizedExecution }
export { readFinalizedFourMemeExecution }

/**
 * Omni Trade Privacy Mode builds return a message to sign, not a broadcastable
 * transaction. After the wallet signs, finalize produces the source-chain payload.
 */
export async function finalizeFourMemeOmniTrade(input: {
  readonly signature: string
  readonly messageToSign: string
  readonly amount: string
}): Promise<FourMemeFinalizedExecution> {
  const signature = input.signature.replace(/^0x/i, '')
  if (!/^[a-f\d]{130}$/i.test(signature)) {
    await writeFourMemeExecutionDiagnostic({
      stage: 'signature',
      message: 'Privacy Mode signature is invalid.'
    })
    throw new Error('Privacy Mode signature is invalid.')
  }
  let data: unknown
  try {
    data = await postFourMemeRheaJson(
      OMNI_TRADE_FINALIZE_URL,
      {
        signature,
        mcaSigning: { messageToSign: input.messageToSign }
      },
      'Privacy Mode finalize failed.'
    )
  } catch (error) {
    const rhea = error instanceof FourMemeRheaError ? error : null
    await writeFourMemeExecutionDiagnostic({
      stage: 'finalize-http',
      message: 'Privacy Mode finalize failed.',
      ...(rhea
        ? {
            httpStatus: rhea.status,
            envelopeCode: rhea.code,
            apiMessage: rhea.apiMessage
          }
        : {})
    })
    throw new Error('Privacy Mode finalize failed.')
  }
  try {
    const finalized = readFinalizedFourMemeExecution(data, input.amount)
    if (finalized.approve && finalized.approve.to.toLowerCase() !== FOUR_MEME_BSC_ZEC) {
      throw new Error('Shield approve token does not match Binance-Peg ZEC.')
    }
    return finalized
  } catch (error) {
    const summary = summarizeFinalizedFourMemePayload(data)
    await writeFourMemeExecutionDiagnostic({
      stage: 'finalize-parse',
      message: error instanceof Error ? error.message : 'Privacy Mode finalize failed.',
      dataKeys: summary.dataKeys,
      txKind: summary.txKind,
      depositPrefix: summary.depositPrefix
    })
    throw error
  }
}

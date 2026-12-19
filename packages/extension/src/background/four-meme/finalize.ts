import { FOUR_MEME_BSC_ZEC } from './origin'
import type { FourMemeUnsignedTx } from './execute'
import { RHEA_API_URL } from '@/config/intents'
import { postFourMemeRheaJson } from './rhea'

const OMNI_TRADE_FINALIZE_URL = `${RHEA_API_URL}/crosschain/swap/omnitrade/finalize`

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function readTxValue(value: unknown): string {
  if (typeof value === 'string' && value.length > 0) return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  if (typeof value === 'bigint') return value.toString()
  return '0'
}

function readTx(value: unknown): FourMemeUnsignedTx | undefined {
  const record = asRecord(value)
  if (!record || typeof record.to !== 'string' || typeof record.data !== 'string') return undefined
  return Object.freeze({
    to: record.to,
    data: record.data,
    value: readTxValue(record.value),
    ...(typeof record.from === 'string' ? { from: record.from } : {})
  })
}

export interface FourMemeFinalizedExecution {
  readonly approve?: FourMemeUnsignedTx
  readonly transaction?: FourMemeUnsignedTx
  readonly zcashTransfer?: { readonly to: string; readonly amount: string }
}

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
  const data = await postFourMemeRheaJson(
    OMNI_TRADE_FINALIZE_URL,
    {
      signature,
      mcaSigning: { messageToSign: input.messageToSign }
    },
    'Privacy Mode execution failed.'
  )
  const wrapped = asRecord(data)
  const txSource =
    wrapped && 'tx' in wrapped
      ? wrapped.tx
      : wrapped && 'unsignedTx' in wrapped
        ? wrapped.unsignedTx
        : data
  const approveSource = wrapped && 'approve' in wrapped ? wrapped.approve : undefined
  const approveRecord = asRecord(approveSource)
  const approve = readTx(approveRecord?.tx ?? approveSource)
  const transaction = readTx(txSource)
  const zcash = asRecord(txSource)
  const zcashTransfer =
    zcash && typeof zcash.depositAddress === 'string'
      ? Object.freeze({ to: zcash.depositAddress, amount: input.amount })
      : undefined
  if (approve && approve.to.toLowerCase() !== FOUR_MEME_BSC_ZEC) {
    throw new Error('Shield approve token does not match Binance-Peg ZEC.')
  }
  if (!transaction && !zcashTransfer) {
    throw new Error('Privacy Mode execution failed.')
  }
  return Object.freeze({
    ...(approve ? { approve } : {}),
    ...(transaction ? { transaction } : {}),
    ...(zcashTransfer ? { zcashTransfer } : {})
  })
}

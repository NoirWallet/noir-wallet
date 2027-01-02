import { bitcoinState } from '../../../chains/bitcoin/runtime-state'
import { getTrustedChainAdapter } from '../../../chains/index'
import { BITCOIN_TRANSACTION_MONITOR_ALARM } from '../../../chains/bitcoin/bitcoin-transaction-monitor'
import { createBitcoinWalletRuntimeError } from '@/core/chains/bitcoin'
import { mapBitcoinWalletRuntimeError } from '../../../chains/bitcoin/bitcoin-wallet-runtime-error'
import type { RuntimeHandlerMap } from '../../types'
import { registerTransferHandlers } from './operation'

const { handlers, transfer } = registerTransferHandlers({
  family: 'bitcoin',
  current: () => bitcoinState.controller,
  bindTransaction: (family, scope) =>
    getTrustedChainAdapter({ family, capability: 'transaction', scope }).transaction,
  prepare: (
    controller,
    message: {
      intent: unknown
      nearIntentsBinding?: unknown
      feeTier?: unknown
      bitcoinAddressType?: unknown
      rheaSwapBinding?: unknown
    }
  ) =>
    controller.prepare(
      message.intent,
      message.nearIntentsBinding,
      message.feeTier,
      message.bitcoinAddressType,
      undefined,
      message.rheaSwapBinding
    ),
  createError: createBitcoinWalletRuntimeError,
  mapError: mapBitcoinWalletRuntimeError,
  monitorAlarm: BITCOIN_TRANSACTION_MONITOR_ALARM
})

export const bitcoinTransferHandlers = {
  ...handlers,
  GET_KEYSTONE_BITCOIN_SIGNING_REQUEST: transfer(
    (controller, message) => controller.getExternalSigningRequest(message.transactionId),
    { signing: 'bitcoin' }
  ),
  SUBMIT_KEYSTONE_BITCOIN_SIGNATURE: transfer(
    (controller, message) =>
      controller.submitExternalSignature(
        message.transactionId,
        message.payloadFingerprint,
        message.signedPsbtBase64
      ),
    { monitor: true, signing: 'bitcoin' }
  )
} satisfies RuntimeHandlerMap

import { backgroundState } from '../../../bootstrap/runtime-state'
import { getTrustedChainAdapter } from '../../../chains/index'
import { BITCOIN_TRANSACTION_MONITOR_ALARM } from '../../../chains/bitcoin/bitcoin-transaction-monitor'
import { createBitcoinWalletRuntimeError } from '@/core/chains/bitcoin'
import { mapBitcoinWalletRuntimeError } from '../../../chains/bitcoin/bitcoin-wallet-runtime-error'
import type { RuntimeHandlerMap } from '../../types'
import { transferHandlers } from './operation'

const transfer = transferHandlers(
  () => backgroundState.bitcoinTransferController,
  createBitcoinWalletRuntimeError,
  mapBitcoinWalletRuntimeError,
  BITCOIN_TRANSACTION_MONITOR_ALARM
)

export const bitcoinTransferHandlers: RuntimeHandlerMap = {
  PREPARE_BITCOIN_TRANSFER: transfer((controller, message) =>
    controller.prepare(
      message.intent,
      message.nearIntentsBinding,
      message.feeTier,
      message.bitcoinAddressType,
      undefined,
      message.rheaSwapBinding
    )
  ),
  GET_PENDING_BITCOIN_TRANSFER: transfer((controller, message) =>
    controller.getPendingApproval(message.transactionId)
  ),
  APPROVE_BITCOIN_TRANSFER: transfer(
    (controller, message) =>
      getTrustedChainAdapter({
        family: 'bitcoin',
        capability: 'transaction',
        scope: controller
      }).transaction.approve(message.transactionId, message.payloadFingerprint),
    { monitor: true }
  ),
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
  ),
  REJECT_BITCOIN_TRANSFER: transfer((controller, message) =>
    controller.reject(message.transactionId)
  ),
  RESUME_BITCOIN_TRANSFER: transfer(
    (controller, message) =>
      getTrustedChainAdapter({
        family: 'bitcoin',
        capability: 'transaction',
        scope: controller
      }).transaction.resume(message.transactionId),
    { monitor: true }
  )
}

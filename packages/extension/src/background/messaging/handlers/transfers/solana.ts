import { backgroundState } from '../../../bootstrap/runtime-state'
import { getTrustedChainAdapter } from '../../../chains/index'
import { createSolanaWalletRuntimeError } from '@/core/chains/solana'
import { mapSolanaWalletRuntimeError } from '../../../chains/solana/solana-wallet-runtime-error'
import { SOLANA_TRANSACTION_MONITOR_ALARM } from '../../../chains/native/native-transaction-monitor'
import { runWithSigningHost } from '../../../hardware/signing-host'
import type { RuntimeHandlerMap } from '../../types'
import { transferHandlers } from './operation'

const transfer = transferHandlers(
  () => backgroundState.solanaTransferController,
  createSolanaWalletRuntimeError,
  mapSolanaWalletRuntimeError,
  SOLANA_TRANSACTION_MONITOR_ALARM
)

export const solanaTransferHandlers: RuntimeHandlerMap = {
  PREPARE_SOLANA_TRANSFER: transfer((solanaController, message) =>
    solanaController.prepare(message.intent, message.nearIntentsBinding)
  ),
  GET_PENDING_SOLANA_TRANSFER: transfer((solanaController, message) =>
    solanaController.getPendingApproval(message.transactionId)
  ),
  APPROVE_SOLANA_TRANSFER: transfer(
    (solanaController, message, sender) =>
      runWithSigningHost(sender, () =>
        getTrustedChainAdapter({
          family: 'solana',
          capability: 'transaction',
          scope: solanaController
        }).transaction.approve(message.transactionId, message.payloadFingerprint)
      ),
    { monitor: true }
  ),
  REJECT_SOLANA_TRANSFER: transfer((solanaController, message) =>
    solanaController.reject(message.transactionId)
  ),
  RESUME_SOLANA_TRANSFER: transfer(
    (solanaController, message) =>
      getTrustedChainAdapter({
        family: 'solana',
        capability: 'transaction',
        scope: solanaController
      }).transaction.resume(message.transactionId),
    { monitor: true }
  )
}

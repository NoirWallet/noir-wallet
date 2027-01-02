import { solanaState } from '../../../chains/solana/runtime-state'
import { getTrustedChainAdapter } from '../../../chains/index'
import { createSolanaWalletRuntimeError } from '@/core/chains/solana'
import { mapSolanaWalletRuntimeError } from '../../../chains/solana/solana-wallet-runtime-error'
import { SOLANA_TRANSACTION_MONITOR_ALARM } from '../../../chains/native/native-transaction-monitor'
import { registerTransferHandlers } from './operation'

export const { handlers: solanaTransferHandlers } = registerTransferHandlers({
  family: 'solana',
  current: () => solanaState.controller,
  bindTransaction: (family, scope) =>
    getTrustedChainAdapter({ family, capability: 'transaction', scope }).transaction,
  prepare: (controller, message: { intent: unknown; nearIntentsBinding?: unknown }) =>
    controller.prepare(message.intent, message.nearIntentsBinding),
  createError: createSolanaWalletRuntimeError,
  mapError: mapSolanaWalletRuntimeError,
  monitorAlarm: SOLANA_TRANSACTION_MONITOR_ALARM,
  approvalSigningHost: true
})

import { request as sendRuntimeRequest } from '@/lib/runtime-request'
import { readRuntimeResult } from '@/background/runtime/response'
import {
  type LedgerDeviceSigningRequest,
  type LedgerDeviceSigningResponse
} from '@/core/keyring/protocol/ledger-signing'
import { evmWalletClient } from './evm-wallet-client'
import { bitcoinWalletClient } from './bitcoin-wallet-client'
import { parseTransactionId } from '@/core/transactions/domain'
import { signLedgerEvmRequest } from '@/lib/ledger/evm'
import { signLedgerBitcoinRequest } from '@/lib/ledger/bitcoin'
import { ledgerBitcoinAppName } from '@/lib/ledger/bitcoin-model'
import { signLedgerSolanaRequest } from '@/lib/ledger/solana'
import { signLedgerNearRequest } from '@/lib/ledger/near'
import type { LedgerSessionOptions } from '@/lib/ledger/device'
import type { LedgerSigningView } from './ledger-signing-view'
import { swapApprovalContinuationClient } from '../../popup/pages/swap/client/approval-continuation-client'

export { loadLedgerSigningView } from './ledger-signing-view'
export type { LedgerSigningView } from './ledger-signing-view'

async function send(message: Record<string, unknown>): Promise<unknown> {
  return readRuntimeResult(await sendRuntimeRequest(message), 'Ledger signing response unavailable')
}
export function signLedgerDeviceRequest(
  request: LedgerDeviceSigningRequest,
  options: LedgerSessionOptions
): Promise<LedgerDeviceSigningResponse> {
  if (request.kind === 'psbt' || request.kind === 'bip322-simple')
    return signLedgerBitcoinRequest(request, options)
  if (request.kind === 'solana-transaction') return signLedgerSolanaRequest(request, options)
  if (request.kind === 'near-transaction' || request.kind === 'near-nep413-message')
    return signLedgerNearRequest(request, options)
  if ('derivationPath' in request) return signLedgerEvmRequest(request, options)
  throw new Error('Unsupported Ledger signing request')
}
export async function submitLedgerSigningView(
  view: LedgerSigningView,
  response: LedgerDeviceSigningResponse
): Promise<void> {
  if (view.requestId) {
    await send({
      type: 'hardware/ledger-sign',
      action: 'submit',
      requestId: view.requestId,
      response
    })
    return
  }
  if (!view.transactionId) throw new Error('Ledger request unavailable')
  const transactionId = parseTransactionId(view.transactionId)
  if (view.family === 'evm' && 'signatureHex' in response) {
    await evmWalletClient.submitExternalSignature(
      transactionId,
      view.payloadFingerprint.digestHex,
      response.signatureHex
    )
    return
  }
  if (view.family === 'bitcoin' && 'signedPsbtBase64' in response) {
    await bitcoinWalletClient.submitExternalSignature(
      transactionId,
      view.payloadFingerprint.digestHex,
      response.signedPsbtBase64
    )
    return
  }
  throw new Error('Ledger response does not match chain')
}
export async function cancelLedgerSigningView(view: LedgerSigningView): Promise<void> {
  if (view.requestId) {
    await send({ type: 'hardware/ledger-sign', action: 'cancel', requestId: view.requestId })
    return
  }
  if (!view.transactionId) return
  const transactionId = parseTransactionId(view.transactionId)
  if (view.family === 'evm') {
    await evmWalletClient.rejectTransfer(transactionId)
    await swapApprovalContinuationClient.clear(transactionId).catch(() => {})
  } else {
    await bitcoinWalletClient.rejectTransfer(transactionId)
  }
}
export function ledgerRequestDeviceApp(request: LedgerDeviceSigningRequest): string {
  if (request.kind === 'psbt' || request.kind === 'bip322-simple')
    return ledgerBitcoinAppName(request.network)
  if (request.kind === 'solana-transaction') return 'Solana'
  if (request.kind === 'near-transaction' || request.kind === 'near-nep413-message') return 'NEAR'
  return 'Ethereum'
}
export function ledgerRequestAddress(request: LedgerDeviceSigningRequest): string {
  return 'expectedAddress' in request ? request.expectedAddress : request.expectedPublicKey
}

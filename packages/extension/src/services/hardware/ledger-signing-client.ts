import {
  type LedgerDeviceSigningRequest,
  type LedgerDeviceSigningResponse
} from '@/core/keyring/protocol/ledger-signing'
import { evmWalletClient } from '@/services/chains/evm/evm-wallet-client'
import { bitcoinWalletClient } from '@/services/chains/bitcoin/bitcoin-wallet-client'
import { parseTransactionId } from '@/core/transactions/domain'
import { signLedgerEvmRequest } from '@/lib/ledger/evm'
import { signLedgerBitcoinRequest } from '@/lib/ledger/bitcoin'
import { ledgerBitcoinAppName } from '@/lib/ledger/bitcoin-model'
import { signLedgerSolanaRequest } from '@/lib/ledger/solana'
import { signLedgerNearRequest } from '@/lib/ledger/near'
import type { LedgerSessionOptions } from '@/lib/ledger/device'
import type { LedgerSigningView } from '@/services/hardware/ledger-signing-view'
import { swapApprovalContinuationClient } from '@/services/swap/swap-approval-continuation-client'

export { loadLedgerSigningView } from '@/services/hardware/ledger-signing-view'
export type { LedgerSigningView } from '@/services/hardware/ledger-signing-view'

async function send(message: Record<string, unknown>): Promise<unknown> {
  const response = await chrome.runtime.sendMessage(message)
  if (!response || typeof response !== 'object')
    throw new Error('Ledger signing response unavailable')
  if (typeof response.error === 'string') throw new Error(response.error)
  return response.result
}
export function signLedgerDeviceRequest(
  request: LedgerDeviceSigningRequest,
  options: LedgerSessionOptions
): Promise<LedgerDeviceSigningResponse> {
  if (request.kind === 'psbt' || request.kind === 'bip322-simple')
    return signLedgerBitcoinRequest(request, options)
  if (request.kind === 'solana-transaction') return signLedgerSolanaRequest(request, options)
  if (
    request.kind === 'near-transaction' ||
    request.kind === 'near-nep413-message' ||
    request.kind === 'near-delegate-action'
  )
    return signLedgerNearRequest(request, options)
  if ('derivationPath' in request) return signLedgerEvmRequest(request, options)
  throw new Error('Unsupported Ledger signing request')
}
export async function submitLedgerSigningView(
  view: LedgerSigningView,
  response: LedgerDeviceSigningResponse
) {
  if (view.requestId) {
    await send({ type: 'SUBMIT_LEDGER_SIGNING_RESPONSE', requestId: view.requestId, response })
    return
  }
  if (!view.transactionId) throw new Error('Ledger request unavailable')
  const transactionId = parseTransactionId(view.transactionId)
  if (view.family === 'evm' && 'signatureHex' in response) {
    return evmWalletClient.submitExternalSignature(
      transactionId,
      view.payloadFingerprint.digestHex,
      response.signatureHex
    )
  }
  if (view.family === 'bitcoin' && 'signedPsbtBase64' in response) {
    return bitcoinWalletClient.submitExternalSignature(
      transactionId,
      view.payloadFingerprint.digestHex,
      response.signedPsbtBase64
    )
  }
  throw new Error('Ledger response does not match chain')
}
export async function cancelLedgerSigningView(view: LedgerSigningView): Promise<void> {
  if (view.requestId) {
    await send({ type: 'CANCEL_LEDGER_SIGNING_REQUEST', requestId: view.requestId })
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
  if (
    request.kind === 'near-transaction' ||
    request.kind === 'near-nep413-message' ||
    request.kind === 'near-delegate-action'
  )
    return 'NEAR'
  return 'Ethereum'
}
export function ledgerRequestAddress(request: LedgerDeviceSigningRequest): string {
  return 'expectedAddress' in request ? request.expectedAddress : request.expectedPublicKey
}

import { parseTransactionId } from '@/core/transactions/domain'
import { getChainAdapter } from '@/services/chains'
import {
  ledgerDurableStepTitle,
  ledgerSigningEvmPresentation
} from '@/services/hardware/ledger-signing-step-title'
import { loadLedgerSigningView } from '@/services/hardware/ledger-signing-view'
import {
  planLedgerWalletSession,
  signZcashLedgerTransfer,
  signDurableLedgerTransfer,
  withLedgerWalletSession,
  type LedgerDurableTransferRequest,
  type LedgerPlannedDrawerStep
} from '@/services/hardware/ledger-wallet-session'

export function usesWalletSigning(
  source:
    | string
    | { readonly kind: string; readonly hardware?: { readonly vendor?: string } }
    | null
    | undefined
): boolean {
  const device =
    typeof source === 'string'
      ? source
      : source?.kind === 'hardware'
        ? source.hardware?.vendor
        : undefined
  return device === 'ledger'
}

export async function signWalletPczt(input: Parameters<typeof signZcashLedgerTransfer>[0]) {
  const txHash = await signZcashLedgerTransfer(input)
  if (!txHash) throw new Error('Hardware signing failed')
  return txHash
}

export async function runWalletConfirm<T>(
  hosted: boolean,
  run: () => Promise<T>,
  plannedSteps?: readonly LedgerPlannedDrawerStep[]
): Promise<T> {
  if (!hosted) return run()
  return withLedgerWalletSession(async () => {
    if (plannedSteps?.length) planLedgerWalletSession(plannedSteps)
    return await run()
  })
}

export async function readHardwareTransferVendor(
  transactionId: string,
  family: 'evm' | 'bitcoin'
): Promise<string> {
  const response = await chrome.runtime.sendMessage({
    type: 'GET_HARDWARE_TRANSFER_VENDOR',
    transactionId,
    family
  })
  if (typeof response?.error === 'string') throw new Error(response.error)
  if (typeof response?.result !== 'string') throw new Error('Unsupported hardware signing device')
  return response.result
}

export async function signWalletTransfer(input: LedgerDurableTransferRequest) {
  const genericTitle = input.title === 'Send' || input.title === 'Approve' || input.title === 'Swap'
  let title = input.title
  if (genericTitle) {
    try {
      const view = await loadLedgerSigningView({
        transactionId: input.transactionId,
        family: input.family
      })
      const { useWalletStore } = await import('@/store/wallet-store')
      const networkMode = useWalletStore.getState().currentNetwork
      title = ledgerDurableStepTitle(view.summary, input.title, {
        evmPresentation: ledgerSigningEvmPresentation(
          view.summary.chainId,
          networkMode,
          view.displayTokenMetadata
        )
      })
    } catch {
      title = input.title
    }
  }
  await signDurableLedgerTransfer({ ...input, title })
}

export async function resumeHardwareExternalSignature(
  family: 'evm' | 'bitcoin',
  transactionId: string
) {
  const parsed = parseTransactionId(transactionId)
  return getChainAdapter(family).transaction.resumeBroadcast(parsed)
}

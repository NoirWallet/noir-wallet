import { parseTransactionId } from '@/core/transactions/domain'
import { openMultichainHardwareSignTab } from '@/lib/hardware-tab'
import { bitcoinWalletClient } from '@/popup/services/bitcoin-wallet-client'
import { evmWalletClient } from '@/popup/services/evm-wallet-client'
import {
  ledgerDurableStepTitle,
  ledgerSigningEvmPresentation
} from '@/popup/services/ledger-signing-step-title'
import { loadLedgerSigningView } from '@/popup/services/ledger-signing-view'
import {
  planLedgerWalletSession,
  signDurableLedgerTransfer,
  signZcashLedgerTransfer,
  withLedgerWalletSession,
  type LedgerPlannedDrawerStep
} from '@/popup/services/ledger-wallet-session'
import {
  currentWalletRoute,
  needsHardwareWalletTab,
  openHardwareWalletTab
} from '@/popup/services/shield-hardware-tab'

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

class WalletPopupHandoff extends Error {
  constructor() {
    super('Continue this transfer in the hardware wallet tab.')
    this.name = 'WalletPopupHandoff'
  }
}

export function isWalletPopupHandoff(error: unknown): boolean {
  return error instanceof WalletPopupHandoff
}

export async function handoffWalletConfirm(hosted: boolean): Promise<boolean> {
  if (!needsHardwareWalletTab(hosted)) return false
  await openHardwareWalletTab(currentWalletRoute())
  return true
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

export async function approveWalletTransfer<T>(
  hosted: boolean,
  approve: () => Promise<T>
): Promise<T> {
  if (await handoffWalletConfirm(hosted)) throw new WalletPopupHandoff()
  return runWalletConfirm(hosted, approve)
}

export async function authorizeWalletOrderStatus(
  hosted: boolean,
  handoffPath: string,
  authorize: () => Promise<boolean>
): Promise<'handed-off' | boolean> {
  if (needsHardwareWalletTab(hosted)) {
    await openHardwareWalletTab(handoffPath)
    return 'handed-off'
  }
  return runWalletConfirm(hosted, authorize)
}

export async function completeHardwareExternalSignature(input: {
  readonly family: 'evm' | 'bitcoin'
  readonly transactionId: string
  readonly title: string
  readonly network: string
}): Promise<'signed' | 'handed-off'> {
  const response = await chrome.runtime.sendMessage({
    type: 'GET_HARDWARE_TRANSFER_VENDOR',
    transactionId: input.transactionId,
    family: input.family
  })
  if (typeof response?.error === 'string') throw new Error(response.error)
  if (!usesWalletSigning(response?.result)) {
    await openMultichainHardwareSignTab(parseTransactionId(input.transactionId), input.family)
    return 'handed-off'
  }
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
  await signDurableLedgerTransfer({
    family: input.family,
    transactionId: input.transactionId,
    title,
    network: input.network
  })
  return 'signed'
}

export async function resumeHardwareExternalSignature(
  family: 'evm' | 'bitcoin',
  transactionId: string
) {
  const parsed = parseTransactionId(transactionId)
  return family === 'evm'
    ? evmWalletClient.resumeTransfer(parsed)
    : bitcoinWalletClient.resumeTransfer(parsed)
}

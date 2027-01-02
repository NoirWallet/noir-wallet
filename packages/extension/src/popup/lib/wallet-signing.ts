import { parseTransactionId } from '@/core/transactions/domain'
import { isSidePanelSurface } from '@/lib/extension-display-mode'
import {
  openHardwareSignAndWait,
  openHardwareSignTab,
  launchMultichainHardwareSignTab
} from '@/lib/hardware-tab'
import {
  runWalletConfirm,
  resumeHardwareExternalSignature,
  usesWalletSigning,
  readHardwareTransferVendor,
  signWalletTransfer
} from '@/services/hardware/wallet-signing'
import {
  currentWalletRoute,
  needsHardwareWalletTab,
  openHardwareWalletTab
} from '@/popup/lib/wallet-tab'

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

export async function interactWithZcashQuoteSigner(
  request: Parameters<typeof openHardwareSignAndWait>[0]
) {
  if (isSidePanelSurface(window.location.search)) return openHardwareSignAndWait(request)
  await openHardwareSignTab(request)
  return { status: 'interaction-required' as const }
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

export async function openMultichainHardwareSignTab(
  transactionId: ReturnType<typeof parseTransactionId>,
  family: 'evm' | 'bitcoin',
  fromSidePanel = false
) {
  const vendor = await readHardwareTransferVendor(transactionId, family)
  return launchMultichainHardwareSignTab(transactionId, family, vendor, fromSidePanel)
}

export async function completeHardwareExternalSignature(
  input: Parameters<typeof signWalletTransfer>[0]
): Promise<'signed' | 'handed-off'> {
  const transactionId = parseTransactionId(input.transactionId)
  const vendor = await readHardwareTransferVendor(transactionId, input.family)
  if (!usesWalletSigning(vendor)) {
    await launchMultichainHardwareSignTab(transactionId, input.family, vendor)
    return 'handed-off'
  }
  await signWalletTransfer(input)
  return 'signed'
}

export async function finishExternalSend(
  context: Pick<Parameters<typeof signWalletTransfer>[0], 'family' | 'network'>,
  transactionId: ReturnType<typeof parseTransactionId>,
  reject: (id: ReturnType<typeof parseTransactionId>) => Promise<unknown>
) {
  try {
    const outcome = await completeHardwareExternalSignature({
      ...context,
      transactionId,
      title: 'Send'
    })
    if (outcome === 'signed')
      return await resumeHardwareExternalSignature(context.family, transactionId)
  } catch (error) {
    await reject(transactionId).catch(() => {})
    throw error
  }
  window.close()
}

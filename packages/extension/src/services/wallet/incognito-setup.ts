import type { DAppExecutionModeScope } from '@/core/dapp/dapp-execution-mode'
import { accountNetworksClient } from '@/services/account/account-networks-client'
import {
  currentWalletRoute,
  needsHardwareWalletTab,
  openHardwareWalletTab,
  walletRouteWithQuery
} from '@/services/confidential/shield-hardware-tab'
import { runWalletConfirm, usesWalletSigning } from '@/services/hardware/wallet-signing'
import { useIncognitoSetupStore } from '@/store/incognito-setup-store'

export const INCOGNITO_SETUP_QUERY = 'incognitoSetup'

class IncognitoSetupHandoff extends Error {
  constructor() {
    super('Continue Incognito setup in the hardware wallet tab.')
    this.name = 'IncognitoSetupHandoff'
  }
}

export function isIncognitoSetupHandoff(error: unknown): boolean {
  return error instanceof IncognitoSetupHandoff
}

async function scopedAccountUsesWalletSigning(scope: DAppExecutionModeScope): Promise<boolean> {
  const catalog = await accountNetworksClient.getCatalog({ deriveMissingAddresses: false })
  const account = catalog?.accounts.find(
    candidate => candidate.walletId === scope.keyDomainId && candidate.accountId === scope.accountId
  )
  return usesWalletSigning(account?.walletSource)
}

export async function completeIncognitoSetup(scope: DAppExecutionModeScope): Promise<boolean> {
  const hostedSigning = await scopedAccountUsesWalletSigning(scope)
  if (needsHardwareWalletTab(hostedSigning)) {
    await openHardwareWalletTab(
      walletRouteWithQuery(currentWalletRoute(), INCOGNITO_SETUP_QUERY, '1')
    )
    throw new IncognitoSetupHandoff()
  }
  return runWalletConfirm(hostedSigning, () => useIncognitoSetupStore.getState().complete(scope))
}

export function incognitoSetupRequested(search: string): boolean {
  const query = search.startsWith('?') ? search.slice(1) : search
  return new URLSearchParams(query).get(INCOGNITO_SETUP_QUERY) === '1'
}

export function stripIncognitoSetupQuery(pathname: string, search: string): string {
  const query = search.startsWith('?') ? search.slice(1) : search
  const params = new URLSearchParams(query)
  params.delete(INCOGNITO_SETUP_QUERY)
  const next = params.toString()
  return next ? `${pathname}?${next}` : pathname
}

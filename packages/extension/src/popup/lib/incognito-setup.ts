import type { DAppExecutionModeScope } from '@/core/dapp/dapp-execution-mode'
import { completeIncognitoSetup as completeSetup } from '@/services/wallet/incognito-setup'
import {
  currentWalletRoute,
  needsHardwareWalletTab,
  openHardwareWalletTab,
  walletRouteWithQuery
} from '@/popup/lib/wallet-tab'

const INCOGNITO_SETUP_QUERY = 'incognitoSetup'

class IncognitoSetupHandoff extends Error {
  constructor() {
    super('Continue Incognito setup in the hardware wallet tab.')
    this.name = 'IncognitoSetupHandoff'
  }
}

export function isIncognitoSetupHandoff(error: unknown): boolean {
  return error instanceof IncognitoSetupHandoff
}

export function completeIncognitoSetup(scope: DAppExecutionModeScope): Promise<boolean> {
  return completeSetup(scope, async hostedSigning => {
    if (!needsHardwareWalletTab(hostedSigning)) return
    await openHardwareWalletTab(
      walletRouteWithQuery(currentWalletRoute(), INCOGNITO_SETUP_QUERY, '1')
    )
    throw new IncognitoSetupHandoff()
  })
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

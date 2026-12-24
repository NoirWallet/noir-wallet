import type { DAppExecutionMode } from './dapp-execution-mode'
import { isWorkbenchOrigin, shouldAutoConnectDApp } from './first-party-policy'
import { dappSiteKey, parseDappSiteKey } from './site-scope'

export function canInjectDappProvider(page: Pick<Window, 'origin' | 'parent' | 'top'>): boolean {
  return page.parent === page.top && page.origin !== 'null'
}

export function resolveDappAccess(origin: string, topOrigin?: string) {
  const topLevel = topOrigin === undefined
  return Object.freeze({
    siteKey: dappSiteKey(origin, topOrigin ?? origin),
    allowFirstPartyAutoConnect: topLevel && shouldAutoConnectDApp(origin),
    allowWorkbench: topLevel && isWorkbenchOrigin(origin)
  })
}

export type DappAccess = ReturnType<typeof resolveDappAccess>

export function canAutoAuthorize(siteKey: string, access?: DappAccess): boolean {
  return access?.siteKey === siteKey && access.allowFirstPartyAutoConnect
}

export function storedSitePolicy(siteKey: string) {
  const { origin, topOrigin } = parseDappSiteKey(siteKey)
  const crossOrigin = origin !== topOrigin
  return {
    origin,
    crossOrigin,
    allowAutomaticAuthorization: !crossOrigin,
    bindEvmMode: crossOrigin
  }
}

export function reviewedEvmMode(siteKey: string, mode: DAppExecutionMode | undefined) {
  if (!storedSitePolicy(siteKey).bindEvmMode) return undefined
  if (mode !== 'main' && mode !== 'private') throw new Error('Review the EVM execution mode again')
  return mode
}

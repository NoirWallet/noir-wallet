import { providerFamily, type ProviderFamily } from '@/core/dapp/provider-chains'
import { BITCOIN_DAPP_RUNTIME_METHODS } from '@/core/dapp/bitcoin-provider'
import type { AccountRef } from '@/core/dapp/dapp-manager'
import { EVM_DAPP_RUNTIME_METHODS } from '@/core/dapp/eip1193'
import {
  NEAR_DAPP_RUNTIME_METHODS,
  SOLANA_DAPP_RUNTIME_METHODS
} from '@/core/dapp/native-transfer-provider'
import { ZCASH_DAPP_RUNTIME_METHODS } from '@/lib/runtime-message-security'
import type { ZcashProviderAddresses } from '@/types/wallet'
import type { DAppTabInfo } from './dapp-document'
import {
  selectDAppSessionAccounts,
  type DAppSessionAccountProposal,
  type DAppSessionAccountSelection
} from './dapp-session-accounts'

type ScopeIdentity = Pick<DAppSessionAccountProposal, 'chainId' | 'chainName' | 'iconChain'>

type SessionAccountHandler = {
  prepareSessionAccountSelection(
    origin: string,
    scope: ScopeIdentity
  ): Promise<DAppSessionAccountProposal>
  resolveSessionAccountSelection(
    proposal: DAppSessionAccountProposal,
    selectedIds: readonly string[]
  ): Promise<DAppSessionAccountSelection>
  getSessionAccounts(origin: string, chainId: string): Promise<readonly string[]>
}

type ScopeDefinition = ScopeIdentity & {
  readonly family: ProviderFamily
  readonly methods: ReadonlySet<string>
  readonly getActiveChainId?: (origin: string) => string | Promise<string>
  readonly invoke: (
    request: {
      readonly method: string
      readonly params?: readonly unknown[] | Readonly<Record<string, unknown>>
    },
    origin: string,
    tabInfo: DAppTabInfo,
    expectedChainId: string
  ) => Promise<unknown>
}

export interface DAppSessionScope extends ScopeDefinition {
  readonly notifications: ReadonlySet<string>
  readonly prepareAccounts: (origin: string) => Promise<DAppSessionAccountProposal>
  readonly resolveAccounts: (
    proposal: DAppSessionAccountProposal,
    selectedIds: readonly string[],
    fromCatalog: boolean
  ) => Promise<DAppSessionAccountSelection>
  readonly listAccounts: (origin: string) => Promise<readonly string[]>
  readonly getCatalogAccountAddresses?: (reference: AccountRef) => Promise<ZcashProviderAddresses>
}

const SESSION_NOTIFICATIONS = Object.freeze(
  new Set(['wallet_sessionChanged', 'accountsChanged', 'chainChanged', 'networkChanged'])
)

export function createDAppSessionScope(
  definition: ScopeDefinition,
  handler: SessionAccountHandler & {
    getSessionAccountAddresses?: DAppSessionScope['getCatalogAccountAddresses']
  },
  { revalidateAllSelections = false }: { readonly revalidateAllSelections?: boolean } = {}
): DAppSessionScope {
  const { chainId, chainName, iconChain } = definition
  if (providerFamily(chainId) !== definition.family) {
    throw new Error('Invalid dApp provider scope')
  }
  const identity = { chainId, chainName, iconChain }
  return {
    ...definition,
    notifications: SESSION_NOTIFICATIONS,
    prepareAccounts: origin => handler.prepareSessionAccountSelection(origin, identity),
    resolveAccounts: async (proposal, selectedIds, fromCatalog) =>
      revalidateAllSelections || (!fromCatalog && proposal.activeReference)
        ? handler.resolveSessionAccountSelection(proposal, selectedIds)
        : selectDAppSessionAccounts(proposal, selectedIds),
    listAccounts: origin => handler.getSessionAccounts(origin, chainId),
    ...(handler.getSessionAccountAddresses && {
      getCatalogAccountAddresses: handler.getSessionAccountAddresses.bind(handler)
    })
  }
}

function invocableMethods(
  methods: readonly string[],
  excluded: readonly string[]
): ReadonlySet<string> {
  const excludedSet = new Set(excluded)
  return Object.freeze(new Set(methods.filter(method => !excludedSet.has(method))))
}

export const ZCASH_SESSION_METHODS = invocableMethods(ZCASH_DAPP_RUNTIME_METHODS, [
  'zcash_requestAccounts',
  'zcash_disconnect',
  'zcash_switchNetwork'
])
export const EVM_SESSION_METHODS = invocableMethods(EVM_DAPP_RUNTIME_METHODS, [
  'eth_requestAccounts',
  'wallet_requestPermissions',
  'wallet_revokePermissions',
  'wallet_switchEthereumChain',
  'wallet_addEthereumChain'
])
export const BITCOIN_SESSION_METHODS = invocableMethods(BITCOIN_DAPP_RUNTIME_METHODS, [
  'connect',
  'requestAccounts',
  'disconnect',
  'switchNetwork',
  'switchChain'
])
export const SOLANA_SESSION_METHODS = invocableMethods(SOLANA_DAPP_RUNTIME_METHODS, [
  'connect',
  'requestAccounts',
  'disconnect'
])
export const NEAR_SESSION_METHODS = invocableMethods(NEAR_DAPP_RUNTIME_METHODS, [
  'connect',
  'requestAccounts',
  'disconnect'
])

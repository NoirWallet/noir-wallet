import { create } from 'zustand'
import type { GasStationBalance, GasStationChain } from '@/popup/pages/gas-station/api/endpoints'
import {
  filterSupportedGasStationChains,
  gasStationCatalogNetwork
} from '@/popup/pages/gas-station/supported-chains'

export interface GasStationDepositTarget {
  readonly recipient: string
  readonly protocolId: string
}

const implicitNearAccount = /^[0-9a-f]{64}$/

/** Validate the advertised route once when chain configuration is loaded. */
export function parseGasStationDepositTarget(
  chains: readonly GasStationChain[]
): GasStationDepositTarget | null {
  const near = chains.filter(chain => chain.chain === 'near')
  if (near.length !== 1) return null
  const chain = near[0]
  const tokens = chain.tokens.filter(token => token.symbol === 'USDC')
  if (
    chain.chain_family !== 'near' ||
    ![0, 900001].includes(chain.chain_id) ||
    !chain.enabled ||
    !chain.deposit_enabled ||
    !implicitNearAccount.test(chain.deposit_address) ||
    tokens.length !== 1 ||
    tokens[0].chain !== 'near' ||
    tokens[0].decimals !== 6 ||
    !tokens[0].deposit_enabled ||
    !implicitNearAccount.test(tokens[0].contract)
  )
    return null
  return { recipient: chain.deposit_address, protocolId: `nep141:${tokens[0].contract}` }
}

interface ChainSnapshot {
  network: string
  chains: readonly GasStationChain[]
  depositTarget: GasStationDepositTarget | null
}

interface ChainState {
  chainSnapshot: ChainSnapshot | null
  setChains: (network: string, chains: readonly GasStationChain[]) => void
  clearChains: (network: string) => void
}

export const useGasStationChainStore = create<ChainState>(set => ({
  chainSnapshot: null,
  setChains: (network, chains) =>
    set({
      chainSnapshot: {
        network,
        chains: filterSupportedGasStationChains(chains, gasStationCatalogNetwork(network)),
        depositTarget: parseGasStationDepositTarget(chains)
      }
    }),
  clearChains: network =>
    set(state => (state.chainSnapshot?.network === network ? { chainSnapshot: null } : state))
}))

export function selectGasStationDepositTarget(
  state: ChainState,
  network: string
): GasStationDepositTarget | null {
  return state.chainSnapshot?.network === network ? state.chainSnapshot.depositTarget : null
}

export function selectGasStationChains(
  state: ChainState,
  network: string
): readonly GasStationChain[] | null {
  return state.chainSnapshot?.network === network ? state.chainSnapshot.chains : null
}

/** In-memory catalog for the current extension context. Network switches reload the wallet. */
export function currentGasStationChains(): readonly GasStationChain[] | null {
  return useGasStationChainStore.getState().chainSnapshot?.chains ?? null
}

interface DepositBindingState {
  /** Verified for this popup session only; account scope includes network, wallet and account. */
  verifiedBindings: Record<string, true>
  setVerifiedBinding: (scope: string, family: string, address: string) => void
  hasVerifiedBinding: (scope: string, family: string, address: string) => boolean
  clearVerifiedBindings: () => void
}

const bindingKey = (scope: string, family: string, address: string) =>
  JSON.stringify([scope, family, family === 'solana' ? address : address.toLowerCase()])

export const useGasStationBindingStore = create<DepositBindingState>((set, get) => ({
  verifiedBindings: {},
  setVerifiedBinding: (scope, family, address) =>
    set(state => ({
      verifiedBindings: { ...state.verifiedBindings, [bindingKey(scope, family, address)]: true }
    })),
  hasVerifiedBinding: (scope, family, address) =>
    get().verifiedBindings[bindingKey(scope, family, address)] === true,
  clearVerifiedBindings: () => set({ verifiedBindings: {} })
}))

type BalanceSnapshot = { scope: string; balance: GasStationBalance }

interface BalanceState {
  snapshot: BalanceSnapshot | null
  setBalance: (scope: string, balance: GasStationBalance) => void
  clear: (scope: string) => void
}

/** In-memory only; never persist wallet balances from an extension page. */
export const useGasStationBalanceStore = create<BalanceState>(set => ({
  snapshot: null,
  setBalance: (scope, balance) => set({ snapshot: { scope, balance } }),
  clear: scope => set(state => (state.snapshot?.scope === scope ? { snapshot: null } : state))
}))

/** Gas Station balance is shared by every HD account in the same wallet. */
export function gasStationWalletScope(network: string, walletId: string): string {
  return JSON.stringify([network, walletId])
}

export function gasStationBalanceScope(
  network: string,
  walletId: string,
  accountId: string
): string {
  return JSON.stringify([network, walletId, accountId])
}

export function selectGasStationBalance(
  state: BalanceState,
  scope: string
): GasStationBalance | null {
  return state.snapshot?.scope === scope ? state.snapshot.balance : null
}

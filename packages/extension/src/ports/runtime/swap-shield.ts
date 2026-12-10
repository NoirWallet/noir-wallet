import type { EvmWalletRuntimeError } from '@/core/chains/evm'
import type { SwapShieldAnalytics } from './analytics'
import type { AccountContextPorts, AccountNetworksCatalog } from './account-context'
import type { WalletCredentialSession } from './credential-session'
import type { EvmApprovalMonitor, SwapEvmTransferRouter } from './evm-transfer'
import type { LedgerSigningPorts } from './ledger-signing'
import type { WalletRuntimePorts } from './wallet-runtime'

export interface SwapShieldRuntime {
  readonly accounts: AccountContextPorts
  readonly analytics: SwapShieldAnalytics
  readonly credentials: WalletCredentialSession
  getEvmMonitor(): EvmApprovalMonitor | null
  getEvmRouter(): SwapEvmTransferRouter | null
  readonly ledger: LedgerSigningPorts
  readonly mapEvmWalletRuntimeError: (error: unknown, operation?: string) => EvmWalletRuntimeError
  readonly wallet: WalletRuntimePorts
  readAccountCatalog(): Promise<AccountNetworksCatalog | null>
}

export type { AccountNetworksCatalog } from './account-context'
export type { SwapEvmTransferRouter, EvmTransferExecutionMode } from './evm-transfer'
export type { WalletCredentialSession } from './credential-session'

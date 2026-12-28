import type { AdapterFamily } from '@/config/multichain-feature-flags'
import { bitcoinTransactionNetworkAdapter } from '@/infrastructure/chains/bitcoin/bitcoin-transaction-network-adapter'
import { evmTransactionNetworkAdapter } from '@/infrastructure/chains/evm/evm-transaction-network-adapter'
import { nearTransactionNetworkAdapter } from '@/infrastructure/chains/near/near-transaction-network-adapter'
import { solanaTransactionNetworkAdapter } from '@/infrastructure/chains/solana/solana-transaction-network-adapter'
import { zcashTransactionNetworkAdapter } from '@/infrastructure/zcash/transaction-network-adapter'
import { dappSigningAdapters } from '../dapp/signing-adapters'
import type { BackgroundBitcoinTransferController } from './bitcoin/bitcoin-transfer-controller'
import type { BackgroundEvmTransferController } from './evm/evm-transfer-controller'
import type { BackgroundEvmTransferRouter } from './evm/evm-transfer-router'
import type { NativeTransferRecoveryResult } from './native/native-transfer-controller'
import type { BackgroundNearTransferController } from './near/near-transfer-controller'
import type { BackgroundSolanaTransferController } from './solana/solana-transfer-controller'
import type { ZcashTxMonitor } from './zcash/zcash-tx-monitor'

type SigningTable = typeof dappSigningAdapters
type SigningFamily = keyof SigningTable
type SigningOperation = (...args: never[]) => unknown
type SigningScope<Methods> =
  Extract<Methods[keyof Methods], SigningOperation> extends (
    scope: infer Scope,
    ...args: never[]
  ) => unknown
    ? Scope
    : never
type SigningScopes = { [Family in SigningFamily]: SigningScope<SigningTable[Family]> }
export type TrustedSigningScope<Family extends SigningFamily> = SigningScopes[Family]
type BoundSigning<Methods> = {
  [Method in keyof Methods as Methods[Method] extends (...args: never[]) => unknown
    ? Method
    : never]: Methods[Method] extends (scope: never, ...args: infer Args) => infer Result
    ? (...args: Args) => Result
    : never
}

function bindSigning<Family extends SigningFamily>(
  family: Family,
  scope: TrustedSigningScope<Family>
): BoundSigning<SigningTable[Family]> {
  const methods = Object.entries(dappSigningAdapters[family]).flatMap(([name, operation]) =>
    typeof operation === 'function' ? [[name, operation.bind(undefined, scope)]] : []
  )
  return Object.fromEntries(methods) as BoundSigning<SigningTable[Family]>
}

function bindTransfer<ApprovalArgs extends unknown[], Submission>(controller: {
  approve(...args: ApprovalArgs): Promise<Submission>
  resumeBroadcast(transactionId: string): Promise<Submission>
}) {
  return {
    approve: controller.approve.bind(controller),
    resume: controller.resumeBroadcast.bind(controller)
  }
}

function bindNativeRecovery(controller: {
  recoverSignedTransfers(): Promise<NativeTransferRecoveryResult>
}) {
  return { recoverSignedTransfers: controller.recoverSignedTransfers.bind(controller) }
}

const transactions = {
  bitcoin: (controller: BackgroundBitcoinTransferController) => bindTransfer(controller),
  evm: (controller: BackgroundEvmTransferRouter) => bindTransfer(controller),
  near: (controller: BackgroundNearTransferController) => bindTransfer(controller),
  solana: (controller: BackgroundSolanaTransferController) => bindTransfer(controller)
}

const dappTransactions = {
  bitcoin: (controller: BackgroundBitcoinTransferController) => ({
    approve: controller.approveForDApp.bind(controller)
  }),
  evm: (controller: BackgroundEvmTransferController) => ({
    approve: controller.approveForDApp.bind(controller)
  })
}

const monitors = {
  bitcoin: { getStatus: bitcoinTransactionNetworkAdapter.getTransactionStatus },
  evm: { getStatus: evmTransactionNetworkAdapter.getTransactionStatus },
  near: { getStatus: nearTransactionNetworkAdapter.getTransactionStatus },
  solana: { getStatus: solanaTransactionNetworkAdapter.getTransactionStatus },
  zcash: { getStatus: zcashTransactionNetworkAdapter.getTransactionStatus }
} as const satisfies Partial<Record<AdapterFamily, { getStatus: (...args: never[]) => unknown }>>

const recoveries = {
  near: bindNativeRecovery,
  solana: bindNativeRecovery,
  zcash: (monitor: ZcashTxMonitor) => ({
    recoverUncertainSend: monitor.recoverUncertainSend.bind(monitor),
    restoreStuckWithdrawals: monitor.restoreStuckWithdrawals.bind(monitor)
  })
}

type Factory = (scope: never) => unknown
type FactoryTable = Partial<Record<AdapterFamily, Factory>>
type ScopedContext<Table extends FactoryTable, Family extends keyof Table> = {
  [Name in Family]: {
    readonly family: Name
    readonly scope: Parameters<Extract<Table[Name], Factory>>[0]
  }
}[Family]
type Capability<Table, Family extends keyof Table> = ReturnType<Extract<Table[Family], Factory>>

function resolveScoped<Table extends FactoryTable, Family extends keyof Table>(
  table: {
    [Name in keyof Table]: (scope: ScopedContext<Table, Name>['scope']) => Capability<Table, Name>
  },
  context: ScopedContext<Table, Family>
): Capability<Table, Family> {
  return table[context.family](context.scope)
}

type SigningContext<Family extends SigningFamily> = {
  [Name in Family]: { readonly family: Name; readonly scope: TrustedSigningScope<Name> }
}[Family] & { readonly capability: 'signing' }
type MonitorContext<Family extends keyof typeof monitors> = {
  readonly capability: 'monitor'
  readonly family: Family
}
type TransferContext<Family extends keyof typeof transactions> = ScopedContext<
  typeof transactions,
  Family
> & { readonly capability: 'transaction' }
type DAppTransferContext<Family extends keyof typeof dappTransactions> = ScopedContext<
  typeof dappTransactions,
  Family
> & { readonly capability: 'dappTransaction' }
type RecoveryContext<Family extends keyof typeof recoveries> = ScopedContext<
  typeof recoveries,
  Family
> & { readonly capability: 'recovery' }

export function getTrustedChainAdapter<Family extends SigningFamily>(
  context: SigningContext<Family>
): { signing: BoundSigning<SigningTable[Family]> }
export function getTrustedChainAdapter<Family extends keyof typeof monitors>(
  context: MonitorContext<Family>
): { monitor: (typeof monitors)[Family] }
export function getTrustedChainAdapter<Context extends TransferContext<keyof typeof transactions>>(
  context: Context
): { transaction: Capability<typeof transactions, Context['family']> }
export function getTrustedChainAdapter<
  Context extends DAppTransferContext<keyof typeof dappTransactions>
>(context: Context): { transaction: Capability<typeof dappTransactions, Context['family']> }
export function getTrustedChainAdapter<Context extends RecoveryContext<keyof typeof recoveries>>(
  context: Context
): { recovery: Capability<typeof recoveries, Context['family']> }
export function getTrustedChainAdapter(
  context:
    | SigningContext<SigningFamily>
    | MonitorContext<keyof typeof monitors>
    | TransferContext<keyof typeof transactions>
    | DAppTransferContext<keyof typeof dappTransactions>
    | RecoveryContext<keyof typeof recoveries>
): unknown {
  switch (context.capability) {
    case 'signing':
      return { signing: bindSigning(context.family, context.scope) }
    case 'monitor':
      return { monitor: monitors[context.family] }
    case 'transaction':
      return {
        transaction: resolveScoped<typeof transactions, keyof typeof transactions>(
          transactions,
          context
        )
      }
    case 'dappTransaction':
      return {
        transaction: resolveScoped<typeof dappTransactions, keyof typeof dappTransactions>(
          dappTransactions,
          context
        )
      }
    case 'recovery':
      return {
        recovery: resolveScoped<typeof recoveries, keyof typeof recoveries>(recoveries, context)
      }
  }
}
